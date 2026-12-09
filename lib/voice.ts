import { failFrom, ProviderError, scrub } from './errors'

function wrap(stage: 'stt' | 'tts', apiKey: string, err: unknown): never {
  if (err instanceof ProviderError) throw err
  const name = (err as Error)?.name
  throw new ProviderError(stage, 'elevenlabs', 504, name === 'TimeoutError' || name === 'AbortError' ? 'Request timed out' : scrub(String((err as Error)?.message), apiKey))
}

export async function transcribe(o: { model: string; language: string; audio: Blob; apiKey: string }): Promise<string> {
  const form = new FormData()
  form.append('file', o.audio, `speech.${o.audio.type.includes('mp4') ? 'm4a' : 'webm'}`)
  try {
    form.append('model_id', o.model)
    if (o.language) form.append('language_code', o.language)
    const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', signal: AbortSignal.timeout(25_000), headers: { 'xi-api-key': o.apiKey }, body: form })
    if (!res.ok) await failFrom('stt', 'elevenlabs', res, o.apiKey)
    return (((await res.json()) as { text?: string }).text ?? '').trim()
  } catch (err) { wrap('stt', o.apiKey, err) }
}

// After 2 failures in a row the server voice is skipped for 2 minutes so visitors get the browser voice at once.
let fails = 0, pausedUntil = 0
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
    if (!(err instanceof ProviderError && [400, 404, 422].includes(err.status))) { if (++fails >= 2) { pausedUntil = Date.now() + 120_000; fails = 0 } }
    wrap('tts', o.apiKey, err)
  }
}
