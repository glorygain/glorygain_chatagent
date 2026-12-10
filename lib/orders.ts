import { adminGraphql, shopifyConfigured, tokenAge } from './shopify'
import { currentCount, overLimit } from './limit'
import { spokenEmail } from './spoken-email'

/**
 * Order lookup.
 * - ORDER_EMAIL_REQUIRED=false (default): the order number alone returns BASIC details: status, dates and shipment tracking.
 *   Items, amounts, discount codes and the order status page (which shows the address) need the checkout email too (FULL).
 * - ORDER_EMAIL_REQUIRED=true: the customer must give BOTH the order number and the email used at checkout.
 * - The same answer is returned for "no such order" and "email does not match", so nobody can probe order numbers.
 * - Fail closed: if the app cannot read the order's email (protected customer data not granted), nothing is shared.
 * - Failed attempts are rate limited per visitor.
 * - Only what a customer needs is returned: no address, phone, payment or customer-account details.
 */

const ORDER_FIELDS = `
      name email createdAt processedAt cancelledAt cancelReason closed
      displayFinancialStatus displayFulfillmentStatus returnStatus
      totalPriceSet { presentmentMoney { amount currencyCode } }
      subtotalPriceSet { presentmentMoney { amount currencyCode } }
      totalShippingPriceSet { presentmentMoney { amount currencyCode } }
      totalDiscountsSet { presentmentMoney { amount currencyCode } }
      totalRefundedSet { presentmentMoney { amount currencyCode } }
      discountCodes
      shippingLines(first: 3) { nodes { title } }
      lineItems(first: 30) { nodes { title variantTitle quantity currentQuantity originalTotalSet { presentmentMoney { amount currencyCode } } } }
      fulfillments(first: 5) {
        status displayStatus createdAt inTransitAt deliveredAt estimatedDeliveryAt
        trackingInfo(first: 5) { number url company }
        fulfillmentLineItems(first: 20) { nodes { quantity lineItem { title } } }
      }
      refunds(first: 5) { createdAt totalRefundedSet { presentmentMoney { amount currencyCode } } }
`
// Shopify refuses a query whose worst-case cost is over 1000 points, so the search asks only for ids and names, and the full
// details are fetched for the matching order alone (one order with these fields costs about 250 points).
const ORDER_QUERY = `query OrderLookup($q: String!) {
  orders(first: 10, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { id name } }
}`
// Fallback when the search finds nothing: the most recent orders' names, matched here, then the one order fetched by id.
const RECENT_NAMES = `query OrderNames { orders(first: 250, sortKey: CREATED_AT, reverse: true) { nodes { id name } } }`
// statusPageUrl is not requested: Shopify treats it as protected customer data (the page shows the address), and asking for a
// field the app is not approved for makes the whole order come back empty.
const ORDER_BY_ID = `query OrderById($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`
// The same without the email, in case the store's plan or the app's approval stops covering it: basic details still work.
const ORDER_BY_ID_NO_EMAIL = `query OrderByIdNoEmail($id: ID!) { order(id: $id) { ${ORDER_FIELDS.replace(/\bemail\b/, '')} } }`

type Money = { presentmentMoney: { amount: string; currencyCode: string } } | null
interface OrderNode {
  name: string; email: string | null; createdAt: string; processedAt: string | null; cancelledAt: string | null; cancelReason: string | null; closed: boolean
  displayFinancialStatus: string | null; displayFulfillmentStatus: string; returnStatus: string | null
  totalPriceSet: Money; subtotalPriceSet: Money; totalShippingPriceSet: Money; totalDiscountsSet: Money; totalRefundedSet: Money
  discountCodes: string[]
  shippingLines: { nodes: Array<{ title: string }> }
  lineItems: { nodes: Array<{ title: string; variantTitle: string | null; quantity: number; currentQuantity: number; originalTotalSet: Money }> }
  fulfillments: Array<{ status: string; displayStatus: string | null; createdAt: string; inTransitAt: string | null; deliveredAt: string | null; estimatedDeliveryAt: string | null; trackingInfo: Array<{ number: string | null; url: string | null; company: string | null }>; fulfillmentLineItems: { nodes: Array<{ quantity: number; lineItem: { title: string } }> } }>
  refunds: Array<{ createdAt: string; totalRefundedSet: Money }>
}

export const EMAIL_RE = /^[^\s@"'\\]+@[^\s@"'\\]+\.[^\s@"'\\]{2,}$/
/** "GG#1063", "#1063", "order no. 1063", "1063" -> "GG#1063" style (letters, digits, # and - kept). */
export function normalizeOrderNumber(v: unknown): string {
  return String(v ?? '').trim().replace(/^order\s*/i, '').replace(/^(no\.?|number|num)\s*/i, '').replace(/\s+/g, '').toUpperCase().replace(/[^A-Z0-9#-]/g, '')
}
/** The numeric part customers actually remember: "GG#1063" -> "1063", "#1063-2" -> "10632". */
export const orderDigits = (v: string) => v.replace(/\D/g, '')
export function normalizeEmail(v: unknown): string {
  const t = String(v ?? '').trim().toLowerCase()
  return (t.includes('@') ? t : spokenEmail(t) ?? t).replace(/\s+/g, '')
}

const money = (m: Money) => (m ? `${Number(m.presentmentMoney.amount).toFixed(2)} ${m.presentmentMoney.currencyCode}` : null)
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null)
const words = (e: string | null) => (e ? e.toLowerCase().replace(/_/g, ' ') : null)

export function summarize(o: OrderNode) {
  return {
    verified: true,
    order_number: o.name,
    placed_on: day(o.processedAt || o.createdAt),
    payment_status: words(o.displayFinancialStatus),
    fulfillment_status: words(o.displayFulfillmentStatus),
    cancelled: o.cancelledAt ? { on: day(o.cancelledAt), reason: words(o.cancelReason) } : null,
    return_status: o.returnStatus && o.returnStatus !== 'NO_RETURN' ? words(o.returnStatus) : null,
    items: o.lineItems.nodes.map((li) => ({ name: li.title, option: li.variantTitle || null, quantity: li.currentQuantity ?? li.quantity, ordered_quantity: li.quantity, total: money(li.originalTotalSet) })),
    subtotal: money(o.subtotalPriceSet),
    shipping: money(o.totalShippingPriceSet),
    discounts: money(o.totalDiscountsSet),
    discount_codes: o.discountCodes?.length ? o.discountCodes : null,
    total: money(o.totalPriceSet),
    refunded: o.totalRefundedSet && Number(o.totalRefundedSet.presentmentMoney.amount) > 0 ? money(o.totalRefundedSet) : null,
    shipping_method: o.shippingLines.nodes.map((s) => s.title).join(', ') || null,
    shipments: o.fulfillments.map((f) => ({
      status: words(f.displayStatus || f.status),
      shipped_on: day(f.createdAt),
      in_transit_since: day(f.inTransitAt),
      delivered_on: day(f.deliveredAt),
      estimated_delivery: day(f.estimatedDeliveryAt),
      tracking: f.trackingInfo.map((t) => ({ carrier: t.company, number: t.number, url: t.url })),
      items: f.fulfillmentLineItems.nodes.map((n) => `${n.quantity} × ${n.lineItem.title}`),
    })),
  }
}

/** What the order number alone may reveal: no items, amounts, names, addresses or links to the order status page. */
export function basicSummary(o: OrderNode) {
  return {
    verified: true,
    access: 'basic' as const,
    note: 'Order number only: status, dates and tracking. Items and amounts need the email used at checkout.',
    order_number: o.name,
    placed_on: day(o.processedAt || o.createdAt),
    payment_status: words(o.displayFinancialStatus),
    fulfillment_status: words(o.displayFulfillmentStatus),
    cancelled: o.cancelledAt ? { on: day(o.cancelledAt) } : null,
    return_status: o.returnStatus && o.returnStatus !== 'NO_RETURN' ? words(o.returnStatus) : null,
    shipping_method: o.shippingLines.nodes.map((s) => s.title).join(', ') || null,
    shipments: o.fulfillments.map((f) => ({
      status: words(f.displayStatus || f.status),
      shipped_on: day(f.createdAt),
      in_transit_since: day(f.inTransitAt),
      delivered_on: day(f.deliveredAt),
      estimated_delivery: day(f.estimatedDeliveryAt),
      tracking: f.trackingInfo.map((t) => ({ carrier: t.company, number: t.number, url: t.url })),
    })),
  }
}

export type LookupResult =
  | (ReturnType<typeof summarize> & { access?: 'full' })
  | ReturnType<typeof basicSummary>
  | { verified: false; reason: 'invalid_input' | 'not_found_or_mismatch' | 'too_many_attempts' | 'unavailable' | 'cannot_verify'; message: string }

const NOT_FOUND = { verified: false as const, reason: 'not_found_or_mismatch' as const, message: 'No order has that order number. Ask the customer to double-check it (it is in their order confirmation email).' }
const NO_MATCH = { verified: false as const, reason: 'not_found_or_mismatch' as const, message: 'No order matches that order number and email together. Ask the customer to double-check both (the email must be the one used at checkout).' }

export async function lookupOrder(input: { order_number?: unknown; email?: unknown }, visitor: string, opts: { emailRequired?: boolean } = {}): Promise<LookupResult> {
  const emailRequired = opts.emailRequired ?? ['true', '1', 'yes', 'on'].includes(String(process.env.ORDER_EMAIL_REQUIRED ?? '').trim().toLowerCase())
  if (!shopifyConfigured()) return { verified: false, reason: 'unavailable', message: 'Order lookup is not connected yet. Offer to have the support team follow up.' }
  // Take the order-number-shaped part of what was passed ("GG#1063?", "order no. 1063", "#1063,"); only letters, digits, # and -
  // ever reach the search, so nothing else in the input can change the query.
  const picked = /(?:[A-Za-z]{1,6}\s*)?#?\s*\d{1,15}(?:-\d{1,4})?/.exec(String(input.order_number ?? '').slice(0, 60).replace(/^\s*order\s*(no\.?|number|num)?\s*/i, ''))?.[0] ?? ''
  const num = normalizeOrderNumber(picked)
  const rawEmail = normalizeEmail(input.email)
  const email = EMAIL_RE.test(rawEmail) && rawEmail.length <= 254 ? rawEmail : ''
  const digits = orderDigits(num)
  if (!/^[A-Z0-9#-]{1,30}$/.test(num) || !/^\d{1,15}$/.test(digits)) {
    return { verified: false, reason: 'invalid_input', message: emailRequired ? 'Both a valid order number and the checkout email address are needed.' : 'A valid order number is needed (for example 1063 or #1063).' }
  }
  if (emailRequired && !email) return { verified: false, reason: 'invalid_input', message: 'Both a valid order number and the checkout email address are needed.' }
  // Brute-force protection: after 5 wrong pairs in an hour the visitor is locked out (even a correct pair is refused),
  // and every visitor is capped at 12 lookups per 15 minutes.
  const LOCKED = { verified: false as const, reason: 'too_many_attempts' as const, message: 'Too many unsuccessful lookups. Ask the customer to try again later or email support.' }
  if ((await currentCount('order-fail', visitor, 3600)) >= 5) return LOCKED
  if ((await currentCount('order-fail', 'store', 3600)) >= Number(process.env.ORDER_FAILS_PER_HOUR_STORE || 150)) {
    console.error('[orders] store-wide failed-lookup cap reached: lookups paused for this hour')
    return { verified: false, reason: 'unavailable', message: 'Order lookups are paused for a short while. Offer to have the support team follow up.' }
  }
  if (await overLimit('order-try', visitor, 12, 900)) return LOCKED

  // Orders are found by the customer's email OR by the number (with or without the store's prefix, e.g. "GG#1063"),
  // then BOTH must match below. EMAIL_RE allows no quotes or backslashes, so the values cannot break out of the query.
  const q = [email ? `email:"${email}"` : '', `name:"#${digits}"`, `name:"${digits}"`, num !== digits && num !== `#${digits}` ? `name:"${num}"` : ''].filter(Boolean).join(' OR ')
  type Hit = { id: string; name: string }
  const scrubbed = (errs: Array<{ message: string }>) => errs.map((e) => String(e.message).replace(/[^\s@"]+@[^\s@"]+/g, '[email]').slice(0, 160))
  let hits: Hit[] = []
  try {
    const search = async (fresh: boolean) => {
      const r = await adminGraphql<{ orders: { nodes: Hit[] } }>(ORDER_QUERY, { q }, { freshToken: fresh })
      if (r.errors.length) console.error('[orders] search errors:', JSON.stringify(scrubbed(r.errors)))
      return (r.data?.orders?.nodes ?? []).filter((o) => orderDigits(o.name) === digits)
    }
    hits = await search(false)
    // Nothing found with a token issued over 10 minutes ago: it may predate a newly approved scope (read_all_orders shows orders
    // older than 60 days). Ask once more with a new token. Throttled by the token's age, so guessing cannot flood Shopify.
    if (!hits.length && tokenAge() > 600_000) hits = await search(true)
    if (!hits.length) {
      // Shopify's search can still miss an order (search index, prefixes like "GG#"): look through the recent orders' names.
      const names = await adminGraphql<{ orders: { nodes: Hit[] } }>(RECENT_NAMES)
      hits = (names.data?.orders?.nodes ?? []).filter((o) => orderDigits(o.name) === digits)
      console.log('[orders] search found nothing; recent-orders scan', JSON.stringify({ scanned: names.data?.orders?.nodes?.length ?? 0, found: hits.length, errors: scrubbed(names.errors) }))
    }
  } catch (e) { console.error('[orders] lookup failed:', (e as Error).message); return { verified: false, reason: 'unavailable', message: 'The order system is not reachable right now. Offer to have the support team follow up.' } }

  const candidates: OrderNode[] = []
  try {
    for (const h of hits.slice(0, 3)) {
      let one = await adminGraphql<{ order: OrderNode | null }>(ORDER_BY_ID, { id: h.id })
      if (one.errors.length) console.error('[orders] order errors:', JSON.stringify(scrubbed(one.errors)))
      if (!one.data?.order && one.errors.length) {
        one = await adminGraphql<{ order: OrderNode | null }>(ORDER_BY_ID_NO_EMAIL, { id: h.id })
        if (one.data?.order) one.data.order.email = null
      }
      if (one.data?.order) candidates.push(one.data.order)
    }
  } catch (e) { console.error('[orders] order fetch failed:', (e as Error).message); return { verified: false, reason: 'unavailable', message: 'The order system is not reachable right now. Offer to have the support team follow up.' } }
  if (!emailRequired) {
    if (!candidates.length) {
      await overLimit('order-fail', visitor, 5, 3600)
      await overLimit('order-fail', 'store', 1e9, 3600)
      return NOT_FOUND
    }
    // The checkout email, when given and readable, unlocks the full details; otherwise the basic ones.
    const full = email ? candidates.find((o) => typeof o.email === 'string' && o.email.trim().toLowerCase() === email) : undefined
    if (full) return { ...summarize(full), access: 'full' as const }
    const exact = candidates.find((o) => o.name.toUpperCase() === num || o.name === `#${digits}`) ?? candidates[0]
    return basicSummary(exact)
  }
  const readable = candidates.filter((o) => typeof o.email === 'string' && o.email)
  if (candidates.length && !readable.length) {
    console.error('[orders] order email is not readable: grant "Protected customer data" (email) to the app; lookups are refused until then')
    return { verified: false, reason: 'cannot_verify', message: 'The order could not be verified right now. Offer to have the support team follow up.' }
  }
  const match = readable.find((o) => o.email!.trim().toLowerCase() === email)
  if (!match) {
    await overLimit('order-fail', visitor, 5, 3600) // record the failure (per visitor and store-wide)
    await overLimit('order-fail', 'store', 1e9, 3600)
    return NO_MATCH
  }
  return summarize(match)
}
