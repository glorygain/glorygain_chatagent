import { failFrom, ProviderError, scrub } from './errors'

export interface ChatMessage { role: 'user' | 'assistant'; content: string }
export interface ToolDef { name: string; description: string; input_schema: Record<string, unknown> }
/** Runs a tool the model asked for and returns the text/JSON result given back to the model. */
export type ToolRunner = (name: string, input: Record<string, unknown>) => Promise<string>
export interface LlmRequest {
  model: string; apiKey: string; system: string; reference?: string; messages: ChatMessage[]; maxTokens: number; timeoutMs?: number
  tools?: ToolDef[]; runTool?: ToolRunner
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  // thinking / redacted_thinking and any other block the model returns: kept verbatim, because the API requires
  // them to be sent back unchanged (in order) together with the tool result, or the next request is rejected.
  | { type: string; [k: string]: unknown }
type ApiMessage = { role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }

const BASE = 'https://api.anthropic.com/v1'
const MAX_TOOL_ROUNDS = 3

function headers(secret: string): Record<string, string> {
  return secret.startsWith('sk-ant-oat')
    ? { authorization: `Bearer ${secret}`, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' }
    : { 'x-api-key': secret, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }
}
function body(req: LlmRequest, messages: ApiMessage[], toolsAllowed: boolean) {
  const system = req.reference
    ? [{ type: 'text', text: req.system }, { type: 'text', text: req.reference, cache_control: { type: 'ephemeral' } }]
    : req.system
  // Current models think before answering by default, and that thinking counts toward max_tokens: with a short reply limit it
  // can use up the whole budget and leave no text ("empty response"). Haiku 5 models can turn thinking off (quicker replies, which
  // suits chat and voice); for any other model the budget gets room for thinking, and the prompt keeps the reply itself short.
  const noThinking = /^claude-haiku-5/.test(req.model)
  const b: Record<string, unknown> = { model: req.model, max_tokens: noThinking ? req.maxTokens : Math.max(req.maxTokens, 4096), system, messages }
  if (noThinking) b.thinking = { type: 'disabled' }
  if (req.tools?.length && req.runTool) { b.tools = req.tools; if (!toolsAllowed) b.tool_choice = { type: 'none' } }
  return b
}

type ToolUse = { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
const isToolUse = (b: Block | undefined): b is ToolUse => !!b && b.type === 'tool_use'

async function runTools(req: LlmRequest, blocks: Block[]): Promise<ApiMessage> {
  const results = []
  for (const b of blocks) {
    if (!isToolUse(b)) continue
    let content: string
    try { content = await req.runTool!(b.name, b.input || {}) } catch (e) { content = JSON.stringify({ error: 'tool_failed' }); console.error('[tool]', b.name, (e as Error).message) }
    results.push({ type: 'tool_result', tool_use_id: b.id, content })
  }
  return { role: 'user', content: results }
}
const textOf = (blocks: Block[]) => blocks.filter((b) => b.type === 'text').map((b) => String((b as { text: string }).text ?? '')).join(' ').trim()

export async function complete(req: LlmRequest): Promise<string> {
  const messages: ApiMessage[] = req.messages.map((m) => ({ role: m.role, content: m.content }))
  const parts: string[] = []
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    let data: { content?: Block[]; stop_reason?: string } | null = null
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${BASE}/messages`, { method: 'POST', signal: AbortSignal.timeout(req.timeoutMs ?? 25_000), headers: headers(req.apiKey), body: JSON.stringify(body(req, messages, round < MAX_TOOL_ROUNDS)) })
        if (!res.ok) await failFrom('llm', 'anthropic', res, req.apiKey)
        data = (await res.json()) as { content?: Block[]; stop_reason?: string }
        break
      } catch (err) {
        const e = err instanceof ProviderError ? err : new ProviderError('llm', 'anthropic', 504, (err as Error)?.name === 'TimeoutError' ? 'Request timed out' : scrub(String((err as Error)?.message), req.apiKey))
        if (attempt === 0 && (e.status === 429 || e.status >= 500) && !e.message.includes('timed out')) { await new Promise((r) => setTimeout(r, 200)); continue }
        throw e
      }
    }
    const blocks = data?.content ?? []
    const t = textOf(blocks); if (t) parts.push(t)
    if (data?.stop_reason === 'tool_use' && req.runTool && blocks.some((b) => b.type === 'tool_use')) {
      messages.push({ role: 'assistant', content: blocks as unknown as Array<Record<string, unknown>> })
      messages.push(await runTools(req, blocks))
      continue
    }
    break
  }
  const text = parts.join(' ').trim()
  if (!text) throw new ProviderError('llm', 'anthropic', 502, 'The model returned an empty response.')
  return text
}

/** Streams the reply as it is written (tool calls run in between); falls back to one quiet retry (non-streaming) if nothing has been sent yet. */
export async function completeStream(req: LlmRequest, onText: (delta: string) => void): Promise<string> {
  let sent = false
  let all = ''
  const messages: ApiMessage[] = req.messages.map((m) => ({ role: m.role, content: m.content }))
  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const res = await fetch(`${BASE}/messages`, { method: 'POST', signal: AbortSignal.timeout(req.timeoutMs ?? 25_000), headers: headers(req.apiKey), body: JSON.stringify({ ...body(req, messages, round < MAX_TOOL_ROUNDS), stream: true }) })
      if (!res.ok) await failFrom('llm', 'anthropic', res, req.apiKey)
      if (!res.body) throw new ProviderError('llm', 'anthropic', 502, 'The model sent no stream.')
      const blocks: Block[] = []
      const json: Record<number, string> = {}
      let stop = ''
      let firstTextThisRound = true
      const handle = (line: string) => {
        if (!line.startsWith('data:')) return
        let ev: { type?: string; index?: number; content_block?: { type: string; id?: string; name?: string; text?: string }; delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string; thinking?: string; signature?: string }; error?: { message?: string } }
        try { ev = JSON.parse(line.slice(5).trim()) } catch { return }
        const i = ev.index ?? 0
        if (ev.type === 'content_block_start' && ev.content_block) {
          if (ev.content_block.type === 'tool_use') { blocks[i] = { type: 'tool_use', id: ev.content_block.id!, name: ev.content_block.name!, input: {} }; json[i] = '' }
          else if (ev.content_block.type === 'text') blocks[i] = { type: 'text', text: '' }
          else blocks[i] = { ...(ev.content_block as Record<string, unknown>), type: ev.content_block.type } // thinking, redacted_thinking, ...
        } else if (ev.type === 'content_block_delta' && ev.delta) {
          if (ev.delta.type === 'text_delta' && ev.delta.text) {
            let t = ev.delta.text
            if (firstTextThisRound && all && !/\s$/.test(all) && !/^\s/.test(t)) t = ' ' + t // keep words apart across tool rounds
            firstTextThisRound = false
            const b = blocks[i]; if (b && b.type === 'text') b.text += ev.delta.text
            all += t; sent = true; onText(t)
          } else if (ev.delta.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') json[i] = (json[i] ?? '') + ev.delta.partial_json
          else if (ev.delta.type === 'thinking_delta' || ev.delta.type === 'signature_delta') {
            const b = blocks[i] as Record<string, unknown> | undefined
            const field = ev.delta.type === 'thinking_delta' ? 'thinking' : 'signature'
            const v = (ev.delta as Record<string, unknown>)[field]
            if (b && typeof v === 'string') b[field] = String(b[field] ?? '') + v
          }
        } else if (ev.type === 'content_block_stop') {
          const b = blocks[i]
          if (isToolUse(b)) { try { b.input = json[i] ? JSON.parse(json[i]) : {} } catch { b.input = {} } }
        } else if (ev.type === 'message_delta' && ev.delta?.stop_reason) stop = ev.delta.stop_reason
        else if (ev.type === 'error') throw new ProviderError('llm', 'anthropic', 502, scrub(ev.error?.message ?? 'The stream failed.', req.apiKey))
      }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let pending = ''
      for (;;) {
        const { done, value } = await reader.read(); if (done) break
        pending += dec.decode(value, { stream: true })
        let nl: number
        while ((nl = pending.indexOf('\n')) !== -1) { handle(pending.slice(0, nl).trim()); pending = pending.slice(nl + 1) }
      }
      if (pending.trim()) handle(pending.trim())
      const clean = blocks.filter(Boolean)
      if (stop === 'tool_use' && req.runTool && clean.some((b) => b.type === 'tool_use')) {
        messages.push({ role: 'assistant', content: clean.filter((b) => b.type !== 'text' || b.text) as unknown as Array<Record<string, unknown>> })
        messages.push(await runTools(req, clean))
        continue
      }
      break
    }
    if (!all.trim()) throw new ProviderError('llm', 'anthropic', 502, 'The model returned an empty response.')
    return all.trim()
  } catch (err) {
    if (err instanceof ProviderError) {
      if (!sent && (err.status === 429 || err.status >= 500) && !err.message.includes('timed out')) { const t = await complete(req); onText(t); return t }
      throw err
    }
    throw new ProviderError('llm', 'anthropic', 504, (err as Error)?.name === 'TimeoutError' ? 'Request timed out' : scrub(String((err as Error)?.message), req.apiKey))
  }
}
