import { corsHeaders, gate, jsonError, preflight, rateLimited } from '@/lib/guard'
import { verifyContactToken } from '@/lib/contact-token'
import { sanitizeHistory } from '@/lib/history'
import { settings } from '@/lib/config'

export const maxDuration = 30
export const dynamic = 'force-dynamic'
type Ctx = { params: Promise<{ key: string }> }

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '')
const FIELDS = ['visitorId', 'name', 'email', 'phone', 'message', 'history', 'contactToken']
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^[0-9+()\-.\s]*(?:(?:x|ext\.?)\s*[0-9]+)?$/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function OPTIONS(req: Request, { params }: Ctx) { return preflight(req, (await params).key) }

export async function POST(req: Request, { params }: Ctx) {
  const g = gate(req, (await params).key)
  if (!g.ok) return g.res
  const origin = g.origin
  const s = settings()
  if (Number(req.headers.get('content-length') ?? 0) > 64_000) return jsonError(413, 'too_large', 'Submission is too large.', null)
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return jsonError(400, 'invalid_json', 'Invalid contact form.', origin) }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !FIELDS.includes(k))) return jsonError(400, 'invalid_lead', 'Check your contact details.', origin)
  if (typeof body.visitorId !== 'string' || !UUID.test(body.visitorId)) return jsonError(400, 'invalid_lead', 'Check your contact details.', origin)
  const email = clean(body.email, 254).toLowerCase()
  const phone = clean(body.phone, 40)
  if (email && !EMAIL.test(email)) return jsonError(400, 'invalid_lead', 'Enter a valid email address.', origin)
  if (phone && !PHONE.test(phone)) return jsonError(400, 'invalid_lead', 'Enter a valid phone number.', origin)
  if (!verifyContactToken(typeof body.contactToken === 'string' ? body.contactToken : '')) {
    return Response.json({ error: 'The assistant has not requested contact details for this conversation.' }, { status: 400, headers: { ...corsHeaders(origin), 'Cache-Control': 'no-store' } })
  }
  if (rateLimited(req, 'lead', 5)) return Response.json({ error: 'Please wait a moment before sending another request.' }, { status: 429, headers: { ...corsHeaders(origin), 'Cache-Control': 'no-store', 'Retry-After': '60' } })

  const name = clean(body.name, 120)
  const note = clean(body.message, 500)
  const conversation = sanitizeHistory(body.history).map((m) => `${m.role === 'user' ? 'Visitor' : 'Assistant'}: ${m.content.trim()}`).join('\n').slice(-8000)
  const lead = { name, email, phone, message: note, conversation, receivedAt: new Date().toISOString(), origin, business: s.businessName }

  const results: string[] = []
  const url = (process.env.LEAD_WEBHOOK_URL ?? '').trim()
  if (url) {
    try { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lead), signal: AbortSignal.timeout(10_000) }); results.push(r.ok ? 'webhook' : `webhook-${r.status}`) } catch { results.push('webhook-failed') }
  }
  const resend = (process.env.RESEND_API_KEY ?? '').trim(), to = (process.env.LEAD_EMAIL_TO ?? '').trim(), from = (process.env.LEAD_EMAIL_FROM ?? '').trim()
  if (resend && to && from) {
    const text = [`${process.env.LEAD_MODE === 'sales' ? 'New lead' : 'New support request'} from the ${s.businessName} website assistant`, '', `Name: ${name || '-'}`, `Email: ${email || '-'}`, `Phone: ${phone || '-'}`, note ? `Request: ${note}` : '', conversation ? `\nConversation:\n${conversation}` : ''].filter((l) => l !== '').join('\n')
    try {
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: `Bearer ${resend}`, 'content-type': 'application/json' }, body: JSON.stringify({ from, to: to.split(/[\s,;]+/).filter(Boolean), subject: `${process.env.LEAD_MODE === 'sales' ? 'New lead' : 'Support request'} - ${s.businessName} website assistant`, text, reply_to: email || undefined }), signal: AbortSignal.timeout(10_000) })
      results.push(r.ok ? 'email' : `email-${r.status}`)
    } catch { results.push('email-failed') }
  }
  const delivered = results.some((r) => r === 'webhook' || r === 'email')
  console.log('[lead]', JSON.stringify({ ...lead, delivery: results }))
  if (!delivered && (url || (resend && to && from))) return jsonError(502, 'lead_delivery_failed', 'We could not save your request. Please try again in a moment.', origin)
  return Response.json({ ok: true, syncStatus: delivered ? 'sent' : 'logged' }, { headers: { ...corsHeaders(origin), 'Cache-Control': 'no-store' } })
}
