import type { ToolDef, ToolRunner } from './llm'
import { lookupOrder } from './orders'
import { settings } from './config'
import { shopifyConfigured } from './shopify'

export const LOOKUP_ORDER: ToolDef = {
  name: 'lookup_order',
  description:
    "Look up one of the customer's orders in the store. Requires BOTH the order number and the email address used at checkout, exactly as the customer gave them " +
    '(spoken emails like "jane dot doe at gmail dot com" may be written normally). Returns verified order details (status, items, totals, shipments with tracking, refunds), ' +
    'or verified:false with a reason. Never call it with guessed or partial details.',
  input_schema: {
    type: 'object',
    properties: {
      order_number: { type: 'string', description: 'The order number as the customer gave it, e.g. "1042", "#1042" or "GG#1042".' },
      email: { type: 'string', description: 'The email address used at checkout.' },
    },
    required: ['order_number', 'email'],
  },
}

/** The tools for one visitor's turn. `visitor` identifies them for brute-force limits (their IP). */
export function toolsFor(visitor: string): { defs: ToolDef[]; run: ToolRunner } | undefined {
  if (!settings().orderLookup || !shopifyConfigured()) return undefined
  return {
    defs: [LOOKUP_ORDER],
    run: async (name, input) => {
      if (name !== 'lookup_order') return JSON.stringify({ error: 'unknown_tool' })
      const r = await lookupOrder(input, visitor)
      console.log('[orders] lookup', JSON.stringify({ verified: r.verified, reason: 'reason' in r ? r.reason : undefined })) // never logs the email or order details
      return JSON.stringify(r)
    },
  }
}
