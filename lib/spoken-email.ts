/**
 * Turns an email address said out loud, as a browser's speech recognition writes it, into a real address:
 *   "Z Z d i r e c t i o n xxx at the rate gmail.com"   -> "zzdirectionxxx@gmail.com"
 *   "jane dot doe at gmail dot com"                     -> "jane.doe@gmail.com"
 *   "john underscore smith 42 at yahoo dot co dot uk"   -> "john_smith42@yahoo.co.uk"
 *   "double t triple x at g mail dot com"               -> "ttxxx@gmail.com"
 * Only rewrites when the result is a complete, valid-looking address, so ordinary sentences are left alone.
 */

const STOP = new Set([
  'is', "it's", 'its', 'it', 'email', 'e-mail', 'mail', 'address', 'id', 'my', 'and', 'the', 'was', 'me', 'use', 'used', 'under',
  'with', 'yes', 'yeah', 'ok', 'okay', 'so', 'hi', 'hello', 'hey', 'order', 'number', 'please', 'from', 'to', 'for', 'of', 'that', 'this',
  'check', 'gmail', 'here', 'sure', 'um', 'uh', 'i', "i'm", 'am', 'by', 'on', 'in', 'or', 'but', 'thanks', 'thank', 'you',
])
const SYMBOL: Record<string, string> = {
  dot: '.', period: '.', point: '.', underscore: '_', 'under-score': '_', dash: '-', hyphen: '-', minus: '-', plus: '+',
}
const NUMBER: Record<string, string> = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' }
const REPEAT: Record<string, number> = { double: 2, triple: 3 }
const VALID = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9_])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,24}$/

const clean = (w: string) => w.toLowerCase().replace(/^[("'“‘]+|[)"'”’,;:!?]+$/g, '')

/** One spoken token -> its characters in an address ('' = skip, null = not part of an address). */
function piece(w: string): string | null {
  const t = clean(w)
  if (!t) return null
  if (t in SYMBOL) return SYMBOL[t]
  if (t in NUMBER) return NUMBER[t]
  if (/^[a-z0-9._+-]+$/.test(t)) return t
  return null
}

function localPart(words: string[], end: number): { start: number; text: string } | null {
  let out = '', start = end
  for (let i = end - 1; i >= 0 && end - i <= 14; i--) {
    const raw = words[i]
    if (/[,:;.?!]$/.test(raw) && i !== end - 1) break          // "...address: john at ..." / "order 1001? jane at ..." stop there
    const t = clean(raw)
    if (t in REPEAT) { // "double t": the letter after it is already in `out`; repeat it
      if (out) out = out[0].repeat(REPEAT[t] - 1) + out
      start = i; continue
    }
    if (STOP.has(t) && t.length > 1 && out) break          // spelled letters ("d i r e c t i o n") are never stop words
    const p = piece(raw)
    if (p === null) break
    out = p + out; start = i
  }
  out = out.replace(/^[._+-]+/, '')
  return out ? { start, text: out } : null
}

function domainPart(words: string[]): { end: number; text: string } | null {
  let out = '', best: { end: number; text: string } | null = null
  for (let i = 0; i < words.length && i < 10; i++) {
    const raw = words[i]
    const t = clean(raw).replace(/\.+$/, '')                       // "gmail.com." at the end of a sentence
    const p = t in SYMBOL ? SYMBOL[t] : /^[a-z0-9.-]+$/.test(t) ? t : null
    if (p === null || !t) break
    if (p !== '.' && !out.endsWith('.') && out && /^(and|please|thanks|thank|is|my|the|order|number)$/.test(t)) break
    out += p
    if (/[a-z0-9]\.[a-z]{2,24}$/.test(out)) best = { end: i + 1, text: out }
    const next = clean(words[i + 1] ?? '')
    const continues = next in SYMBOL && SYMBOL[next] === '.' || next.startsWith('.')
    if (best && best.end === i + 1 && (!continues || /[!?,]$/.test(raw))) break
  }
  return best
}

/** Finds the first spoken email in `text` and returns the text with it written as a normal address. */
export function normalizeSpokenEmails(text: string, opts: { voice?: boolean } = {}): { text: string; email: string | null } {
  const words = text.split(/\s+/).filter(Boolean)
  for (let i = 0; i < words.length; i++) {
    const t = clean(words[i])
    let atEnd = -1, left: string[] = [], right: string[] = []
    if (t === 'at' || t === '@') {
      atEnd = i + 1
      // "at the rate (of)", "at sign", "at symbol"
      if (clean(words[atEnd] ?? '') === 'the' && clean(words[atEnd + 1] ?? '') === 'rate') atEnd += clean(words[atEnd + 2] ?? '') === 'of' ? 3 : 2
      else if (/^(sign|symbol)$/.test(clean(words[atEnd] ?? ''))) atEnd += 1
    } else if (opts.voice && words[i].includes('@')) {            // voice: "z z direction xxx@gmail.com": join the spelled letters before it
      const [l, r] = words[i].split('@')
      left = l ? [l] : []; right = r ? [r] : []
      atEnd = i + 1
    } else continue
    const before = [...words.slice(0, i), ...left]
    const after = [...right, ...words.slice(atEnd)]
    const local = localPart(before, before.length)
    const domain = domainPart(after)
    if (!local || !domain) continue
    const email = `${local.text}@${domain.text.replace(/\.+$/, '')}`.toLowerCase()
    if (!VALID.test(email)) continue
    const head = words.slice(0, Math.min(local.start, i)).join(' ')
    const tailStart = atEnd + Math.max(0, domain.end - right.length)
    const trailing = /[.!?,]$/.test(words[tailStart - 1] ?? '') && !/@/.test(words[tailStart - 1] ?? '') ? (words[tailStart - 1].match(/[.!?,]$/)?.[0] ?? '') : ''
    const tail = words.slice(tailStart).join(' ')
    const punct = trailing === '.' ? '' : trailing
    return { text: [head, email + punct, tail].filter(Boolean).join(' '), email }
  }
  return { text, email: null }
}

/** For a value that should be ONLY an email (e.g. the order-lookup tool's input). */
export function spokenEmail(value: string): string | null {
  return normalizeSpokenEmails(value, { voice: true }).email
}
