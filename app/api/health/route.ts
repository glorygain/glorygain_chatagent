import { adminAuthorized } from '@/lib/admin-auth'
import { serverSttReady, serverVoiceReady, settings } from '@/lib/config'
import { adminGraphql, shopifyConfigured } from '@/lib/shopify'
import { knowledgeInfo, storeKnowledge } from '@/lib/store-knowledge'

export const dynamic = 'force-dynamic'

/**
 * Setup check for the store owner: GET /api/health with header "Authorization: Bearer <ADMIN_TOKEN>".
 * Reports what is configured and working. Never returns secrets, customer data or order details.
 * Without ADMIN_TOKEN set, the route does not exist (404).
 */
export async function GET(req: Request) {
  if (!adminAuthorized(req)) return new Response('Not found', { status: 404 })
  const s = settings()
  const env = (k: string) => !!(process.env[k] ?? '').trim()
  const out: Record<string, unknown> = {
    widgetKey: !!s.widgetKey && /^pk_[A-Za-z0-9_-]{10,40}$/.test(s.widgetKey),
    anthropicKey: env('ANTHROPIC_API_KEY'),
    voice: {
      provider: s.voiceProvider, premiumReady: serverVoiceReady(), serverListening: serverSttReady(),
      ...(s.voiceProvider === 'azure'
        ? { azureKey: env('AZURE_SPEECH_KEY'), azureRegion: s.azureRegion || null, azureVoice: s.azureVoice }
        : { elevenlabsKey: env('ELEVENLABS_API_KEY'), voiceId: !!s.ttsVoice }),
    },
    signingSecret: (process.env.WIDGET_SIGNING_SECRET ?? '').length >= 32,
    allowedDomains: s.allowedDomains,
    leads: { mode: s.leadMode, webhook: env('LEAD_WEBHOOK_URL'), email: env('RESEND_API_KEY') && env('LEAD_EMAIL_TO') && env('LEAD_EMAIL_FROM') },
    sharedRateLimits: env('UPSTASH_REDIS_REST_URL') || env('KV_REST_API_URL'),
    shopify: { configured: shopifyConfigured(), store: s.shopDomain || null, apiVersion: s.shopApiVersion, orderLookup: s.orderLookup },
  }
  if (shopifyConfigured()) {
    const shop: Record<string, unknown> = {}
    try {
      const r = await adminGraphql<{ currentAppInstallation: { accessScopes: Array<{ handle: string }> } }>('{ currentAppInstallation { accessScopes { handle } } }')
      const scopes = r.data?.currentAppInstallation.accessScopes.map((x) => x.handle) ?? []
      shop.connected = true
      shop.scopes = scopes
      shop.missingScopes = ['read_orders', 'read_all_orders', 'read_products', 'read_legal_policies'].filter((x) => !scopes.includes(x))
      const o = await adminGraphql<{ orders: { nodes: Array<{ email: string | null }> } }>('{ orders(first: 1) { nodes { email } } }')
      const hasOrder = (o.data?.orders.nodes.length ?? 0) > 0
      shop.orderEmailReadable = !hasOrder
        ? (scopes.includes('read_all_orders') ? 'no orders yet to test' : 'no orders in the last 60 days are visible: add the read_all_orders scope to look up older orders')
        : !!o.data!.orders.nodes[0].email && !o.errors.length
      shop.recommendedScopes = ['read_all_orders', 'read_online_store_pages', 'read_content'].filter((x) => !scopes.includes(x))
      await storeKnowledge()
      shop.knowledge = await knowledgeInfo()
    } catch (e) { shop.connected = false; shop.error = (e as Error).message }
    out.shopify = { ...(out.shopify as object), ...shop }
  }
  return Response.json(out, { headers: { 'Cache-Control': 'no-store' } })
}
