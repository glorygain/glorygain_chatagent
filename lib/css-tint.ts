/**
 * A CSS `filter` that paints any image (here: the logo) in one flat colour, keeping its transparency.
 * Unlike a CSS mask or a canvas, a filter needs no CORS headers on the image, so it works with the logo on Shopify's CDN.
 * brightness(0) turns every visible pixel black; the chain after it lifts black to the target colour. The chain is found by a
 * small deterministic search (the usual "hex to CSS filter" method) and cached per colour.
 */

type RGB = [number, number, number]

const clamp = (v: number) => Math.max(0, Math.min(255, v))

function multiply(c: RGB, m: number[]): RGB {
  return [
    clamp(c[0] * m[0] + c[1] * m[1] + c[2] * m[2]),
    clamp(c[0] * m[3] + c[1] * m[4] + c[2] * m[5]),
    clamp(c[0] * m[6] + c[1] * m[7] + c[2] * m[8]),
  ]
}
function hueRotate(c: RGB, deg: number): RGB {
  const a = (deg / 180) * Math.PI, s = Math.sin(a), k = Math.cos(a)
  return multiply(c, [
    0.213 + k * 0.787 - s * 0.213, 0.715 - k * 0.715 - s * 0.715, 0.072 - k * 0.072 + s * 0.928,
    0.213 - k * 0.213 + s * 0.143, 0.715 + k * 0.285 + s * 0.14, 0.072 - k * 0.072 - s * 0.283,
    0.213 - k * 0.213 - s * 0.787, 0.715 - k * 0.715 + s * 0.715, 0.072 + k * 0.928 + s * 0.072,
  ])
}
function sepia(c: RGB, v: number): RGB {
  return multiply(c, [
    0.393 + 0.607 * (1 - v), 0.769 - 0.769 * (1 - v), 0.189 - 0.189 * (1 - v),
    0.349 - 0.349 * (1 - v), 0.686 + 0.314 * (1 - v), 0.168 - 0.168 * (1 - v),
    0.272 - 0.272 * (1 - v), 0.534 - 0.534 * (1 - v), 0.131 + 0.869 * (1 - v),
  ])
}
function saturate(c: RGB, v: number): RGB {
  return multiply(c, [
    0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v,
    0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v,
    0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v,
  ])
}
const linear = (c: RGB, slope: number, icpt = 0): RGB => c.map((x) => clamp(x * slope + icpt * 255)) as RGB
const invert = (c: RGB, v: number): RGB => c.map((x) => clamp((v + (x / 255) * (1 - 2 * v)) * 255)) as RGB

function hsl(c: RGB): RGB {
  const [r, g, b] = c.map((x) => x / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2
  let h = 0, s = 0
  if (mx !== mn) {
    const d = mx - mn
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
    h /= 6
  }
  return [h * 100, s * 100, l * 100]
}

/** Filter values: invert%, sepia%, saturate%, hue-rotate deg, brightness%, contrast% */
type F = [number, number, number, number, number, number]
function apply(f: F): RGB {
  let c: RGB = [0, 0, 0]
  c = invert(c, f[0] / 100); c = sepia(c, f[1] / 100); c = saturate(c, f[2] / 100); c = hueRotate(c, f[3] * 3.6)
  c = linear(c, f[4] / 100); c = linear(c, f[5] / 100, -(0.5 * f[5]) / 100 + 0.5)
  return c
}
function loss(f: F, target: RGB, th: RGB): number {
  const c = apply(f), h = hsl(c)
  return Math.abs(c[0] - target[0]) + Math.abs(c[1] - target[1]) + Math.abs(c[2] - target[2]) +
    Math.abs(h[0] - th[0]) + Math.abs(h[1] - th[1]) + Math.abs(h[2] - th[2])
}
function fix(v: number, i: number): number {
  let max = 100
  if (i === 2) max = 7500; else if (i === 4 || i === 5) max = 200
  if (i === 3) { if (v > max) v %= max; else if (v < 0) v = max + (v % max) }
  else if (v < 0) v = 0; else if (v > max) v = max
  return v
}
function spsa(A: number, a: number[], c: number, start: F, iters: number, target: RGB, th: RGB, rnd: () => number) {
  const alpha = 1, gamma = 0.16667
  let best: F = start, bestLoss = Infinity
  const v = start.slice() as F
  for (let k = 0; k < iters; k++) {
    const ck = c / Math.pow(k + 1, gamma), delta = v.map(() => (rnd() > 0.5 ? 1 : -1))
    const hi = v.map((x, i) => x + ck * delta[i]) as F, lo = v.map((x, i) => x - ck * delta[i]) as F
    const diff = loss(hi, target, th) - loss(lo, target, th)
    for (let i = 0; i < 6; i++) v[i] = fix(v[i] - (a[i] / Math.pow(A + k + 1, alpha)) * (diff / (2 * ck)) * delta[i], i)
    const l = loss(v, target, th)
    if (l < bestLoss) { best = v.slice() as F; bestLoss = l }
  }
  return { values: best, loss: bestLoss }
}

const cache = new Map<string, string>()

/** "#FED402" -> "brightness(0) saturate(100%) invert(…) …"; "" for an invalid colour. */
export function tintFilter(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return ''
  const key = m[1].toUpperCase()
  const hit = cache.get(key)
  if (hit) return hit
  const n = parseInt(key, 16), target: RGB = [(n >> 16) & 255, (n >> 8) & 255, n & 255], th = hsl(target)
  let seed = n || 1
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  let best = { values: [50, 20, 3750, 50, 100, 100] as F, loss: Infinity }
  for (let t = 0; t < 60 && best.loss > 1; t++) {
    const wide = spsa(5, [60, 180, 18000, 600, 1.2, 1.2], 15, [50, 20, 3750, 50, 100, 100], 1000, target, th, rnd)
    const A = wide.loss, a = A + 1
    const narrow = spsa(A, [0.25 * a, 0.25 * a, a, 0.25 * a, 0.2 * a, 0.2 * a], 2, wide.values, 500, target, th, rnd)
    if (narrow.loss < best.loss) best = narrow
  }
  const [i, s, sa, , b, c] = best.values.map(Math.round), deg = Math.round(best.values[3] * 3.6)
  const out = `brightness(0) saturate(100%) invert(${i}%) sepia(${s}%) saturate(${sa}%) hue-rotate(${deg}deg) brightness(${b}%) contrast(${c}%)`
  cache.set(key, out)
  return out
}

/** The colour a filter from tintFilter actually produces (for tests). */
export function filterResult(filter: string): RGB {
  const v = (name: string) => Number(new RegExp(`${name}\\((\\d+)`).exec(filter.replace(/^brightness\(0\) saturate\(100%\) /, ''))?.[1] ?? 0)
  return apply([v('invert'), v('sepia'), v('saturate'), v('hue-rotate') / 3.6, v('brightness'), v('contrast')])
}
