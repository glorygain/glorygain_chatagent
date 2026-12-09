export class ProviderError extends Error {
  readonly provider: string
  readonly status: number
  readonly stage: 'stt' | 'llm' | 'tts'
  constructor(stage: 'stt' | 'llm' | 'tts', provider: string, status: number, detail: string) {
    super(`${provider} ${stage} ${status}: ${detail}`)
    this.name = 'ProviderError'
    this.provider = provider
    this.status = status
    this.stage = stage
  }
}
export function scrub(text: string, apiKey?: string): string {
  let out = text
  if (apiKey) out = out.split(apiKey).join('[redacted]')
  return out.replace(/(sk-[A-Za-z0-9_-]{8,})/g, '[redacted]').slice(0, 400)
}
export async function failFrom(stage: 'stt' | 'llm' | 'tts', provider: string, res: Response, apiKey: string): Promise<never> {
  let body = ''
  try { body = await res.text() } catch { body = '' }
  throw new ProviderError(stage, provider, res.status, scrub(body, apiKey))
}
