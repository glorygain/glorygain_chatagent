import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installFetchMock, baseEnv, state, calls, lastLlmBodies } from './helpers'
import { lookupOrder, normalizeEmail, normalizeOrderNumber } from '@/lib/orders'
import { settings } from '@/lib/config'
import { _resetLimits } from '@/lib/limit'
import { _resetShopifyToken } from '@/lib/shopify'
import { knowledgeInfo, _resetKnowledge, storeKnowledge } from '@/lib/store-knowledge'

beforeEach(() => { baseEnv(); installFetchMock(); _resetLimits(); _resetShopifyToken(); _resetKnowledge(); state.emailRedacted = false; state.tokenRequests = 0; state.staleFirstToken = false; state.searchMisses = false; state.orderFetches = 0; state.emailDenied = false })

test('normalizes spoken / typed details', () => {
  assert.equal(normalizeOrderNumber(' order #1001 '), '#1001')
  assert.equal(normalizeOrderNumber('No. 1001'), '1001')
  assert.equal(normalizeOrderNumber('gg#1063'), 'GG#1063')
  assert.equal(normalizeEmail('Jane dot Doe at Example dot com'), 'jane.doe@example.com')
  assert.equal(normalizeEmail('Z Z d i r e c t i o n xxx at the rate gmail.com'), 'zzdirectionxxx@gmail.com')
})

test('order number + matching email (any case) -> verified summary, no address/phone/payment', async () => {
  const r = await lookupOrder({ order_number: '#1001', email: 'jane.doe@example.COM' }, 'ip1')
  assert.equal(r.verified, true)
  if (!r.verified || r.access === 'basic') return assert.fail('expected full details')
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

test('injection-shaped input never reaches the search; junk without a number is refused without calling Shopify', async () => {
  await lookupOrder({ order_number: '1001" OR name:*', email: 'jane.doe@example.com' }, 'ip4')
  const q = calls.filter((c) => c.url.includes('graphql')).map((c) => JSON.parse(String(c.init.body))).find((b) => b.query.includes('OrderLookup'))!.variables.q
  assert.equal(q, 'email:"jane.doe@example.com" OR name:"#1001" OR name:"1001"')
  calls.length = 0
  const r = await lookupOrder({ order_number: '" OR name:*', email: 'jane.doe@example.com' }, 'ip4b')
  assert.equal((r as { reason: string }).reason, 'invalid_input')
  assert.equal(calls.filter((c) => c.url.includes('graphql')).length, 0)
})

test('token is cached between lookups', async () => {
  await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'ip5')
  await lookupOrder({ order_number: '1001', email: 'jane.doe@example.com' }, 'ip5')
  assert.equal(state.tokenRequests, 1)
})

test('store knowledge: products (full details), collections, pages, articles and chosen policies; privacy left out', async () => {
  const t = await storeKnowledge()
  assert.match(t, /### GloryGain Maca Root Capsules\nURL: https:\/\/glorygain\.com\/products\/organic-maca-root-powder-capsules\ntype: Vitamins \| brand: GloryGain \| collections: Ayurvedic Supplements \| tags: maca, energy\nOptions: Bundle: Buy 1 Bottle, Buy 2 Get 1 Free\nPrices \(USD\): Buy 1 Bottle 29\.95 \(was 49\.95\); Buy 2 Get 1 Free 59\.90 SOLD OUT\nThree colors of maca\./)
  assert.match(t, /COLLECTIONS \/ CATEGORIES:\n- Ayurvedic Supplements \(https:\/\/glorygain\.com\/collections\/ayurvedic\), 2 products: Natural daily support\./)
  assert.match(t, /## FAQ \(https:\/\/glorygain\.com\/pages\/faq\)\nHow many capsules a day\?\nTake 2 capsules daily with food\./)
  assert.match(t, /## What is maca\? \(https:\/\/glorygain\.com\/blogs\/news\/what-is-maca\)\nMaca is a Peruvian root\./)
  assert.match(t, /## Shipping\nFree US shipping\.\nProcessing 1-2 business days\./)
  assert.match(t, /About the store: Ayurvedic supplements\./)
  assert.ok(!t.includes('privacy'))
  const info = (await knowledgeInfo())!
  assert.deepEqual([info.products, info.collections, info.pages, info.articles, info.notes.length], [1, 1, 1, 1, 0])
})

test('store knowledge is built once and reused (no Shopify calls per question)', async () => {
  await storeKnowledge()
  const n = calls.length
  for (let i = 0; i < 5; i++) await storeKnowledge()
  assert.equal(calls.length, n)
})

test('store knowledge without the pages/blog scopes: still built, the gap is reported', async () => {
  state.noContentScopes = true
  try {
    const t = await storeKnowledge()
    assert.match(t, /Maca Root Capsules/); assert.ok(!t.includes('STORE PAGES'))
    const info = (await knowledgeInfo())!
    assert.equal(info.pages, null); assert.equal(info.articles, null)
    assert.ok(info.notes.some((n) => n.includes('read_online_store_pages')))
  } finally { state.noContentScopes = false }
})

test('order number with the store prefix (GG#1063) and spoken email still find the order', async () => {
  const r = await lookupOrder({ order_number: 'GG#1001', email: 'jane dot doe at the rate example dot com' }, 'ip9')
  assert.equal(r.verified, true)
  const q = JSON.parse(String(calls.find((c) => c.url.includes('/graphql.json'))!.init.body)).variables.q
  assert.equal(q, 'email:"jane.doe@example.com" OR name:"#1001" OR name:"1001" OR name:"GG#1001"')
})

test('spoken emails become real addresses; normal sentences and typed emails are left alone', async () => {
  const { normalizeSpokenEmails: n } = await import('@/lib/spoken-email')
  const v = (t: string) => n(t, { voice: true }).text
  assert.equal(v('My order number is GG#1063 and email address is Z Z d i r e c t i o n xxx at the rate gmail.com'), 'My order number is GG#1063 and email address is zzdirectionxxx@gmail.com')
  assert.equal(v('my email is jane dot doe at gmail dot com'), 'my email is jane.doe@gmail.com')
  assert.equal(v('it is john underscore smith 42 at yahoo dot co dot uk please'), 'it is john_smith42@yahoo.co.uk please')
  assert.equal(v('double t triple x at g mail dot com'), 'ttxxx@gmail.com')
  assert.equal(v('z z direction xxx@gmail.com'), 'zzdirectionxxx@gmail.com')
  assert.equal(v('my order is 1063 email is m a r y at the rate of hotmail dot com thank you'), 'my order is 1063 email is mary@hotmail.com thank you')
  assert.equal(v('email: sam at outlook.com, order 1063'), 'email: sam@outlook.com, order 1063')
  assert.equal(v('I will be at home at 5 pm.'), 'I will be at home at 5 pm.')
  assert.equal(v('look at this product'), 'look at this product')
  assert.equal(n('Where is order 1001? jane.doe@example.com').text, 'Where is order 1001? jane.doe@example.com')
  assert.equal(n('contact john jane.doe@example.com').text, 'contact john jane.doe@example.com')
})

test('order number only (ORDER_EMAIL_REQUIRED=false): status and tracking, but no items, amounts, email or status page', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  const r = await lookupOrder({ order_number: 'GG#1001' }, 'ip-n1')
  assert.equal(r.verified, true)
  if (!r.verified) return
  assert.equal(r.access, 'basic')
  assert.equal(r.order_number, '#1001')
  assert.equal(r.fulfillment_status, 'fulfilled')
  assert.equal(r.shipments[0].tracking[0].carrier, 'USPS')
  const s = JSON.stringify(r)
  assert.ok(!/"items"|"total"|59\.90|Maca|order_status_page|discount|jane/i.test(s), s)
})

test('order number only: a matching email unlocks the full details; a wrong one quietly stays basic', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  const full = await lookupOrder({ order_number: '1001', email: 'Jane.Doe@example.com' }, 'ip-n2')
  assert.equal(full.verified && full.access, 'full')
  assert.ok(full.verified && 'items' in full && full.items.length > 0)
  const wrong = await lookupOrder({ order_number: '1001', email: 'someone@else.com' }, 'ip-n2')
  assert.equal(wrong.verified && wrong.access, 'basic')
  // still works when the plan cannot read customer emails
  state.emailRedacted = true
  assert.equal((await lookupOrder({ order_number: '1001' }, 'ip-n3')).verified, true)
})

test('order number only: unknown numbers count as failures, and guessing locks the visitor out', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  for (let i = 0; i < 5; i++) assert.equal((await lookupOrder({ order_number: String(5000 + i) }, 'guesser')).verified, false)
  assert.equal(((await lookupOrder({ order_number: '1001' }, 'guesser')) as { reason: string }).reason, 'too_many_attempts')
  assert.equal(settings().orderEmailRequired, false)
  assert.match(settings().prompt, /only need the order number/)
})

test('nothing found with an older token: asks once more with a new one (scope approved after the token was issued)', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  state.staleFirstToken = true
  const realNow = Date.now
  try {
    await lookupOrder({ order_number: '7777' }, 'ip-s1')            // gets the (stale) token
    assert.equal(state.tokenRequests, 1)
    Date.now = () => realNow() + 11 * 60_000                         // 11 minutes later
    const r = await lookupOrder({ order_number: 'GG#1001' }, 'ip-s1')
    assert.equal(r.verified, true)
    assert.equal(state.tokenRequests, 2)
    await lookupOrder({ order_number: '8888' }, 'ip-s1')            // a fresh token is not renewed again for a miss
    assert.equal(state.tokenRequests, 2)
  } finally { Date.now = realNow }
})

test('the search misses the order: found by scanning recent order names, then fetched by id', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  state.searchMisses = true
  const r = await lookupOrder({ order_number: 'GG#1001?' }, 'ip-scan')
  assert.equal(r.verified, true)
  assert.equal(r.verified && r.order_number, '#1001')
  assert.equal(state.orderFetches, 1)
})

test('order number is picked out of messy input ("order no. GG #1001,")', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  assert.equal((await lookupOrder({ order_number: 'order no. GG #1001,' }, 'ip-messy')).verified, true)
})

test('Haiku 5 requests turn thinking off; other models get room to think', async () => {
  const { complete } = await import('@/lib/llm')
  lastLlmBodies.length = 0
  await complete({ model: 'claude-haiku-5-5', apiKey: 'sk-ant-test-key-123456', system: 's', messages: [{ role: 'user', content: 'hi' }], maxTokens: 300 })
  assert.deepEqual(lastLlmBodies[0].thinking, { type: 'disabled' }); assert.equal(lastLlmBodies[0].max_tokens, 300)
  await complete({ model: 'claude-sonnet-5-5', apiKey: 'sk-ant-test-key-123456', system: 's', messages: [{ role: 'user', content: 'hi' }], maxTokens: 300 })
  assert.equal(lastLlmBodies[1].thinking, undefined); assert.equal(lastLlmBodies[1].max_tokens, 4096)
})

test('an email field the app may not read empties the order: fetched again without it, basic details still shown', async () => {
  process.env.ORDER_EMAIL_REQUIRED = 'false'
  state.emailDenied = true
  const r = await lookupOrder({ order_number: 'GG#1063'.replace('1063', '1001'), email: 'jane.doe@example.com' }, 'ip-deny')
  assert.equal(r.verified, true)
  assert.equal(r.verified && r.access, 'basic')
})
