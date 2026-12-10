/**
 * Tiny shared key-value store on Upstash Redis (UPSTASH_REDIS_REST_URL + _TOKEN, or Vercel's KV_REST_API_URL + _TOKEN).
 * Without it, every function returns null / false and callers fall back to per-instance memory.
 */
function conn() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim().replace(/\/+$/, '')
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim()
  return url && token ? { url, token } : null
}
export const kvConfigured = () => !!conn()

export async function kvGet(key: string): Promise<string | null> {
  const c = conn(); if (!c) return null
  try {
    const r = await fetch(`${c.url}/get/${encodeURIComponent(key)}`, { headers: { authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(3000) })
    if (!r.ok) return null
    const v = ((await r.json()) as { result?: unknown }).result
    return typeof v === 'string' ? v : null
  } catch { return null }
}

export async function kvSet(key: string, value: string, ttlSec: number): Promise<boolean> {
  const c = conn(); if (!c) return false
  try {
    const r = await fetch(`${c.url}/pipeline`, {
      method: 'POST', headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' },
      body: JSON.stringify([['SET', key, value, 'EX', String(Math.max(60, Math.floor(ttlSec)))]]), signal: AbortSignal.timeout(5000),
    })
    return r.ok
  } catch { return false }
}
