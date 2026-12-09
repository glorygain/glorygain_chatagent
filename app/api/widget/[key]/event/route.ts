import { corsHeaders, gate, preflight } from '@/lib/guard'

type Ctx = { params: Promise<{ key: string }> }
export async function OPTIONS(req: Request, { params }: Ctx) { return preflight(req, (await params).key) }
// Usage events (open / first_message / submission). There is no database here, so they are accepted and discarded.
export async function POST(req: Request, { params }: Ctx) {
  const g = gate(req, (await params).key)
  if (!g.ok) return g.res
  return Response.json({ ok: true }, { headers: { ...corsHeaders(g.origin), 'Cache-Control': 'no-store' } })
}
