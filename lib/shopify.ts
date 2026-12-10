import { settings } from './config'

/**
 * Server-only Shopify Admin API client.
 * Preferred auth: a Dev Dashboard app installed on the store + the client credentials grant
 * (SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET). Tokens last 24 h and are cached here and renewed automatically.
 * Fallback: SHOPIFY_ADMIN_ACCESS_TOKEN from an older admin-created custom app.
 * None of these values ever reach the browser.
 */
export class ShopifyError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'ShopifyError' }
}

let cached: { token: string; exp: number; shop: string; at: number } | null = null
// A token carries the scopes the store had granted when it was issued. Renewing it hourly (Shopify allows 24 h) means newly
// approved scopes, such as read_all_orders, reach every running server instance within the hour, not the next day.
const MAX_TOKEN_AGE = 3600_000

export function shopifyConfigured(): boolean {
  const s = settings()
  return !!s.shopDomain && (!!s.shopAdminToken || (!!s.shopClientId && !!s.shopClientSecret))
}

function shopHost(): string {
  const d = settings().shopDomain
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(d)) throw new ShopifyError(500, 'SHOPIFY_STORE_DOMAIN must look like your-store.myshopify.com')
  return d
}

async function accessToken(force = false): Promise<string> {
  const s = settings()
  if (s.shopAdminToken) return s.shopAdminToken
  const shop = shopHost()
  if (!force && cached && cached.shop === shop && Date.now() < cached.exp) return cached.token
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: s.shopClientId, client_secret: s.shopClientSecret }).toString(),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new ShopifyError(res.status, `token request failed (${res.status})`) // body may echo details: never logged
  const data = (await res.json()) as { access_token?: string; expires_in?: number }
  if (!data.access_token) throw new ShopifyError(502, 'token response had no access_token')
  const ttl = Math.max(300, Number(data.expires_in) || 86399)
  cached = { token: data.access_token, exp: Date.now() + Math.min((ttl - 300) * 1000, MAX_TOKEN_AGE), shop, at: Date.now() }
  return cached.token
}

/** Runs a GraphQL Admin API query. Partial "errors" (e.g. a redacted protected field) are returned, not thrown. */
export async function adminGraphql<T>(query: string, variables: Record<string, unknown> = {}, opts: { freshToken?: boolean } = {}): Promise<{ data: T | null; errors: Array<{ message: string }> }> {
  const s = settings()
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await accessToken(attempt > 0 || !!opts.freshToken)
    const res = await fetch(`https://${shopHost()}/admin/api/${s.shopApiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(12_000),
    })
    if (res.status === 401 && attempt === 0 && !s.shopAdminToken) { cached = null; continue } // token expired early: get a new one once
    if (!res.ok) throw new ShopifyError(res.status, `Admin API ${res.status}`)
    const body = (await res.json()) as { data?: T; errors?: Array<{ message: string }> | { message?: string } }
    const errors = Array.isArray(body.errors) ? body.errors : body.errors ? [{ message: String(body.errors.message || 'error') }] : []
    return { data: body.data ?? null, errors }
  }
  throw new ShopifyError(401, 'Admin API unauthorized')
}

/** How old this instance's token is (ms); Infinity when it has none. */
export const tokenAge = () => (cached && !settings().shopAdminToken ? Date.now() - cached.at : Infinity)

export function _resetShopifyToken() { cached = null }
