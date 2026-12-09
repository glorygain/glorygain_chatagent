import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installFetchMock, baseEnv, state, calls } from './helpers'
import { lookupOrder, normalizeEmail, normalizeOrderNumber } from '@/lib/orders'
import { _resetLimits } from '@/lib/limit'
import { _resetShopifyToken } from '@/lib/shopify'
import { formatKnowledge, _resetKnowledge, storeKnowledge } from '@/lib/store-knowledge'
import { KNOWLEDGE } from './helpers'

beforeEach(() => { baseEnv(); installFetchMock(); _resetLimits(); _resetShopifyToken(); _resetKnowledge(); state.emailRedacted = false; state.tokenRequests = 0 })

test('normalizes spoken / typed details', () => {
  assert.equal(normalizeOrderNumber(' order #1001 '), '1001')
  assert.equal(normalizeOrderNumber('No. 1001'), '1001')
  assert.equal(normalizeEmail('Jane dot Doe at Example dot com'), 'jane.doe@example.com')
})

test('order number + matching email (any case) -> verified summary, no address/phone/payment', async () => {
  const r = await lookupOrder({ order_number: '#1001', email: 'jane.doe@example.COM' }, 'ip1')
  assert.equal(r.verified, true)
  if (!r.verified) return
  assert.equal(r.order_number, '#1001')
  assert.equal(r.fulfillment_status, 'fulfilled')
  assert.equal(r.shipments[0].tracking[0].carrier, 'USPS')
  assert.equal(r.items[0].option, 'Buy 2 Get 1 Free')
  assert.equal(r.total, '59.90 USD')
  const s = JSON.stringify(r)
  assert.ok(!/address|phone|card|Jane\.Doe@/i.test(s), 'no personal data in the tool result')
  // token was obtained with the client credentials grant and sent as X-Shopify-Access-Token
  const tok = calls.find((c) => c.url.endsWith('/admin/oauth/access_token'))!
  assert.match(String(tok.init.body), /grant_type=client_credentials/)
  const gql = calls.find((c) => c.url.includes('/graphql.json'))!
  assert.equal((gql.init.headers as Record<string, string>)['X-Shopify-Access-Token'], 'shpat_test_token')
})

test('wrong email and unknown order give the SAME answer (no probing)', async () => {
  const a = await lookupOrder({ order_number: '1001', email: 'someone@else.com' }, 'ip2')
  const b = await lookupOrder({ order_number: '9999', email: 'jane.doe@example.com' }, 'ip2')
  assert.deepEqual(a, b)
  assert.equal(a.verified, false)
})

test('fails closed when the app cannot read the order email (protected data not granted)', async () => {
  state.emailRedacted = true
  const r = await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'ip3')
  assert.equal(r.verified, false)
  assert.equal((r as { reason: string }).reason, 'cannot_verify')
})

test('after 5 wrong pairs the visitor is locked out, even with the right pair', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await lookupOrder({ order_number: '1001', email: `x${i}@guess.com` }, 'attacker')).verified, false)
  const r = await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'attacker')
  assert.equal((r as { reason: string }).reason, 'too_many_attempts')
  assert.equal((await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'someone-else')).verified, true)
})

test('rejects junk / injection-shaped input without calling Shopify', async () => {
  const r = await lookupOrder({ order_number: '1001" OR name:*', email: 'jane.doe@example.com' }, 'ip4')
  assert.equal((r as { reason: string }).reason, 'invalid_input')
  assert.equal(calls.filter((c) => c.url.includes('graphql')).length, 0)
})

test('token is cached between lookups', async () => {
  await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'ip5')
  await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'ip5')
  assert.equal(state.tokenRequests, 1)
})

test('store knowledge: live products + chosen policies, privacy policy left out', async () => {
  const t = formatKnowledge(KNOWLEDGE as never)
  assert.match(t, /GloryGain Maca Root Capsules \| https:\/\/glorygain\.com\/products\/organic-maca-root-powder-capsules \| options: Buy 1 Bottle 29\.95 \(was 49\.95\)/)
  assert.match(t, /## Shipping\nFree US shipping\.\nProcessing 1-2 business days\./)
  assert.ok(!t.includes('privacy'))
  assert.ok((await storeKnowledge()).includes('Maca'))
})
