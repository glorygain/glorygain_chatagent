import { createHash } from 'node:crypto'
import { PUBLIC_KEY_RE, settings } from './config'
import { storeKnowledge } from './store-knowledge'

export { PUBLIC_KEY_RE }

export function originAllowed(origin: string | null, allowed: string[]): boolean {
  if (!origin) return false
  let url: URL
  try { url = new URL(origin) } catch { return false }
  const host = url.hostname.toLowerCase()
  const local = host === 'localhost' || host === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return false
  return allowed.some((e) => (e.startsWith('*.') ? host.endsWith(e.slice(1)) && host.length > e.length - 1 : host === e))
}

export function checkOrigin(req: Request): { ok: boolean; origin: string | null } {
  const origin = req.headers.get('origin')
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  if (!origin) {
    const same = req.headers.get('sec-fetch-site') === 'same-origin'
    return { ok: same, origin: same && host ? `self://${host}` : null }
  }
  try { if (host && new URL(origin).host === host) return { ok: true, origin } } catch { return { ok: false, origin: null } }
  return { ok: originAllowed(origin, settings().allowedDomains), origin }
}

export function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || origin.startsWith('self://')) return { Vary: 'Origin' }
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', Vary: 'Origin' }
}

export function clientIp(req: Request): string {
  const p = req.headers.get('x-vercel-forwarded-for') ?? req.headers.get('x-real-ip')
  if (p) return p.split(',')[0].trim()
  return (req.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim()
}

export function jsonError(status: number, code: string, message: string, origin: string | null, extra: Record<string, string> = {}) {
  return Response.json({ error: message, code }, { status, headers: { ...corsHeaders(origin), 'Cache-Control': 'no-store', ...extra } })
}

/** Resolves the request to the one configured widget, or an error response. */
export function gate(req: Request, key: string): { ok: true; origin: string | null } | { ok: false; res: Response } {
  const s = settings()
  if (!PUBLIC_KEY_RE.test(key) || !s.widgetKey || key !== s.widgetKey) return { ok: false, res: jsonError(404, 'not_found', 'Unknown widget.', null) }
  const { ok, origin } = checkOrigin(req)
  if (!ok) return { ok: false, res: jsonError(403, 'origin_not_allowed', 'This site is not allowed to use this widget.', null) }
  return { ok: true, origin }
}

export function preflight(req: Request, key: string) {
  const s = settings()
  if (!PUBLIC_KEY_RE.test(key) || key !== s.widgetKey) return new Response(null, { status: 404 })
  const { ok, origin } = checkOrigin(req)
  return new Response(null, { status: ok ? 204 : 403, headers: ok ? corsHeaders(origin) : { Vary: 'Origin' } })
}

// Per-visitor rate limit (per server instance). Keeps scripted abuse in check; the Anthropic/ElevenLabs spend caps are your hard stop.
const hits = new Map<string, number[]>()
export function rateLimited(req: Request, bucket: string, perMinute: number): boolean {
  const k = createHash('sha256').update(`${bucket}:${clientIp(req)}`).digest('base64url').slice(0, 16)
  const now = Date.now()
  const list = (hits.get(k) ?? []).filter((t) => now - t < 60_000)
  if (list.length >= perMinute) { hits.set(k, list); return true }
  list.push(now); hits.set(k, list)
  if (hits.size > 5000) for (const [key, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(key)
  return false
}

let cachedKnowledge: { at: number; text: string } | null = null
export async function knowledge(): Promise<string | undefined> {
  const s = settings()
  let text = s.knowledge
  if (s.knowledgeUrl) {
    if (!cachedKnowledge || Date.now() - cachedKnowledge.at > 10 * 60_000) {
      try {
        const r = await fetch(s.knowledgeUrl, { signal: AbortSignal.timeout(8000) })
        cachedKnowledge = { at: Date.now(), text: r.ok ? (await r.text()).slice(0, 120_000) : cachedKnowledge?.text ?? '' }
      } catch { cachedKnowledge = { at: Date.now(), text: cachedKnowledge?.text ?? '' } }
    }
    text = [text, cachedKnowledge.text].filter(Boolean).join('\n\n')
  }
  const live = s.storeKnowledge ? await storeKnowledge() : ''
  const all = [live, text.trim() ? `ADDITIONAL NOTES FROM THE STORE:\n${text.trim()}` : ''].filter(Boolean).join('\n\n')
  return all ? `Reference material about ${s.businessName} (live store data; trust it over anything else):\n${all}` : undefined
}
