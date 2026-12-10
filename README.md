# GloryGain Assistant: branded chat + voice support with live order lookup

This is your reference widget (launcher → **Chat / Voice** start screen → chat or hands-free voice, contact form, spoken replies), unchanged in layout and behaviour but in **GloryGain branding** (brand colour **#FED402**):
- your gold mark
- **Playfair Display** headings and **Montserrat** text (your theme's fonts)
- black and gold colours
- "Powered by GloryGain"

On top of the reference, it connects to your **Shopify store** for:
- **Real order answers.** Customers give just their order number and the assistant tells them the status, shipping, tracking and delivery date. If they also give the checkout email, it adds items, totals and refunds. (`ORDER_EMAIL_REQUIRED=true` makes the email compulsory.)
- **Store knowledge base.** Products (descriptions, options, prices, stock), collections, store pages, blog articles and your shipping, refund and contact policies are read from Shopify once, saved, and reused for every question. It refreshes in the background every 6 hours (`KNOWLEDGE_REFRESH_MINUTES`), or right away with `POST /api/knowledge`.
- **Spoken emails.** "jane dot doe at gmail dot com" or "z z direction at the rate gmail.com" is turned into `jane.doe@gmail.com` before order lookup.
- **Support hand-off.** For things only staff can do (cancel, change an address, refund, damaged item) or "I want a person", the built-in form sends the request and the conversation to support@glorygain.com.

**Voice is free by default** (`VOICE_PROVIDER=browser`):
- **Listening:** the customer's own browser does it (Chrome, Edge and Safari on desktop, Android and iPhone).
- **Speaking:** the browser's built-in voice speaks the replies.
- **Cost:** no voice API is called and no voice key is needed. In browsers without speech recognition (mainly Firefox), the Voice button is disabled with a note and Chat works normally.

Everything lives in **one Next.js app on Vercel**: the widget script, its configuration, all APIs, the Shopify connection, and a private setup check.

```
glorygain-assistant/
├── public/voice-widget.js        the widget (reference build + small additions: fonts, "Powered by", mobile header, free-voice fallback; see docs/voice-widget-changes.diff)
├── public/brand/glorygain-icon.webp
├── app/api/widget/[key]/turn     chat + voice turn: STT → Claude (with lookup_order tool) → TTS, streamed
├── app/api/widget/[key]/config   look & text (from env vars) · /speak · /lead (support form) · /event
├── app/api/health                private setup check (ADMIN_TOKEN)
├── lib/orders.ts                 verified order lookup (security rules below)
├── lib/shopify.ts                Shopify Admin API client (client-credentials token, auto-renewed)
├── lib/store-knowledge.ts        live products + policies
├── lib/default-prompt.ts         the assistant's support instructions; edit freely
├── test/                         npm test: 24 tests incl. end-to-end turns with Shopify/Claude mocked
└── .env.example                  every setting, documented
```

## How order lookup stays private

| Rule | Why |
|---|---|
| Default (`ORDER_EMAIL_REQUIRED=false`): the **order number alone** returns only status, dates and tracking; items and amounts need the checkout email too | Easy for customers, while a guessed number reveals no name, address, items or amounts |
| Strict mode (`ORDER_EMAIL_REQUIRED=true`): needs **order number AND the checkout email**, same reply for "no such order" and "wrong email" | Nobody can look up anything from a number alone |
| 5 wrong attempts/hour → visitor locked out (even with the right pair); 12 lookups per 15 min; store-wide cap on failures | Stops brute force |
| **Fails closed** (strict mode): if the app can't read the order's email, it shares nothing | No accidental leaks if permissions change |
| Returns only status, items, totals, shipping and tracking: **no address, phone, payment or account data** | Data minimisation |
| The server calls Shopify. The browser never sees a Shopify token or any API key | Keys stay private |
| Logs record only "verified yes/no", never emails or order details | Clean logs |

---

## Setup (about 30 minutes)

### 1. Create the Shopify app (gives the server read access to orders)
1. Shopify admin → **Settings → Apps → Develop apps** → **Build apps in Dev Dashboard** (or go to dev.shopify.com). Make sure you're in the organisation that owns **glorygain.myshopify.com**.
2. **Create app** → name it `GloryGain Assistant`.
3. **Versions → Create version** → Access scopes:
   `read_orders, read_products, read_legal_policies` (required), plus `read_online_store_pages, read_content` (store pages and blog in the knowledge base) and `read_all_orders` (orders older than 60 days; request it under **Settings → Access requests** first).
   (`read_all_orders` lets customers ask about orders older than 60 days. Your own organisation's app doesn't need Shopify approval for it.)
   App URL: your Vercel URL from step 2, or `https://example.com` for now. **Release** the version.
4. **Settings → Access requests → Protected customer data access** → select **Customer data** and the **Email** field → save. This is how the server verifies the customer's email.
   > ⚠️ Shopify only allows this field for merchant-created apps on plans with level-2 customer data (**Grow** or higher). Your store is currently on **Pause and Build**. Without it, order lookup safely refuses every request and offers the support form; everything else works. `/api/health` shows `orderEmailReadable`.
5. **Home → Install app** on glorygain.myshopify.com.
6. **Settings → Credentials**: copy the **Client ID** and **Client secret** (needed in step 2).

### 2. Deploy to Vercel
1. Put this folder in a **private** GitHub repo → Vercel → **Add New → Project** → import it (Next.js is detected).
2. **Settings → Environment Variables**: add everything from `.env.example`. At minimum:
   `ANTHROPIC_API_KEY`, `WIDGET_KEY`, `WIDGET_SIGNING_SECRET`, `ALLOWED_DOMAINS`,
   `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `RESEND_API_KEY` + `LEAD_EMAIL_FROM` (support emails), `ADMIN_TOKEN`.
   Mark keys, secrets and tokens as **Sensitive**.
3. Optional but recommended: **Storage → Upstash Redis** (free tier). This makes rate limits and lockouts shared across all server instances.
4. **Deploy**. Open the deployment URL: the assistant appears on the test page.
5. Check the setup:
   ```bash
   curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" https://YOUR-PROJECT.vercel.app/api/health
   ```
   You want `shopify.connected: true`, `missingScopes: []`, `orderEmailReadable: true` and `knowledge.products > 0`.
6. Knowledge base: see what the assistant knows, or rebuild it after changing products:
   ```bash
   curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" "https://YOUR-PROJECT.vercel.app/api/knowledge?text=1"
   curl -X POST -H "Authorization: Bearer YOUR_ADMIN_TOKEN" https://YOUR-PROJECT.vercel.app/api/knowledge
   ```

### 3. Add it to the store
Shopify admin → **Online Store → Themes → ⋯ → Edit code → `layout/theme.liquid`** → paste just above `</body>`:
```html
<script src="https://YOUR-PROJECT.vercel.app/voice-widget.js" data-key="pk_glorygain_change_me_2f8k" async></script>
```
Use your Vercel URL and the same value as `WIDGET_KEY`. The key is public by design; it only works on `ALLOWED_DOMAINS`.
Shopify Inbox already shows a chat bubble in the same corner: turn off its app embed, or set `WIDGET_POSITION=left`.

### 4. Test with a real order
Place a test order, then ask in Chat: *"Where is my order #1234? My email is …"*. In Voice, say the order number and spell the email ("jane dot doe at gmail dot com" works).

## Change anything
- **Look and text**: the `WIDGET_*` variables (colours, fonts, title, greeting, start screen, pop-up, "Powered by", position, logo) → Redeploy. Defaults are already GloryGain.
- **What the assistant says and does**: edit `lib/default-prompt.ts`, or set `AGENT_PROMPT`. For promotions or FAQs, use `AGENT_KNOWLEDGE`.
- **Products and policies**: change them in Shopify; the assistant picks them up within 15 minutes.
- **Support requests**: go to `LEAD_EMAIL_TO` (Resend) and/or `LEAD_WEBHOOK_URL` (e.g. Zapier → Gorgias/Zendesk). `LEAD_MODE=sales` restores the reference's lead-capture behaviour.

## Voice: free, with an instant fallback

| Setting | What happens |
|---|---|
| `VOICE_PROVIDER=browser` (default, **free**) | The browser listens and speaks. The server never calls a voice API, so speech starts as soon as the text arrives (measured: about 10 ms). |
| `VOICE_PROVIDER=azure` (optional, **free tier**) | Natural Microsoft neural voice for every visitor (about 0.5 million characters a month free, roughly 2,000 spoken replies). The browser still listens, for free. Needs `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION`; `AZURE_VOICE` picks the voice. |
| `VOICE_PROVIDER=elevenlabs` (optional, paid) | Natural ElevenLabs voice. Needs `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID`. |

If the premium voice misbehaves, the browser voice takes over. These timings were measured in a browser:

| Problem | Fallback |
|---|---|
| Voice service returns an error or audio that can't play | Browser voice within about 30 ms |
| Voice service hangs on the greeting | Browser voice after 2.5 s. The rest of the visit then skips the server voice, so replies start in about 10 ms. |
| Voice service hangs mid-reply | The server gives up after `TTS_TIMEOUT_MS` (3 s) once. The rest of that reply, and the next 2 minutes, go straight to the browser voice. |
| Audio gets stuck on the device (never starts) | Browser voice after 2.5 s, then the browser voice for the rest of the visit |
| Browser has no speech voices at all | Text still appears; the voice-mode animation runs without sound |

`WIDGET_BROWSER_VOICE` picks the browser voice: `auto` (the best natural-sounding voice on the device), `female|en-US`, `male|en-US`, or a voice name. How it sounds depends on the device; Safari, Edge and Chrome include good natural voices.

### Natural voice for free with Azure
1. portal.azure.com → **Create a resource** → search **Speech** → **Create**. Pricing tier: **Free F0**. Pick a region near your customers (e.g. *East US*).
2. Open the resource → **Keys and Endpoint**: copy **KEY 1** and **Location/Region** (e.g. `eastus`).
3. Vercel → Environment Variables (Production + Preview, Sensitive for the key): `VOICE_PROVIDER=azure`, `AZURE_SPEECH_KEY=…`, `AZURE_SPEECH_REGION=eastus`, optionally `AZURE_VOICE=en-US-JennyNeural` → **Redeploy**.
4. `/api/health` should show `"voice":{"provider":"azure","premiumReady":true,…}`.

If the free quota runs out, the key is wrong or Azure is slow, the reply is still shown and the browser voice speaks it (same fallback as above). Listen to the voices in Azure's *Speech Studio → Voice Gallery*.

## Voice animation: the GloryGain Volt ring

On the Voice screen, a ring of 72 bars in your brand yellow (#FED402) surrounds your logo (exactly your file, no disc behind it), on a white stage. It follows the voice:

- **Listening:** the bars react to the customer's microphone.
- **Speaking:** the bars follow the reply. The free browser voice can't be measured directly, so the widget feeds the ring a speech-shaped level that pulses with every spoken word.
- **Thinking:** a soft light travels around the ring.
- **Idle:** a slow breath.
- **Smoothness:** the level rises fast and falls slowly between words, each bar eases into place, and the pattern moves faster as the voice gets louder. It respects "reduce motion", and pauses when it isn't visible.

| Setting | Default |
|---|---|
| `WIDGET_VOICE_ANIMATION` | `volt` (`classic` = the original animation) |
| `WIDGET_VOICE_STAGE_COLOR` | `#000000` black voice screen (its text turns white) |
| `WIDGET_START_BG_COLOR` | `#FFFFFF` start screen (Chat / Voice choice) |
| `WIDGET_VOICE_RING_COLOR` | `#FED402` brand yellow |
| `WIDGET_VOICE_RING_STYLE` | `solid`: bars in exactly the ring colour, no glow at rest (`soft` = translucent bars with a glow) |
| `WIDGET_VOICE_DISC_COLOR` | `none`: no disc, the logo sits in the ring on its own (or a colour such as `#1A1A1A`) |
| `WIDGET_CLOSE_BUTTON_COLOR` | `#FED402`: solid background of the launcher while the chat is open (black X) |
| `WIDGET_TOPBAR_COLOR` | `#000000` header |
| `WIDGET_SUBTITLE_COLOR` | `#FFFFFF` header subtitle |
| `WIDGET_SUBTITLE_FONT_SIZE` / `WIDGET_SUBTITLE_GAP` | `14` / `4` (px) |
| `WIDGET_ASSISTANT_BUBBLE_COLOR` / `WIDGET_USER_BUBBLE_COLOR` | `#DADADA` / `#EFEFEF` |
| `WIDGET_MESSAGE_FONT_SIZE` | `14` (px) |
| `WIDGET_SEND_BUTTON_COLOR` / `WIDGET_SEND_ICON_COLOR` | `#1A1A1A` / `#FED402` |
| `WIDGET_MIC_COLOR` | `#000000` chat box microphone |
| `WIDGET_BUBBLE_SHADOW` | `off` (flat bubbles) |
| `WIDGET_LAUNCHER_BG_COLOR` | `#000000`: black tile behind the logo on the launcher button (`none` = the logo on its own) |
| `WIDGET_LOGO_TINT` | `#FED402`: the logo in brand yellow in the launcher, header, chat and voice screen (`none` = as uploaded) |
| `WIDGET_POPUP_TEXT` | `We're here to help. \| What are your questions?` (shown 3 s after the page loads; `\|` = new line) |
| `WIDGET_LOGO_URL` | the high-quality GloryGain icon from your store (fallback: `public/brand/glorygain-icon.webp`) |


Your logo is the original GloryGain icon at full quality (550×416, transparent), loaded from your store's own logo file through Shopify's image server, which crops out just the icon (`HQ_LOGO_URL` in `lib/brand-icon.ts`). It appears in the header, on the launcher button, as the assistant's chat avatar and in the middle of the voice ring, with no tile, circle or background behind it. If that image can't load, the widget automatically uses the small copy in `public/brand/glorygain-icon.webp`. If you ever replace the logo file in Shopify, update the crop numbers in `lib/brand-icon.ts`, or set `WIDGET_LOGO_URL` to a file of the icon on its own.

## Keys: where they live
All keys live only in Vercel environment variables: Anthropic, Azure Speech or ElevenLabs (if used), the Shopify client secret, Resend, the signing secret, and the admin token. The Shopify access token is created on the server and kept in memory. The browser gets the public `data-key` and the look settings, nothing else (a test checks this).

Also set spend limits in the Anthropic and ElevenLabs consoles, and rotate keys every ~90 days. Rotating the Shopify client secret in the Dev Dashboard immediately invalidates old tokens.

## Development
```bash
npm install
cp .env.example .env.local   # fill in
npm run dev                  # http://localhost:3000
npm test                     # 24 tests
npm run build
```
