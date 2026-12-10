import { failFrom, ProviderError, scrub } from './errors'
import { AZURE_REGION_RE, AZURE_VOICE_RE, settings } from './config'

type Provider = 'elevenlabs' | 'azure'

function wrap(stage: 'stt' | 'tts', provider: Provider, apiKey: string, err: unknown): never {
  if (err instanceof ProviderError) throw err
  const name = (err as Error)?.name
  throw new ProviderError(stage, provider, 504, name === 'TimeoutError' || name === 'AbortError' ? 'Request timed out' : scrub(String((err as Error)?.message), apiKey))
}

/** Server speech-to-text (ElevenLabs only). Azure is used for speaking only: the browser keeps listening for free. */
export async function transcribe(o: { model: string; language: string; audio: Blob; apiKey: string }): Promise<string> {
  const form = new FormData()
  form.append('file', o.audio, `speech.${o.audio.type.includes('mp4') ? 'm4a' : 'webm'}`)
  try {
    form.append('model_id', o.model)
    if (o.language) form.append('language_code', o.language)
    const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', signal: AbortSignal.timeout(25_000), headers: { 'xi-api-key': o.apiKey }, body: form })
    if (!res.ok) await failFrom('stt', 'elevenlabs', res, o.apiKey)
    return (((await res.json()) as { text?: string }).text ?? '').trim()
  } catch (err) { wrap('stt', 'elevenlabs', o.apiKey, err) }
}

// After 2 failures in a row the server voice is skipped for 2 minutes so visitors get the browser voice at once.
let fails = 0, pausedUntil = 0
function noteFailure(err: unknown) {
  if (!(err instanceof ProviderError && [400, 404, 422].includes(err.status))) { if (++fails >= 2) { pausedUntil = Date.now() + 120_000; fails = 0 } }
}

export async function synthesize(o: { model: string; voice: string; text: string; apiKey: string; timeoutMs?: number }): Promise<{ audio: Buffer; mime: string }> {
  if (Date.now() < pausedUntil) throw new ProviderError('tts', 'elevenlabs', 503, 'The voice is paused for a minute after repeated failures.')
  if (!/^[A-Za-z0-9]{10,40}$/.test(o.voice)) throw new ProviderError('tts', 'elevenlabs', 400, 'Not a valid ElevenLabs voice id.')
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(o.voice)}?output_format=mp3_44100_128`, {
      method: 'POST', signal: AbortSignal.timeout(o.timeoutMs ?? 3_000), // slow voice = browser voice instead, not a long silence
      headers: { 'xi-api-key': o.apiKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text: o.text.slice(0, 4000), model_id: o.model }),
    })
    if (!res.ok) await failFrom('tts', 'elevenlabs', res, o.apiKey)
    const audio = Buffer.from(await res.arrayBuffer())
    fails = 0
    return { audio, mime: 'audio/mpeg' }
  } catch (err) {
    noteFailure(err)
    wrap('tts', 'elevenlabs', o.apiKey, err)
  }
}

const xml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** Microsoft Azure Speech text-to-speech (REST). The free F0 tier covers about 0.5 million characters a month. */
export async function synthesizeAzure(o: { region: string; voice: string; text: string; apiKey: string; timeoutMs?: number }): Promise<{ audio: Buffer; mime: string }> {
  if (Date.now() < pausedUntil) throw new ProviderError('tts', 'azure', 503, 'The voice is paused for a minute after repeated failures.')
  if (!AZURE_REGION_RE.test(o.region)) throw new ProviderError('tts', 'azure', 400, 'Not a valid Azure region.')
  if (!AZURE_VOICE_RE.test(o.voice)) throw new ProviderError('tts', 'azure', 400, 'Not a valid Azure voice name.')
  const lang = o.voice.split('-').slice(0, 2).join('-')
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}"><voice name="${o.voice}">${xml(o.text.slice(0, 4000))}</voice></speak>`
  try {
    const res = await fetch(`https://${o.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST', signal: AbortSignal.timeout(o.timeoutMs ?? 3_000),
      headers: { 'Ocp-Apim-Subscription-Key': o.apiKey, 'content-type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'user-agent': 'glorygain-assistant' },
      body: ssml,
    })
    if (!res.ok) await failFrom('tts', 'azure', res, o.apiKey)
    const audio = Buffer.from(await res.arrayBuffer())
    if (audio.length < 100) throw new ProviderError('tts', 'azure', 502, 'Empty audio.')
    fails = 0
    return { audio, mime: 'audio/mpeg' }
  } catch (err) {
    noteFailure(err)
    wrap('tts', 'azure', o.apiKey, err)
  }
}

/** Speaks text with the configured server voice (ElevenLabs or Azure). Only call when serverVoiceReady() is true. */
export function serverSpeak(text: string): Promise<{ audio: Buffer; mime: string }> {
  const s = settings()
  if (s.voiceProvider === 'azure') return synthesizeAzure({ region: s.azureRegion, voice: s.azureVoice, text, apiKey: (process.env.AZURE_SPEECH_KEY ?? '').trim(), timeoutMs: s.ttsTimeoutMs })
  return synthesize({ model: s.ttsModel, voice: s.ttsVoice, text, apiKey: (process.env.ELEVENLABS_API_KEY ?? '').trim(), timeoutMs: s.ttsTimeoutMs })
}

export function _resetVoice() { fails = 0; pausedUntil = 0 }
