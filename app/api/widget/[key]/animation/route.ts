// The standalone widget always uses the standard voice animation, so there is no custom animation page.
export function GET() { return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } }) }
