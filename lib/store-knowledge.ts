import { adminGraphql, shopifyConfigured } from './shopify'
import { after } from 'next/server'
import { kvGet, kvSet } from './kv'

/**
 * The assistant's knowledge of the store, built ONCE from Shopify and reused for every customer question:
 * shop details, every active product (full description, options, variants, prices, stock, collections),
 * collections (categories), published pages (About, FAQ, ...), recent blog articles and the store policies.
 * Optionally also the text of public pages listed in KNOWLEDGE_URLS (e.g. a homepage FAQ section).
 *
 * Where it lives: in memory, and in Upstash Redis when connected (then all server instances share one copy and it
 * survives restarts). It is rebuilt every KNOWLEDGE_REFRESH_MINUTES (default 360 = 6 hours) in the background,
 * so customers never wait for it, and on demand with POST /api/knowledge (ADMIN_TOKEN).
 * Each source is optional: a missing scope (pages, blogs) is reported, never fatal.
 */

const PRODUCTS = `query KnowledgeProducts($after: String) {
  products(first: 50, after: $after, query: "status:active", sortKey: TITLE) {
    pageInfo { hasNextPage endCursor }
    nodes {
      title handle productType vendor tags onlineStoreUrl description(truncateAt: 2500)
      options { name values }
      priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount } }
      variants(first: 30) { nodes { title price compareAtPrice availableForSale } }
      collections(first: 6) { nodes { title } }
    }
  }
}`
const SHOP = `query KnowledgeShop {
  shop { name email description currencyCode primaryDomain { url } shopPolicies { type title body url } }
  collections(first: 60, sortKey: TITLE) { nodes { title handle description(truncateAt: 800) productsCount { count } } }
}`
const PAGES = `query KnowledgePages { pages(first: 60, query: "published_status:published", sortKey: TITLE) { nodes { title handle body } } }`
const ARTICLES = `query KnowledgeArticles {
  articles(first: 30, query: "published_status:published", sortKey: PUBLISHED_AT, reverse: true) { nodes { title handle summary body blog { handle title } } }
}`

type Money = { amount: string; currencyCode?: string }
interface Product {
  title: string; handle: string; productType: string; vendor: string; tags: string[]; onlineStoreUrl: string | null; description: string
  options: Array<{ name: string; values: string[] }>
  priceRangeV2: { minVariantPrice: Money; maxVariantPrice: Money }
  variants: { nodes: Array<{ title: string; price: string; compareAtPrice: string | null; availableForSale: boolean }> }
  collections: { nodes: Array<{ title: string }> }
}
interface ShopData {
  shop: { name: string; email: string; description: string | null; currencyCode: string; primaryDomain: { url: string }; shopPolicies: Array<{ type: string; title: string; body: string; url: string }> }
  collections?: { nodes: Array<{ title: string; handle: string; description: string; productsCount: { count: number } | null }> }
}
interface Sources {
  shop: ShopData
  products: Product[]
  pages: Array<{ title: string; handle: string; body: string }> | null
  articles: Array<{ title: string; handle: string; summary: string | null; body: string; blog: { handle: string; title: string } }> | null
  extra: Array<{ url: string; text: string }>
}
export interface KnowledgeInfo { builtAt: string | null; chars: number; products: number; collections: number; pages: number | null; articles: number | null; extraUrls: number; notes: string[] }

const MAX_CHARS = 200_000          // ~50k tokens; cached by the model API, so each question only pays a small cache read
const refreshMs = () => Math.max(5, Number(process.env.KNOWLEDGE_REFRESH_MINUTES) || 360) * 60_000
const KV_KEY = 'gg:knowledge:v2'

export const htmlToText = (html: string) => String(html || '')
  .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(p|div|li|h[1-6]|tr|section|article|summary|details)>|<br\s*\/?>/gi, '\n')
  .replace(/<li[^>]*>/gi, '- ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[ \t]+/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean).join('\n')

const one = (t: string) => t.replace(/\s+/g, ' ').trim()

export function formatKnowledge(src: Sources): string {
  const { shop } = src.shop
  const site = (shop.primaryDomain?.url || '').replace(/\/+$/, '')
  const out: string[] = []
  out.push(`STORE: ${shop.name} (${site}). Support email: ${shop.email}. Currency: ${shop.currencyCode}.`)
  if (shop.description) out.push(`About the store: ${one(shop.description)}`)

  out.push(`\nPRODUCTS (${src.products.length}, live from the store; link customers to the product page):`)
  for (const p of src.products) {
    const url = p.onlineStoreUrl || `${site}/products/${p.handle}`
    const variants = p.variants.nodes.map((x) => `${x.title === 'Default Title' ? 'Standard' : x.title} ${x.price}${x.compareAtPrice && Number(x.compareAtPrice) > Number(x.price) ? ` (was ${x.compareAtPrice})` : ''}${x.availableForSale ? '' : ' SOLD OUT'}`).join('; ')
    const options = p.options.filter((o) => !(o.name === 'Title' && o.values.length === 1)).map((o) => `${o.name}: ${o.values.join(', ')}`).join(' | ')
    const meta = [p.productType && `type: ${p.productType}`, p.vendor && `brand: ${p.vendor}`, p.collections.nodes.length && `collections: ${p.collections.nodes.map((c) => c.title).join(', ')}`, p.tags.length && `tags: ${p.tags.slice(0, 12).join(', ')}`].filter(Boolean).join(' | ')
    out.push(`\n### ${p.title}\nURL: ${url}\n${meta ? meta + '\n' : ''}${options ? `Options: ${options}\n` : ''}Prices (${p.priceRangeV2.minVariantPrice.currencyCode ?? shop.currencyCode}): ${variants}\n${one(p.description)}`)
  }

  const cols = src.shop.collections?.nodes ?? []
  if (cols.length) {
    out.push('\nCOLLECTIONS / CATEGORIES:')
    for (const c of cols) out.push(`- ${c.title} (${site}/collections/${c.handle})${c.productsCount ? `, ${c.productsCount.count} products` : ''}${c.description ? `: ${one(c.description)}` : ''}`)
  }
  if (src.pages?.length) {
    out.push('\nSTORE PAGES:')
    for (const pg of src.pages) out.push(`\n## ${pg.title} (${site}/pages/${pg.handle})\n${htmlToText(pg.body).slice(0, 6000)}`)
  }
  if (src.articles?.length) {
    out.push('\nBLOG ARTICLES (most recent first):')
    for (const a of src.articles) out.push(`\n## ${a.title} (${site}/blogs/${a.blog.handle}/${a.handle})\n${htmlToText(a.summary || a.body).slice(0, a.summary ? 1200 : 2500)}`)
  }
  const wanted = ['SHIPPING_POLICY', 'REFUND_POLICY', 'CONTACT_INFORMATION', 'TERMS_OF_SERVICE', 'SUBSCRIPTION_POLICY', 'LEGAL_NOTICE']
  const pols = shop.shopPolicies.filter((x) => wanted.includes(x.type) && x.body)
  if (pols.length) {
    out.push('\nPOLICIES:')
    for (const pol of pols) out.push(`## ${pol.title}\n${htmlToText(pol.body).slice(0, pol.type === 'TERMS_OF_SERVICE' ? 2500 : 8000)}`)
  }
  for (const e of src.extra) out.push(`\nFROM ${e.url}:\n${e.text}`)
  return out.join('\n').slice(0, MAX_CHARS)
}

async function optional<T>(query: string, pick: (d: T) => unknown[], label: string, notes: string[]) {
  try {
    const { data, errors } = await adminGraphql<T>(query)
    if (!data) { notes.push(`${label}: not loaded (${errors.map((e) => e.message).join('; ').slice(0, 200) || 'no data'})`); return null }
    return pick(data)
  } catch (e) { notes.push(`${label}: not loaded (${(e as Error).message})`); return null }
}

/** Public pages (KNOWLEDGE_URLS, comma separated, https only, up to 10) as plain text. */
async function extraPages(notes: string[]) {
  const urls = (process.env.KNOWLEDGE_URLS ?? '').split(/[\s,]+/).filter((u) => /^https:\/\/[^\s/]+\.[^\s/]+/i.test(u)).slice(0, 10)
  const out: Array<{ url: string; text: string }> = []
  for (const url of urls) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'glorygain-assistant (knowledge refresh)', accept: 'text/html,text/plain' }, signal: AbortSignal.timeout(8000) })
      if (!r.ok) { notes.push(`${url}: HTTP ${r.status}`); continue }
      let html = (await r.text()).slice(0, 2_000_000)
      html = html.replace(/<(header|footer|nav)[\s\S]*?<\/\1>/gi, ' ')     // menus repeat on every page
      out.push({ url, text: htmlToText(html).slice(0, 10_000) })
    } catch (e) { notes.push(`${url}: ${(e as Error).message}`) }
  }
  return out
}

export async function buildKnowledge(): Promise<{ text: string; info: KnowledgeInfo }> {
  const notes: string[] = []
  const shopRes = await adminGraphql<ShopData>(SHOP)
  if (!shopRes.data?.shop) throw new Error(shopRes.errors.map((e) => e.message).join('; ') || 'shop data unavailable')
  if (!shopRes.data.collections) notes.push('collections: not loaded')
  const products: Product[] = []
  let after: string | null = null
  for (let page = 0; page < 5; page++) {                              // up to 250 products
    const r: { data: { products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Product[] } } | null; errors: Array<{ message: string }> } =
      await adminGraphql(PRODUCTS, { after })
    if (!r.data) { notes.push(`products: ${r.errors.map((e) => e.message).join('; ').slice(0, 200)}`); break }
    products.push(...r.data.products.nodes)
    if (!r.data.products.pageInfo.hasNextPage) break
    after = r.data.products.pageInfo.endCursor
  }
  const [pages, articles, extra] = await Promise.all([
    optional<{ pages: { nodes: Sources['pages'] } }>(PAGES, (d) => d.pages.nodes ?? [], 'pages (needs the read_online_store_pages scope)', notes),
    optional<{ articles: { nodes: Sources['articles'] } }>(ARTICLES, (d) => d.articles.nodes ?? [], 'blog articles (needs the read_content scope)', notes),
    extraPages(notes),
  ])
  const src: Sources = { shop: shopRes.data, products, pages: pages as Sources['pages'], articles: articles as Sources['articles'], extra }
  const text = formatKnowledge(src)
  const info: KnowledgeInfo = {
    builtAt: new Date().toISOString(), chars: text.length, products: products.length, collections: shopRes.data.collections?.nodes.length ?? 0,
    pages: src.pages ? src.pages.length : null, articles: src.articles ? src.articles.length : null, extraUrls: extra.length, notes,
  }
  return { text, info }
}

type Entry = { at: number; text: string; info: KnowledgeInfo }
let mem: Entry | null = null
let inflight: Promise<Entry | null> | null = null
let failedAt = 0

/** Rebuilds now and saves it (memory + Redis). Returns null if Shopify could not be read; the last good copy stays. */
export function refreshKnowledge(): Promise<Entry | null> {
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const { text, info } = await buildKnowledge()
      const e: Entry = { at: Date.now(), text, info }
      mem = e
      await kvSet(KV_KEY, JSON.stringify(e), 30 * 24 * 3600)        // kept 30 days; freshness is decided by `at`
      console.log('[knowledge] rebuilt', JSON.stringify({ ...info, notes: info.notes.length }))
      return e
    } catch (err) {
      console.error('[knowledge] rebuild failed:', (err as Error).message)
      failedAt = Date.now()
      return null
    } finally { inflight = null }
  })()
  return inflight
}

function inBackground(job: () => Promise<unknown>) {
  try { after(job) }                 // Next.js runs it after the response is sent: the customer never waits for a rebuild
  catch { void job() }               // outside a request (tests, scripts)
}

async function current(): Promise<Entry | null> {
  if (mem) return mem
  const raw = await kvGet(KV_KEY)
  if (raw) { try { mem = JSON.parse(raw) as Entry; return mem } catch { /* rebuild */ } }
  return null
}

/** The knowledge text for a customer question. Builds it the first time; afterwards serves the saved copy. */
export async function storeKnowledge(): Promise<string> {
  if (!shopifyConfigured()) return ''
  let e = await current()
  if (!e && Date.now() - failedAt > 60_000) e = await refreshKnowledge() // very first time: build it now (retry at most once a minute)
  else if (e && Date.now() - e.at > refreshMs()) inBackground(refreshKnowledge) // old: answer with it, rebuild after
  return e?.text ?? ''
}

export async function knowledgeInfo(): Promise<(KnowledgeInfo & { ageMinutes: number | null }) | null> {
  const e = await current()
  return e ? { ...e.info, ageMinutes: Math.round((Date.now() - e.at) / 60_000) } : null
}
export async function knowledgeText(): Promise<string | null> { return (await current())?.text ?? null }

export function _resetKnowledge() { mem = null; inflight = null; failedAt = 0 }
