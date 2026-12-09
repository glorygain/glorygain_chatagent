import { createHash } from 'node:crypto'

/**
 * Fixed-window counter. With Upstash Redis (UPSTASH_REDIS_REST_URL + _TOKEN, or Vercel's KV_REST_API_URL + _TOKEN)
 * the counts are shared by every server instance; otherwise they are kept per instance (still useful, but weaker).
 */
const mem = new Map<string, { n: number; exp: number }>()

async function redisIncr(key: string, windowSec: number): Promise<number | null> {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim()
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim()
  if (!url || !token) return null
  try {
    const r = await fetch(`${url.replace(/\/+$/, '')}/pipeline`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify([['INCR', key], ['EXPIRE', key, String(windowSec)]]),
      signal: AbortSignal.timeout(2500),
    })
    if (!r.ok) return null
    const n = Number(((await r.json()) as Array<{ result?: unknown }>)[0]?.result)
    return Number.isFinite(n) ? n : null
  } catch { return null }
}

const keyOf = (bucket: string, id: string, windowSec: number, now: number) =>
  `gg:${bucket}:${createHash('sha256').update(id).digest('base64url').slice(0, 22)}:${Math.floor(now / 1000 / windowSec)}`

/** Reads the current count without adding a hit. */
export async function currentCount(bucket: string, id: string, windowSec: number, now = Date.now()): Promise<number> {
  const key = keyOf(bucket, id, windowSec, now)
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim()
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim()
  if (url && token) {
    try {
      const r = await fetch(`${url.replace(/\/+$/, '')}/get/${encodeURIComponent(key)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2500) })
      if (r.ok) { const n = Number(((await r.json()) as { result?: unknown }).result); return Number.isFinite(n) ? n : 0 }
    } catch { /* fall back to memory */ }
  }
  const e = mem.get(key)
  return e && e.exp > now ? e.n : 0
}

/** Counts one hit. Returns true when `id` is OVER `limit` hits in the current `windowSec` window. */
export async function overLimit(bucket: string, id: string, limit: number, windowSec: number, now = Date.now()): Promise<boolean> {
  const key = keyOf(bucket, id, windowSec, now)
  let n = await redisIncr(key, windowSec)
  if (n === null) {
    const e = mem.get(key)
    if (!e || e.exp <= now) { mem.set(key, { n: 1, exp: now + windowSec * 1000 }); n = 1 } else n = ++e.n
    if (mem.size > 5000) for (const [k, v] of mem) if (v.exp <= now) mem.delete(k)
  }
  return n > limit
}

export function _resetLimits() { mem.clear() }
