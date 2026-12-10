import { timingSafeEqual } from 'node:crypto'

const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }

/** "Authorization: Bearer <ADMIN_TOKEN>" (24+ chars). Vercel Cron may also use CRON_SECRET when `allowCron` is set. */
export function adminAuthorized(req: Request, allowCron = false): boolean {
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!got) return false
  const admin = (process.env.ADMIN_TOKEN ?? '').trim()
  if (admin.length >= 24 && same(got, admin)) return true
  const cron = (process.env.CRON_SECRET ?? '').trim()
  return allowCron && cron.length >= 16 && same(got, cron)
}
