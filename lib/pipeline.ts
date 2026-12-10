import { CONTACT_HANDOFF_PROMPT, CONTACT_RULES_PROMPT, LEAD_MODE, SUPPORT_CONTACT_RULES_PROMPT, containsContactHandoff, withContactHandoff } from './contact-handoff'
import type { ToolDef, ToolRunner } from './llm'
import { sanitizeHistory } from './history'
import { SentenceSplitter } from './speech-chunks'
import { complete, completeStream } from './llm'
import { serverSpeak, transcribe } from './voice'
import { serverSttReady, serverVoiceReady } from './config'
import { normalizeSpokenEmails } from './spoken-email'

/** Audio sent for transcription while the server has no speech-to-text (free browser-voice setup). */
export class SttUnavailableError extends Error { constructor() { super('server speech-to-text is off') } }
import { settings, VOICE_MODE_INSTRUCTION } from './config'

export class EmptyInputError extends Error {}
export class MissingKeyError extends Error { constructor(readonly provider: string) { super(`missing ${provider} key`) } }

export interface TurnInput { text?: string; audio?: Blob | null; history?: unknown; mode?: 'text' | 'voice'; speak?: boolean; tools?: { defs: ToolDef[]; run: ToolRunner } }
export interface TurnResult { transcript: string; reply: string; contactRequested: boolean; audio: Buffer; mime: string }

const key = (provider: 'anthropic' | 'elevenlabs') => {
  const v = (process.env[provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'ELEVENLABS_API_KEY'] ?? '').trim()
  if (!v) throw new MissingKeyError(provider)
  return v
}

function systemPrompt(mode?: string) {
  const s = settings()
  const base = s.prompt.trim().replaceAll('{{BUSINESS_NAME}}', s.businessName)
  const rules = LEAD_MODE() === 'support' ? SUPPORT_CONTACT_RULES_PROMPT : CONTACT_RULES_PROMPT
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: process.env.STORE_TIMEZONE || 'America/New_York' })
  const full = `${base}\n\n${rules}\n\nToday is ${today}.`
  return mode === 'voice' ? `${full}\n\n${VOICE_MODE_INSTRUCTION}` : full
}

async function understand(input: TurnInput) {
  const s = settings()
  let userText = (input.text ?? '').trim().slice(0, 1000)
  if (!userText && input.audio) {
    if (!serverSttReady()) throw new SttUnavailableError()
    userText = await transcribe({ model: s.sttModel, language: s.sttLanguage, audio: input.audio, apiKey: key('elevenlabs') })
  }
  if (!userText) throw new EmptyInputError()
  // Spoken or dictated emails ("jane dot doe at the rate gmail.com") become real addresses, both for the model
  // and for the transcript the widget shows.
  return normalizeSpokenEmails(userText, { voice: input.mode === 'voice' }).text
}

export async function runTurn(input: TurnInput, reference?: string): Promise<TurnResult> {
  const s = settings()
  const userText = await understand(input)
  const history = sanitizeHistory(input.history)
  const generated = await complete({ model: s.llmModel, apiKey: key('anthropic'), system: systemPrompt(input.mode), messages: [...history, { role: 'user', content: userText }], maxTokens: s.maxTokens, reference, tools: input.tools?.defs, runTool: input.tools?.run })
  const reply = withContactHandoff(generated, userText, history)
  let audio: Buffer = Buffer.alloc(0), mime = 'application/octet-stream'
  if (input.speak !== false && serverVoiceReady()) {
    try { const sp = await serverSpeak(reply); audio = sp.audio; mime = sp.mime } catch { /* the widget falls back to the browser voice */ }
  }
  return { transcript: userText, reply, contactRequested: containsContactHandoff(reply), audio, mime }
}

export type StreamEvent =
  | { t: 'transcript'; text: string }
  | { t: 'sentence'; i: number; text: string; mime: string | null; audio: string | null }
  | { t: 'done'; reply: string; contact: boolean; voice: 'server' | 'browser'; voiceNote: string }

/** Streams the reply sentence by sentence (text + mp3) so speech starts after the first sentence. */
export async function runTurnStream(input: TurnInput, reference: string | undefined, emit: (e: StreamEvent) => void) {
  const s = settings()
  const userText = await understand(input)
  emit({ t: 'transcript', text: userText })
  const history = sanitizeHistory(input.history)

  let voiceNote = ''
  const premium = input.speak !== false && serverVoiceReady()          // free setup: no server voice, nothing to wait for
  let serverVoice = premium
  let chain: Promise<void> = Promise.resolve()
  let index = 0
  const speakChunk = (text: string) => {
    const i = index++
    const job = serverVoice
      ? serverSpeak(text).catch((err) => {
          serverVoice = false
          voiceNote = err instanceof Error && 'status' in err ? `tts_${String((err as { status: unknown }).status)}` : 'tts_error'
          return null
        })
      : Promise.resolve(null)
    chain = chain.then(async () => {
      // once the server voice has failed in this reply, don't wait for its other sentences: the browser speaks them now
      const r = serverVoice ? await job : null
      emit({ t: 'sentence', i, text, mime: r ? r.mime : null, audio: r ? r.audio.toString('base64') : null })
    })
  }
  const splitter = new SentenceSplitter()
  const generated = await completeStream(
    { model: s.llmModel, apiKey: key('anthropic'), system: systemPrompt(input.mode), messages: [...history, { role: 'user', content: userText }], maxTokens: s.maxTokens, reference, tools: input.tools?.defs, runTool: input.tools?.run },
    (delta) => { for (const c of splitter.push(delta)) speakChunk(c) },
  )
  for (const c of splitter.flush()) speakChunk(c)
  const reply = withContactHandoff(generated, userText, history)
  if (reply !== generated.trim()) speakChunk(CONTACT_HANDOFF_PROMPT)
  await chain
  emit({ t: 'done', reply, contact: containsContactHandoff(reply), voice: serverVoice ? 'server' : 'browser', voiceNote })
}
