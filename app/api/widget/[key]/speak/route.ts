import { greetingToSpeech, serverVoiceReady, settings, WIDGET_PHRASES, type SpeakPhrase } from '@/lib/config'
import { corsHeaders, gate, jsonError, preflight, rateLimited } from '@/lib/guard'
import { synthesize } from '@/lib/voice'
import { ProviderError } from '@/lib/errors'

export const maxDuration = 30
export const dynamic = 'force-dynamic'
type Ctx = { params: Promise<{ key: string }> }
const cache = new Map<string, { audio: Buffer; mime: string }>()

export async function OPTIONS(req: Request, { params }: Ctx) { return preflight(req, (await params).key) }

/** Speaks one of the FIXED phrases (greeting, confirmation, declined). Never free text, so it cannot be used as a text-to-speech proxy. */
export async function POST(req: Request, { params }: Ctx) {
  const g = gate(req, (await params).key)
  if (!g.ok) return g.res
  const origin = g.origin
  const s = settings()
  if (!s.voiceEnabled || !serverVoiceReady()) return jsonError(503, 'browser_voice', 'The browser voice is used.', origin)
  let body: unknown
  try { body = await req.json() } catch { return jsonError(400, 'invalid_json', 'Invalid request.', origin) }
  const phrase = (body as { phrase?: string } | null)?.phrase
  if (typeof body !== 'object' || !body || Object.keys(body).length !== 1 || !['greeting', 'confirmation', 'declined'].includes(String(phrase))) return jsonError(400, 'bad_phrase', 'Unknown phrase.', origin)
  const text = (phrase === 'greeting' ? greetingToSpeech(s.greeting) : WIDGET_PHRASES[phrase as Exclude<SpeakPhrase, 'greeting'>]).slice(0, 600)
  const headers = { ...corsHeaders(origin), 'Cache-Control': 'no-store' }
  const ck = [s.ttsModel, s.ttsVoice, text].join('\u0000')
  const hit = cache.get(ck)
  if (hit) return new Response(new Uint8Array(hit.audio), { headers: { ...headers, 'Content-Type': hit.mime } })
  if (rateLimited(req, 'speak', s.rateLimit)) return jsonError(429, 'rate_limited', 'You are going a bit fast. Please wait a moment.', origin, { 'Retry-After': '30' })
  try {
    const sp = await synthesize({ model: s.ttsModel, voice: s.ttsVoice, text, apiKey: process.env.ELEVENLABS_API_KEY!.trim(), timeoutMs: s.ttsTimeoutMs })
    cache.set(ck, sp)
    if (cache.size > 50) cache.delete(cache.keys().next().value as string)
    return new Response(new Uint8Array(sp.audio), { headers: { ...headers, 'Content-Type': sp.mime } })
  } catch (err) {
    if (err instanceof ProviderError) return jsonError(502, `${err.stage}_${err.provider}_${err.status}`, 'Voice is unavailable.', origin)
    return jsonError(500, 'internal_error', 'Voice is unavailable.', origin)
  }
}
