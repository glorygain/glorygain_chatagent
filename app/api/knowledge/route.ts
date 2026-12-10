import { adminAuthorized } from '@/lib/admin-auth'
import { shopifyConfigured } from '@/lib/shopify'
import { knowledgeInfo, knowledgeText, refreshKnowledge, storeKnowledge } from '@/lib/store-knowledge'
import { kvConfigured } from '@/lib/kv'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * The assistant's knowledge base (private: "Authorization: Bearer <ADMIN_TOKEN>").
 *   GET  /api/knowledge             -> what it knows (built first if this instance has no copy yet): counts, when it was built, anything that could not be loaded
 *   GET  /api/knowledge?text=1      -> the full text the assistant reads
 *   POST /api/knowledge             -> rebuild it now from Shopify (after changing products, pages or policies)
 *   GET  /api/knowledge?refresh=1   -> same as POST, for Vercel Cron (CRON_SECRET also accepted)
 */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const refresh = url.searchParams.get('refresh') === '1'
  if (!adminAuthorized(req, refresh)) return new Response('Not found', { status: 404 })
  if (!shopifyConfigured()) return Response.json({ error: 'Shopify is not connected' }, { status: 503 })
  if (refresh) return POST(req)
  await storeKnowledge() // this server instance has none yet (each instance keeps its own copy without Upstash): build it now
  if (url.searchParams.get('text') === '1') {
    const t = await knowledgeText()
    return new Response(t ?? 'Not built yet: POST /api/knowledge to build it.', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  }
  return Response.json({ sharedStorage: kvConfigured(), knowledge: await knowledgeInfo() }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST(req: Request) {
  if (!adminAuthorized(req, true)) return new Response('Not found', { status: 404 })
  if (!shopifyConfigured()) return Response.json({ error: 'Shopify is not connected' }, { status: 503 })
  const e = await refreshKnowledge()
  if (!e) return Response.json({ ok: false, error: 'Could not read the store. The previous copy is kept. See Vercel logs ([knowledge]).' }, { status: 502 })
  return Response.json({ ok: true, sharedStorage: kvConfigured(), knowledge: e.info }, { headers: { 'cache-control': 'no-store' } })
}
