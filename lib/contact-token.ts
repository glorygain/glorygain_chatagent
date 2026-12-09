import { createHmac, timingSafeEqual } from 'node:crypto'
const secret = () => process.env.WIDGET_SIGNING_SECRET || ''
const mac = (exp: string) => createHmac('sha256', secret()).update(`contact:${exp}`).digest('hex')
export function createContactToken(now = Date.now()): string {
  const exp = String(Math.floor(now / 1000) + 2 * 3600)
  return `${exp}.${mac(exp)}`
}
export function verifyContactToken(token: string, now = Date.now()): boolean {
  if (!secret()) return false
  const [exp, given] = String(token).split('.')
  if (!/^\d{9,12}$/.test(exp ?? '') || !/^[0-9a-f]{64}$/.test(given ?? '')) return false
  if (Number(exp) < now / 1000) return false
  return timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(mac(exp), 'hex'))
}
