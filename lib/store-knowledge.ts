import { adminGraphql, shopifyConfigured } from './shopify'

/**
 * Live store facts for the assistant: active products (names, prices, options, stock) and the store's own policies
 * (shipping, refunds, contact, ...), read from Shopify with the same server-side app. Cached for 15 minutes.
 */
const QUERY = `query StoreKnowledge {
  shop { name email currencyCode primaryDomain { url } shopPolicies { type title body url } }
  products(first: 60, query: "status:active", sortKey: TITLE) {
    nodes {
      title handle productType onlineStoreUrl description(truncateAt: 450)
      priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount } }
      variants(first: 8) { nodes { title price compareAtPrice availableForSale } }
    }
  }
}`

interface Data {
  shop: { name: string; email: string; currencyCode: string; primaryDomain: { url: string }; shopPolicies: Array<{ type: string; title: string; body: string; url: string }> }
  products: { nodes: Array<{ title: string; handle: string; productType: string; onlineStoreUrl: string | null; description: string; priceRangeV2: { minVariantPrice: { amount: string; currencyCode: string }; maxVariantPrice: { amount: string } }; variants: { nodes: Array<{ title: string; price: string; compareAtPrice: string | null; availableForSale: boolean }> } }> }
}

const TTL = 15 * 60_000
let cache: { at: number; text: string } | null = null
let inflight: Promise<string> | null = null

export const htmlToText = (html: string) => String(html || '')
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(p|div|li|h[1-6])>|<br\s*\/?>/gi, '\n')
  .replace(/<li[^>]*>/gi, '- ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[ \t]+/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean).join('\n')

export function formatKnowledge(d: Data): string {
  const out: string[] = []
  const site = d.shop.primaryDomain?.url || ''
  out.push(`STORE: ${d.shop.name} (${site}). Support email: ${d.shop.email}. Currency: ${d.shop.currencyCode}.`)
  out.push('\nPRODUCTS (live):')
  for (const p of d.products.nodes) {
    const v = p.variants.nodes.map((x) => `${x.title} ${x.price}${x.compareAtPrice && Number(x.compareAtPrice) > Number(x.price) ? ` (was ${x.compareAtPrice})` : ''}${x.availableForSale ? '' : ' SOLD OUT'}`).join('; ')
    out.push(`- ${p.title} | ${p.onlineStoreUrl || `${site}/products/${p.handle}`} | options: ${v} | ${p.description.replace(/\s+/g, ' ')}`)
  }
  const wanted = ['SHIPPING_POLICY', 'REFUND_POLICY', 'CONTACT_INFORMATION', 'TERMS_OF_SERVICE']
  out.push('\nPOLICIES (live):')
  for (const pol of d.shop.shopPolicies.filter((x) => wanted.includes(x.type))) {
    const max = pol.type === 'TERMS_OF_SERVICE' ? 1500 : 5000
    out.push(`## ${pol.title}\n${htmlToText(pol.body).slice(0, max)}`)
  }
  return out.join('\n').slice(0, 60_000)
}

export async function storeKnowledge(): Promise<string> {
  if (!shopifyConfigured()) return ''
  if (cache && Date.now() - cache.at < TTL) return cache.text
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const { data, errors } = await adminGraphql<Data>(QUERY)
      if (!data) throw new Error(errors.map((e) => e.message).join('; ') || 'no data')
      cache = { at: Date.now(), text: formatKnowledge(data) }
    } catch (e) {
      console.error('[knowledge] store data unavailable:', (e as Error).message)
      cache = { at: Date.now() - TTL + 60_000, text: cache?.text ?? '' } // retry in a minute, keep the last good copy
    } finally { inflight = null }
    return cache!.text
  })()
  return inflight
}

export function _resetKnowledge() { cache = null; inflight = null }
