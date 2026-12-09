import type { ChatMessage } from './llm'

/**
 * History arrives from the visitor's browser, so treat it as untrusted: validate
 * shape, keep only the most recent turns, cap lengths, and make sure it starts
 * with a user turn and ends with an assistant turn (the new user turn is
 * appended next, which every provider requires to alternate).
 */
export function sanitizeHistory(raw: unknown): ChatMessage[] {
  let arr: unknown
  try {
    arr = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return []
  }
  if (!Array.isArray(arr)) return []
  const clean: ChatMessage[] = arr
    .filter(
      (m): m is ChatMessage =>
        !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    )
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1000) }))
  while (clean.length && clean[0].role !== 'user') clean.shift()
  while (clean.length && clean[clean.length - 1].role !== 'assistant') clean.pop()
  return clean
}
