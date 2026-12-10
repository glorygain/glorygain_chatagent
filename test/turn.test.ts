import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installFetchMock, baseEnv, calls, state } from './helpers'
import { POST as turn } from '@/app/api/widget/[key]/turn/route'
import { GET as config } from '@/app/api/widget/[key]/config/route'
import { POST as speak } from '@/app/api/widget/[key]/speak/route'
import { GET as health } from '@/app/api/health/route'
import { _resetLimits } from '@/lib/limit'
import { _resetShopifyToken } from '@/lib/shopify'
import { _resetKnowledge } from '@/lib/store-knowledge'
import { filterResult, tintFilter } from '@/lib/css-tint'
import { _resetVoice } from '@/lib/voice'

const KEY = 'pk_glorygain_test_1234'
const ctx = { params: Promise.resolve({ key: KEY }) }
beforeEach(() => { baseEnv(); installFetchMock(); _resetLimits(); _resetShopifyToken(); _resetKnowledge(); _resetVoice() })

function req(fields: Record<string, string>, stream = true, origin = 'https://glorygain.com') {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v)
  return new Request(`https://assistant.vercel.app/api/widget/${KEY}/turn${stream ? '?stream=1' : ''}`, { method: 'POST', body: fd, headers: { origin, 'x-real-ip': '9.9.9.9' } })
}
async function events(res: Response) { return (await res.text()).trim().split('\n').map((l) => JSON.parse(l)) }

test('chat: "where is my order" -> tool call -> verified, order-specific answer (streamed)', async () => {
  const res = await turn(req({ text: 'Where is my order #1001? My email is jane.doe@example.com', mode: 'text', speak: '0', history: '[]' }), ctx)
  assert.equal(res.status, 200)
  const ev = await events(res)
  const done = ev.find((e) => e.t === 'done')
  assert.match(done.reply, /^Let me check that for you\. Your order #1001 has shipped with USPS, tracking 9400111899223344556677\. It is in transit and expected by 2026-12-09\./)
  assert.equal(done.contact, false)
  // second Anthropic call carried the tool result; system prompt had live store data + order rules
  const ant = calls.filter((c) => c.url.includes('anthropic'))
  assert.equal(ant.length, 2)
  const second = JSON.parse(String(ant[1].init.body))
  assert.equal(second.messages[2].content[0].type, 'tool_result')
  assert.match(second.system[0].text, /BOTH the order number and the email/)
  assert.match(second.system[1].text, /PRODUCTS \(1, live from the store/)
  assert.equal(second.tools[0].name, 'lookup_order')
})

test('FREE voice (default): no voice API is called, every sentence goes to the browser voice at once', async () => {
  const t0 = Date.now()
  const ev = await events(await turn(req({ text: 'order 1001 email jane.doe@example.com', mode: 'voice', speak: '1', history: '[]' }), ctx))
  const sentences = ev.filter((e) => e.t === 'sentence')
  assert.ok(sentences.length >= 2)
  assert.ok(sentences.every((x) => x.audio === null && x.mime === null), 'no server audio')
  const done = ev.find((e) => e.t === 'done')
  assert.equal(done.voice, 'browser'); assert.equal(done.voiceNote, '')
  assert.equal(calls.filter((c) => c.url.includes('elevenlabs')).length, 0)
  assert.ok(Date.now() - t0 < 1000)
})

test('FREE voice: config tells the widget (voice on, browser voice, no server STT); /speak answers at once without ElevenLabs', async () => {
  const c = await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: 'https://glorygain.com' } }), ctx)
  const cfg = await c.json()
  assert.equal(cfg.voiceEnabled, true); assert.equal(cfg.serverVoice, false); assert.equal(cfg.serverStt, false)
  const sp = await speak(new Request(`https://assistant.vercel.app/api/widget/${KEY}/speak`, { method: 'POST', body: JSON.stringify({ phrase: 'greeting' }), headers: { origin: 'https://glorygain.com', 'content-type': 'application/json' } }), ctx)
  assert.equal(sp.status, 503)
  assert.equal(calls.filter((x) => x.url.includes('elevenlabs')).length, 0)
})

test('FREE voice: recorded audio (browser without speech recognition) gets a clear "please type" answer', async () => {
  const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(3000)], { type: 'audio/webm' }), 'a.webm'); fd.append('mode', 'voice')
  const res = await turn(new Request(`https://assistant.vercel.app/api/widget/${KEY}/turn`, { method: 'POST', body: fd, headers: { origin: 'https://glorygain.com' } }), ctx)
  assert.equal(res.status, 422)
  const body = await res.json()
  assert.equal(body.code, 'stt_unavailable'); assert.match(body.error, /type your question/)
})

test('PREMIUM voice (VOICE_PROVIDER=elevenlabs): audio per sentence', async () => {
  process.env.VOICE_PROVIDER = 'elevenlabs'
  try {
    const ev = await events(await turn(req({ text: 'order 1001 email jane.doe@example.com', mode: 'voice', speak: '1', history: '[]' }), ctx))
    const sentences = ev.filter((e) => e.t === 'sentence')
    assert.ok(sentences.every((x) => x.mime === 'audio/mpeg' && x.audio))
    assert.equal(ev.find((e) => e.t === 'done').voice, 'server')
  } finally { delete process.env.VOICE_PROVIDER }
})

test('PREMIUM voice hanging: gives up after TTS_TIMEOUT_MS once, then the rest of the reply goes straight to the browser voice', async () => {
  Object.assign(process.env, { VOICE_PROVIDER: 'elevenlabs', TTS_TIMEOUT_MS: '1500' })
  state.elevenHang = true
  const keepAlive = setInterval(() => {}, 100) // a real server keeps running; a bare test process would otherwise exit mid-wait
  try {
    const t0 = Date.now()
    const ev = await events(await turn(req({ text: 'order 1001 email jane.doe@example.com', mode: 'voice', speak: '1', history: '[]' }), ctx))
    const took = Date.now() - t0
    const sentences = ev.filter((e) => e.t === 'sentence')
    assert.ok(sentences.length >= 2)
    assert.ok(sentences.every((x) => x.audio === null), 'browser voice for every sentence')
    assert.equal(ev.find((e) => e.t === 'done').voice, 'browser')
    assert.ok(took < 2500, `whole reply waited only one timeout (${took} ms), not one per sentence`)
  } finally { clearInterval(keepAlive); state.elevenHang = false; delete process.env.VOICE_PROVIDER; delete process.env.TTS_TIMEOUT_MS }
})

const AZURE = { VOICE_PROVIDER: 'azure', AZURE_SPEECH_KEY: 'az_test_key', AZURE_SPEECH_REGION: 'eastus', AZURE_VOICE: 'en-US-AvaMultilingualNeural' }
function withEnv(extra: Record<string, string>) { Object.assign(process.env, extra); return () => { for (const k of Object.keys(extra)) delete process.env[k] } }

test('AZURE voice (VOICE_PROVIDER=azure): mp3 per sentence from Azure, no ElevenLabs, browser keeps listening', async () => {
  const restore = withEnv(AZURE)
  try {
    const ev = await events(await turn(req({ text: 'order 1001 email jane.doe@example.com <b>&</b>', mode: 'voice', speak: '1', history: '[]' }), ctx))
    const sentences = ev.filter((e) => e.t === 'sentence')
    assert.ok(sentences.length >= 2)
    assert.ok(sentences.every((x) => x.mime === 'audio/mpeg' && x.audio))
    assert.equal(ev.find((e) => e.t === 'done').voice, 'server')
    const az = calls.filter((c) => c.url === 'https://eastus.tts.speech.microsoft.com/cognitiveservices/v1')
    assert.equal(az.length, sentences.length)
    const ssml = String(az[0].init.body)
    assert.match(ssml, /^<speak version="1\.0" xmlns="http:\/\/www\.w3\.org\/2001\/10\/synthesis" xml:lang="en-US"><voice name="en-US-AvaMultilingualNeural">/)
    assert.ok(!ssml.includes('az_test_key'))
    assert.equal(calls.filter((c) => c.url.includes('elevenlabs')).length, 0)
    const c = await (await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: 'https://glorygain.com' } }), ctx)).json()
    assert.equal(c.serverVoice, true); assert.equal(c.serverStt, false)
  } finally { restore() }
})

test('AZURE voice: text is XML-escaped so a reply cannot inject SSML', async () => {
  const { synthesizeAzure } = await import('@/lib/voice')
  await synthesizeAzure({ region: 'eastus', voice: 'en-US-AvaMultilingualNeural', text: 'Tom & Jerry <break time="9s"/> "quoted"', apiKey: 'az_test_key' })
  const body = String(calls[calls.length - 1].init.body)
  assert.match(body, /Tom &amp; Jerry &lt;break time=&quot;9s&quot;\/&gt; &quot;quoted&quot;/)
  await assert.rejects(synthesizeAzure({ region: 'eastus', voice: 'x"/><evil', text: 'hi', apiKey: 'az_test_key' }), /valid Azure voice/)
  await assert.rejects(synthesizeAzure({ region: 'evil.com/x', voice: 'en-US-AvaMultilingualNeural', text: 'hi', apiKey: 'az_test_key' }), /valid Azure region/)
})

test('AZURE voice: /speak returns the greeting as mp3; recorded audio still gets "please type" (no server STT)', async () => {
  const restore = withEnv(AZURE)
  try {
    const sp = await speak(new Request(`https://assistant.vercel.app/api/widget/${KEY}/speak`, { method: 'POST', body: JSON.stringify({ phrase: 'greeting' }), headers: { origin: 'https://glorygain.com', 'content-type': 'application/json' } }), ctx)
    assert.equal(sp.status, 200); assert.equal(sp.headers.get('content-type'), 'audio/mpeg')
    const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(3000)], { type: 'audio/webm' }), 'a.webm'); fd.append('mode', 'voice')
    const res = await turn(new Request(`https://assistant.vercel.app/api/widget/${KEY}/turn`, { method: 'POST', body: fd, headers: { origin: 'https://glorygain.com' } }), ctx)
    assert.equal(res.status, 422)
  } finally { restore() }
})

test('AZURE voice with a wrong key: reply still arrives, every sentence falls back to the browser voice', async () => {
  const restore = withEnv({ ...AZURE, AZURE_SPEECH_KEY: 'wrong' })
  try {
    const ev = await events(await turn(req({ text: 'order 1001 email jane.doe@example.com', mode: 'voice', speak: '1', history: '[]' }), ctx))
    assert.ok(ev.filter((e) => e.t === 'sentence').every((x) => x.audio === null))
    const done = ev.find((e) => e.t === 'done')
    assert.equal(done.voice, 'browser'); assert.equal(done.voiceNote, 'tts_401'); assert.match(done.reply, /#1001/)
  } finally { restore() }
})

test('AZURE voice half-configured (no region): treated as the free browser voice', async () => {
  const restore = withEnv({ ...AZURE, AZURE_SPEECH_REGION: '' })
  try {
    const c = await (await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: 'https://glorygain.com' } }), ctx)).json()
    assert.equal(c.serverVoice, false)
  } finally { restore() }
})

test('wrong email -> no order data leaks', async () => {
  const ev = await events(await turn(req({ text: 'order #1001, email bad@guess.com', mode: 'text', speak: '0' }), ctx))
  const done = ev.find((e) => e.t === 'done')
  assert.match(done.reply, /couldn't find an order with that number and email/)
  assert.ok(!/USPS|9400|Maca/.test(JSON.stringify(ev)))
})

test('non-streaming path also runs the tool', async () => {
  const res = await turn(req({ text: 'Where is order 1001? jane.doe@example.com', mode: 'text', speak: '0' }, false), ctx)
  assert.equal(res.status, 200)
  assert.match(decodeURIComponent(res.headers.get('X-Reply')!), /USPS/)
})

test('asking for a human shows the support form (contact token issued)', async () => {
  const ev = await events(await turn(req({ text: 'I want to speak to a person please', mode: 'text', speak: '0' }), ctx))
  const done = ev.find((e) => e.t === 'done')
  assert.equal(done.contact, true)
  assert.match(done.reply, /our support team will follow up/)
  assert.match(done.contactToken, /^\d+\.[0-9a-f]{64}$/)
})

test('other websites are refused; keys never appear in responses', async () => {
  const res = await turn(req({ text: 'hi' }, true, 'https://evil.example'), ctx)
  assert.equal(res.status, 403)
  const c = await config(new Request(`https://assistant.vercel.app/api/widget/${KEY}/config`, { headers: { origin: 'https://glorygain.com' } }), ctx)
  const body = await c.text()
  const cfg = JSON.parse(body)
  assert.equal(cfg.poweredByName, 'GloryGain'); assert.equal(cfg.headingFont, 'Playfair Display'); assert.equal(cfg.font, 'Montserrat')
  assert.match(cfg.logoUrl, /^https:\/\/glorygain\.com\/cdn\/shop\/files\/Glorygain_natural_wellness_golden_logo\.png\?crop=region&crop_left=24&crop_top=144&crop_width=550&crop_height=416$/); assert.equal(cfg.logoFallbackUrl, 'https://assistant.vercel.app/brand/glorygain-icon.webp'); assert.equal(cfg.logoPlain, true); assert.equal(cfg.iconUrls.visualizer, cfg.logoUrl)
  assert.equal(cfg.voiceAnimation, 'volt'); assert.equal(cfg.voiceDiscColor, 'none'); assert.equal(cfg.accent, '#FED402'); assert.equal(cfg.closeButtonColor, '#FED402')
  assert.equal(cfg.voiceIconPath, '')
  assert.equal(cfg.launcherBg, '#000000'); assert.equal(cfg.logoTint, '#FED402'); assert.match(cfg.popupText, /^We're here to help\. \| What are your questions\?$/)
  assert.deepEqual(filterResult(cfg.logoFilter).map(Math.round).map((v, i) => Math.abs(v - [254, 212, 2][i]) <= 3), [true, true, true])
  for (const secret of ['sk-ant-test-key', 'el_test_key', 'az_test_key', 'shpss_secret', 'shpat_test_token', 'x'.repeat(40)]) assert.ok(!body.includes(secret))
})

test('/api/health: hidden without ADMIN_TOKEN, reports setup with it', async () => {
  assert.equal((await health(new Request('https://a/api/health'))).status, 404)
  process.env.ADMIN_TOKEN = 'a'.repeat(32)
  assert.equal((await health(new Request('https://a/api/health', { headers: { authorization: 'Bearer wrong' } }))).status, 404)
  installFetchMock()
  const r = await health(new Request('https://a/api/health', { headers: { authorization: 'Bearer ' + 'a'.repeat(32) } }))
  assert.equal(r.status, 200)
  delete process.env.ADMIN_TOKEN
})

test('voice: spoken email + prefixed order number -> clean transcript and a verified order answer', async () => {
  const ev = await events(await turn(req({ text: 'my order number is GG#1001 and email address is j a n e dot d o e at the rate example dot com', mode: 'voice', speak: '1', history: '[]' }), ctx))
  assert.equal(ev.find((e) => e.t === 'transcript').text, 'my order number is GG#1001 and email address is jane.doe@example.com')
  assert.match(ev.find((e) => e.t === 'done').reply, /Your order #1001 has shipped with USPS/)
})

test('logo tint filter reproduces the chosen colour, and refuses bad input', () => {
  for (const [hex, rgb] of [['#FED402', [254, 212, 2]], ['#3366CC', [51, 102, 204]], ['#000000', [0, 0, 0]]] as const) {
    const got = filterResult(tintFilter(hex))
    got.forEach((v, i) => assert.ok(Math.abs(v - rgb[i]) <= 4, `${hex}: ${got}`))
  }
  assert.equal(tintFilter('red; background:url(x)'), '')
  assert.match(tintFilter('#FED402'), /^[a-z0-9()%. -]+$/)
})
