// Test helpers: a fake Shopify store and a fake Anthropic API (streaming + non-streaming, with tool use).
export const ORDER = {
  name: '#1001', email: 'Jane.Doe@Example.com', createdAt: '2026-12-01T15:00:00Z', processedAt: '2026-12-01T15:00:00Z', cancelledAt: null, cancelReason: null, closed: false,
  displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', returnStatus: 'NO_RETURN',
  totalPriceSet: { presentmentMoney: { amount: '59.9', currencyCode: 'USD' } }, subtotalPriceSet: { presentmentMoney: { amount: '59.9', currencyCode: 'USD' } },
  totalShippingPriceSet: { presentmentMoney: { amount: '0.0', currencyCode: 'USD' } }, totalDiscountsSet: { presentmentMoney: { amount: '0.0', currencyCode: 'USD' } },
  totalRefundedSet: { presentmentMoney: { amount: '0.0', currencyCode: 'USD' } }, discountCodes: [],
  shippingLines: { nodes: [{ title: 'Free Shipping' }] },
  lineItems: { nodes: [{ title: 'GloryGain Maca Root Capsules', variantTitle: 'Buy 2 Get 1 Free', quantity: 1, currentQuantity: 1, originalTotalSet: { presentmentMoney: { amount: '59.9', currencyCode: 'USD' } } }] },
  fulfillments: [{ status: 'SUCCESS', displayStatus: 'IN_TRANSIT', createdAt: '2026-12-02T10:00:00Z', inTransitAt: '2026-12-03T10:00:00Z', deliveredAt: null, estimatedDeliveryAt: '2026-12-09T00:00:00Z',
    trackingInfo: [{ number: '9400111899223344556677', url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556677', company: 'USPS' }],
    fulfillmentLineItems: { nodes: [{ quantity: 1, lineItem: { title: 'GloryGain Maca Root Capsules' } }] } }],
  refunds: [],
}

export const KNOWLEDGE = {
  shop: { name: 'GloryGain', email: 'support@glorygain.com', description: 'Ayurvedic supplements.', currencyCode: 'USD', primaryDomain: { url: 'https://glorygain.com' },
    shopPolicies: [{ type: 'SHIPPING_POLICY', title: 'Shipping', body: '<p>Free US shipping.</p><p>Processing 1-2 business days.</p>', url: 'x' }, { type: 'PRIVACY_POLICY', title: 'Privacy', body: '<p>secret-ish long privacy</p>', url: 'y' }] },
  products: { nodes: [{ title: 'GloryGain Maca Root Capsules', handle: 'organic-maca-root-powder-capsules', productType: 'Vitamins', vendor: 'GloryGain', tags: ['maca', 'energy'],
    onlineStoreUrl: 'https://glorygain.com/products/organic-maca-root-powder-capsules', description: 'Three colors of maca.',
    options: [{ name: 'Bundle', values: ['Buy 1 Bottle', 'Buy 2 Get 1 Free'] }],
    priceRangeV2: { minVariantPrice: { amount: '29.95', currencyCode: 'USD' }, maxVariantPrice: { amount: '89.85' } },
    variants: { nodes: [{ title: 'Buy 1 Bottle', price: '29.95', compareAtPrice: '49.95', availableForSale: true }, { title: 'Buy 2 Get 1 Free', price: '59.90', compareAtPrice: null, availableForSale: false }] },
    collections: { nodes: [{ title: 'Ayurvedic Supplements' }] } }] },
  collections: { nodes: [{ title: 'Ayurvedic Supplements', handle: 'ayurvedic', description: 'Natural daily support.', productsCount: { count: 2 } }] },
  pages: [{ title: 'FAQ', handle: 'faq', body: '<h2>How many capsules a day?</h2><p>Take 2 capsules daily with food.</p>' }],
  articles: [{ title: 'What is maca?', handle: 'what-is-maca', summary: '<p>Maca is a Peruvian root.</p>', body: '<p>long</p>', blog: { handle: 'news', title: 'News' } }],
}

export type Call = { url: string; init: RequestInit & { body?: unknown } }
export const calls: Call[] = []
export const lastLlmBodies: Array<Record<string, unknown>> = []
export const state = { emailRedacted: false, tokenRequests: 0, elevenHang: false, noContentScopes: false, staleFirstToken: false, searchMisses: false, orderFetches: 0, emailDenied: false }

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const sse = (events: unknown[]) => new Response(events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })

/** Anthropic: if the last user turn is plain text mentioning an order + email -> "Let me check." + tool_use; after a tool_result -> answer from it. */
function anthropic(body: { stream?: boolean; messages: Array<{ role: string; content: unknown }>; tools?: unknown[] }) {
  lastLlmBodies.push(body as unknown as Record<string, unknown>)
  const last = body.messages[body.messages.length - 1]
  let text: string, tool: { id: string; name: string; input: Record<string, string> } | null = null
  if (Array.isArray(last.content) && (last.content[0] as { type: string }).type === 'tool_result') {
    // Like the real API (adaptive thinking is on by default): the thinking block must come back unchanged before the tool_use.
    const prev = body.messages[body.messages.length - 2]
    const first = Array.isArray(prev.content) ? (prev.content[0] as { type?: string; signature?: string; thinking?: string }) : null
    if (!first || first.type !== 'thinking' || first.signature !== 'sig_test_abc' || first.thinking !== '')
      return json({ type: 'error', error: { type: 'invalid_request_error', message: 'messages.1.content.0.type: Expected `thinking` or `redacted_thinking`, but found `tool_use`.' } }, 400)
    const r = JSON.parse((last.content[0] as { content: string }).content)
    text = r.verified
      ? `Your order ${r.order_number} has shipped with ${r.shipments[0].tracking[0].carrier}, tracking ${r.shipments[0].tracking[0].number}. It is ${r.shipments[0].status} and expected by ${r.shipments[0].estimated_delivery}.`
      : `I couldn't find an order with that number and email together. Could you double-check both?`
  } else {
    const t = String(last.content)
    const num = /#?(\d{3,})/.exec(t)?.[1], email = /\S+@\S+\.\w+/.exec(t)?.[0]
    if (body.tools && num && email) { text = 'Let me check that for you.'; tool = { id: 'toolu_1', name: 'lookup_order', input: { order_number: num, email } } }
    else text = 'I can help with that. What is your order number and the email you used at checkout?'
  }
  if (!body.stream) {
    const content: unknown[] = [{ type: 'thinking', thinking: '', signature: 'sig_test_abc' }, { type: 'text', text }]
    if (tool) content.push({ type: 'tool_use', ...tool })
    return json({ content, stop_reason: tool ? 'tool_use' : 'end_turn' })
  }
  const ev: unknown[] = [{ type: 'message_start', message: {} },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig_test_' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }]
  for (const w of text.match(/\S+\s*/g) ?? []) ev.push({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: w } })
  ev.push({ type: 'content_block_stop', index: 1 })
  if (tool) {
    ev.push({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} } })
    const js = JSON.stringify(tool.input)
    ev.push({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: js.slice(0, 10) } })
    ev.push({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: js.slice(10) } })
    ev.push({ type: 'content_block_stop', index: 2 })
  }
  ev.push({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' } }, { type: 'message_stop' })
  return sse(ev)
}

export function installFetchMock() {
  calls.length = 0
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input)
    calls.push({ url, init })
    if (url === 'https://glorygain.myshopify.com/admin/oauth/access_token') { state.tokenRequests++; return json({ access_token: state.staleFirstToken && state.tokenRequests === 1 ? 'shpat_stale' : 'shpat_test_token', scope: 'read_orders', expires_in: 86399 }) }
    if (url.startsWith('https://glorygain.myshopify.com/admin/api/')) {
      const b = JSON.parse(String(init.body))
      const stale = (init.headers as Record<string, string>)['X-Shopify-Access-Token'] === 'shpat_stale'   // issued before read_all_orders
      const redact = state.emailRedacted ? { errors: [{ message: 'This app is not approved to use the email field.' }] } : {}
      if (b.query.includes('OrderLookup')) {
        const match = /"#?(\w+)"/.exec(b.variables.q)?.[1]
        const nodes = match === '1001' && !stale && !state.searchMisses ? [{ id: 'gid://shopify/Order/1', name: ORDER.name }] : []
        return json({ data: { orders: { nodes } } })
      }
      if (b.query.includes('OrderNames')) return json({ data: { orders: { nodes: stale ? [] : [{ id: 'gid://shopify/Order/2', name: '#1000' }, { id: 'gid://shopify/Order/1', name: ORDER.name }] } } })
      if (b.query.includes('OrderById')) {
        state.orderFetches++
        // Like Shopify: a field the app is not approved for (statusPageUrl; email when state.emailDenied) empties the whole order.
        if (/statusPageUrl/.test(b.query)) return json({ data: { order: null }, errors: [{ message: 'This app is not approved to use the statusPageUrl field.' }] })
        if (state.emailDenied && /\bemail\b/.test(b.query)) return json({ data: { order: null }, errors: [{ message: 'This app is not approved to use the email field.' }] })
        const order = b.variables.id === 'gid://shopify/Order/1' ? { ...ORDER, email: state.emailRedacted ? null : ORDER.email } : null
        return json({ data: { order }, ...redact })
      }
      if (b.query.includes('KnowledgeShop')) return json({ data: { shop: KNOWLEDGE.shop, collections: KNOWLEDGE.collections } })
      if (b.query.includes('KnowledgeProducts')) return json({ data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: KNOWLEDGE.products.nodes } } })
      if (b.query.includes('KnowledgePages')) return state.noContentScopes ? json({ data: null, errors: [{ message: 'Access denied for pages field. Required access: `read_online_store_pages`' }] }) : json({ data: { pages: { nodes: KNOWLEDGE.pages } } })
      if (b.query.includes('KnowledgeArticles')) return state.noContentScopes ? json({ data: null, errors: [{ message: 'Access denied for articles field.' }] }) : json({ data: { articles: { nodes: KNOWLEDGE.articles } } })
      return json({ data: null, errors: [{ message: 'unexpected' }] })
    }
    if (url === 'https://api.anthropic.com/v1/messages') return anthropic(JSON.parse(String(init.body)))
    if (url.startsWith('https://api.elevenlabs.io/')) {
      if (state.elevenHang) return new Promise<Response>((_, reject) => { // never answers; only the caller's timeout ends it
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })))
      })
      return new Response(new Uint8Array(4096).fill(7), { headers: { 'content-type': 'audio/mpeg' } }) // not real mp3: exercises the widget's fallback
    }
    if (/^https:\/\/[a-z0-9]+\.tts\.speech\.microsoft\.com\/cognitiveservices\/v1$/.test(url)) {
      if ((init.headers as Record<string, string>)['Ocp-Apim-Subscription-Key'] !== 'az_test_key') return new Response('', { status: 401 })
      return new Response(new Uint8Array(2048).fill(9), { headers: { 'content-type': 'audio/mpeg' } })
    }
    if (url.startsWith('https://fonts.googleapis.com')) return new Response('')
    throw new Error('unexpected fetch ' + url)
  }) as typeof fetch
}

export function baseEnv(extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    ORDER_EMAIL_REQUIRED: 'true', // the strict mode; tests of the order-number-only mode set 'false'
    ANTHROPIC_API_KEY: 'sk-ant-test-key-123456', ELEVENLABS_API_KEY: 'el_test_key', ELEVENLABS_VOICE_ID: 'VoiceId1234567890',
    WIDGET_KEY: 'pk_glorygain_test_1234', WIDGET_SIGNING_SECRET: 'x'.repeat(40), ALLOWED_DOMAINS: 'glorygain.com',
    SHOPIFY_STORE_DOMAIN: 'glorygain.myshopify.com', SHOPIFY_CLIENT_ID: 'cid', SHOPIFY_CLIENT_SECRET: 'shpss_secret', ORDER_LOOKUP_ENABLED: 'true', STORE_KNOWLEDGE_ENABLED: 'true',
    ...extra,
  })
}
