import type { ToolDef, ToolRunner } from './llm'
import { lookupOrder } from './orders'
import { settings } from './config'
import { shopifyConfigured } from './shopify'

const EMAIL_LOOKUP: ToolDef = {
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
const NUMBER_LOOKUP: ToolDef = {
  name: 'lookup_order',
  description:
    "Look up one of the customer's orders in the store by its order number. With the number alone it returns access:\"basic\" (status, dates, shipments with tracking). " +
    'If the customer has also given the email used at checkout, pass it too: a matching email returns access:"full" (adds items, totals, refunds and the order status page). ' +
    'Returns verified:false with a reason if no order has that number. Never call it with a guessed number.',
  input_schema: {
    type: 'object',
    properties: {
      order_number: { type: 'string', description: 'The order number as the customer gave it, e.g. "1042", "#1042" or "GG#1042".' },
      email: { type: 'string', description: 'Optional: the email address used at checkout, only if the customer gave it.' },
    },
    required: ['order_number'],
  },
}
export const LOOKUP_ORDER = NUMBER_LOOKUP
export const lookupOrderTool = (emailRequired: boolean) => (emailRequired ? EMAIL_LOOKUP : NUMBER_LOOKUP)

/** The tools for one visitor's turn. `visitor` identifies them for brute-force limits (their IP). */
export function toolsFor(visitor: string): { defs: ToolDef[]; run: ToolRunner } | undefined {
  if (!settings().orderLookup || !shopifyConfigured()) return undefined
  return {
    defs: [lookupOrderTool(settings().orderEmailRequired)],
    run: async (name, input) => {
      if (name !== 'lookup_order') return JSON.stringify({ error: 'unknown_tool' })
      const r = await lookupOrder(input, visitor, { emailRequired: settings().orderEmailRequired })
      console.log('[orders] lookup', JSON.stringify({ verified: r.verified, access: 'access' in r ? r.access : undefined, reason: 'reason' in r ? r.reason : undefined })) // never logs the email or order details
      return JSON.stringify(r)
    },
  }
}
