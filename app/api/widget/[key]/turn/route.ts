import { EmptyInputError, MissingKeyError, SttUnavailableError, runTurn, runTurnStream } from '@/lib/pipeline'
import { ProviderError } from '@/lib/errors'
import { createContactToken } from '@/lib/contact-token'
import { settings } from '@/lib/config'
import { clientIp, corsHeaders, gate, jsonError, knowledge, preflight, rateLimited } from '@/lib/guard'
import { toolsFor } from '@/lib/tools'

export const maxDuration = 60
export const dynamic = 'force-dynamic'
const MAX_AUDIO = 5 * 1024 * 1024
const FIELDS = ['text', 'audio', 'history', 'mode', 'speak']
type Ctx = { params: Promise<{ key: string }> }

function describe(err: unknown) {
  if (err instanceof SttUnavailableError) return { status: 422, code: 'stt_unavailable', message: "Voice input isn't available in this browser. Please type your question, or use Chrome, Edge or Safari." }
  if (err instanceof EmptyInputError) return { status: 422, code: 'no_speech', message: "I didn't catch that. Please try again." }
  if (err instanceof MissingKeyError) { console.error('[turn] missing key:', err.provider); return { status: 503, code: `missing_key_${err.provider}`, message: 'This assistant is not fully configured yet.' } }
  if (err instanceof ProviderError) { console.error('[turn] provider error:', err.message); return { status: 502, code: `${err.stage}_${err.provider}_${err.status}`, message: 'The assistant had trouble responding. Please try again.' } }
  console.error('[turn] unexpected error:', err)
  return { status: 500, code: 'internal_error', message: 'Something went wrong. Please try again.' }
}

export async function OPTIONS(req: Request, { params }: Ctx) { return preflight(req, (await params).key) }

export async function POST(req: Request, { params }: Ctx) {
  const g = gate(req, (await params).key)
  if (!g.ok) return g.res
  const origin = g.origin
  const s = settings()
  if (Number(req.headers.get('content-length') ?? 0) > MAX_AUDIO + 256 * 1024) return jsonError(413, 'too_large', 'Recording is too long.', origin)
  if (rateLimited(req, 'turn', s.rateLimit)) return jsonError(429, 'rate_limited', 'You are going a bit fast. Please wait a moment.', origin, { 'Retry-After': '30' })

  let form: FormData
  try { form = await req.formData() } catch { return jsonError(400, 'bad_request', 'Invalid request.', origin) }
  const f: Record<string, string> = {}
  for (const [name, value] of form.entries()) {
    if (!FIELDS.includes(name)) return jsonError(400, 'bad_request', 'Unexpected field.', origin)
    if (name !== 'audio' && typeof value === 'string') f[name] = value
  }
  if ((f.text ?? '').length > 4000 || (f.history ?? '').length > 64_000 || (f.mode && !['text', 'voice'].includes(f.mode)) || (f.speak && !['0', '1'].includes(f.speak))) return jsonError(400, 'bad_request', 'Invalid request.', origin)
  const text = f.text ?? ''
  const a = form.get('audio')
  const audio = a instanceof Blob && a.size > 0 ? a : null
  if (audio && !s.voiceEnabled) return jsonError(403, 'voice_not_in_plan', 'Voice is not enabled.', origin)
  if (text.trim() && !audio && !s.chatEnabled) return jsonError(403, 'chat_not_in_plan', 'Chat is not enabled.', origin)
  if (audio && (audio.size > MAX_AUDIO || !/^(audio|video)\//.test(audio.type))) return jsonError(400, 'bad_audio', 'Unsupported or oversized recording.', origin)
  if (!text.trim() && !audio) return jsonError(400, 'bad_request', 'Send audio or text.', origin)
  const input = { text, audio, history: f.history, mode: f.mode === 'voice' ? ('voice' as const) : ('text' as const), speak: f.speak !== '0', tools: toolsFor(clientIp(req)) }
  const reference = await knowledge()

  if (new URL(req.url).searchParams.get('stream') === '1') {
    const enc = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown) => {
          const e = event as { t?: string; contact?: boolean }
          const out = e.t === 'done' && e.contact ? { ...e, contactToken: createContactToken() } : event
          try { controller.enqueue(enc.encode(`${JSON.stringify(out)}\n`)) } catch { /* the visitor left */ }
        }
        try { await runTurnStream(input, reference, send) } catch (err) { send({ t: 'error', ...describe(err) }) }
        try { controller.close() } catch { /* already closed */ }
      },
    })
    return new Response(stream, { headers: { ...corsHeaders(origin), 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } })
  }

  try {
    const r = await runTurn(input, reference)
    return new Response(new Uint8Array(r.audio), {
      headers: {
        ...corsHeaders(origin), 'Content-Type': r.mime, 'Cache-Control': 'no-store',
        'Access-Control-Expose-Headers': 'X-Transcript, X-Reply, X-Contact-Requested, X-Contact-Token',
        'X-Transcript': encodeURIComponent(r.transcript), 'X-Reply': encodeURIComponent(r.reply),
        'X-Contact-Requested': r.contactRequested ? 'true' : 'false', 'X-Contact-Token': r.contactRequested ? createContactToken() : '',
      },
    })
  } catch (err) { const i = describe(err); return jsonError(i.status, i.code, i.message, origin) }
}
