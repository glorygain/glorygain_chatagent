import { settings } from '@/lib/config'

export const dynamic = 'force-dynamic'

/** Test page: open it after deploying to try the assistant on the deployment itself. */
export default function Page() {
  const key = settings().widgetKey
  return (
    <main style={{ maxWidth: 680, margin: '70px auto', padding: '0 22px', lineHeight: 1.6, fontFamily: 'Montserrat, system-ui, sans-serif', color: '#1A1A1A' }}>
      <img src="/brand/glorygain-icon.webp" alt="GloryGain" width={54} height={40} />
      <h1 style={{ fontFamily: '"Playfair Display", Georgia, serif', fontWeight: 600, margin: '18px 0 6px' }}>GloryGain Assistant is running</h1>
      <p>The assistant should appear in the bottom corner of this page. Try: <em>&ldquo;Where is my order #1001? My email is you@example.com&rdquo;</em></p>
      <p style={{ color: '#6b6457', fontSize: 14 }}>Setup check (private): <code>curl -H &quot;Authorization: Bearer $ADMIN_TOKEN&quot; https://THIS-DOMAIN/api/health</code></p>
      {key ? <script src="/voice-widget.js" data-key={key} async /> : <p style={{ color: '#b00' }}>WIDGET_KEY is not set. Add it in Vercel → Settings → Environment Variables and redeploy.</p>}
    </main>
  )
}
