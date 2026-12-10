import { BRAND, HQ_LOGO_URL } from './brand-icon'
import { tintFilter } from './css-tint'
import { AUTO_AGENT_PROMPT, ORDER_RULES_EMAIL, ORDER_RULES_NUMBER } from './default-prompt'

const env = (k: string, d = '') => (process.env[k] ?? '').trim() || d
const bool = (k: string, d = true) => { const v = env(k).toLowerCase(); return v === '' ? d : !['false', '0', 'no', 'off'].includes(v) }
const num = (k: string, d: number) => { const n = Number(env(k)); return Number.isFinite(n) && n > 0 ? n : d }

export const WIDGET_PHRASES = {
  confirmation: 'Thank you! Your request has been sent to our support team. We will be in touch soon.',
  declined: 'No problem. Feel free to keep talking.',
} as const
export type SpeakPhrase = 'greeting' | keyof typeof WIDGET_PHRASES

export const VOICE_MODE_INSTRUCTION =
  'The visitor is talking with you out loud in voice mode, and your reply will be spoken. Reply in short, natural spoken sentences. Do not use markdown, lists, links or emojis. ' +
  'Their words come from speech recognition. Spoken email addresses are converted to normal addresses where possible; if an email still looks incomplete or wrong, ' +
  'read it back spelled out ("j, a, n, e, at gmail dot com") and ask them to confirm, or suggest they type it in the chat box. Order numbers may be heard as "G G 1063" or "hash 1063": use the digits.'

export function greetingToSpeech(html: string) {
  return html.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div)>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim()
}
const agentName = (title: string) => { const t = title.trim(); return !t ? 'Assistant' : t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t }

export const AZURE_REGION_RE = /^[a-z][a-z0-9]{2,30}$/
// e.g. en-US-AvaMultilingualNeural, en-GB-SoniaNeural, en-US-Ava:DragonHDLatestNeural
export const AZURE_VOICE_RE = /^[a-z]{2,3}-[A-Za-z0-9]{2,8}(-[A-Za-z0-9]{2,8})?-[A-Za-z0-9:]{2,60}Neural$/
export const PUBLIC_KEY_RE = /^pk_[A-Za-z0-9_-]{10,40}$/

function voiceProvider(): 'browser' | 'elevenlabs' | 'azure' {
  const v = env('VOICE_PROVIDER', 'browser').toLowerCase()
  return v === 'elevenlabs' || v === 'azure' ? v : 'browser'
}

export function settings() {
  const businessName = env('BUSINESS_NAME', 'GloryGain')
  const orderEmailRequired = bool('ORDER_EMAIL_REQUIRED', false)
  const prompt = (env('AGENT_PROMPT') || AUTO_AGENT_PROMPT).replaceAll('{{SUPPORT_EMAIL}}', env('SUPPORT_EMAIL', 'support@glorygain.com'))
    .replaceAll('{{ORDER_IDENTITY_RULES}}', orderEmailRequired ? ORDER_RULES_EMAIL : ORDER_RULES_NUMBER)
  return {
    widgetKey: env('WIDGET_KEY'),
    businessName,
    prompt,
    knowledge: env('AGENT_KNOWLEDGE'),
    knowledgeUrl: env('AGENT_KNOWLEDGE_URL'),
    llmModel: env('LLM_MODEL', 'claude-haiku-5-5'),
    maxTokens: num('LLM_MAX_TOKENS', 300),
    ttsModel: env('TTS_MODEL', 'eleven_flash_v2_5'),
    sttModel: env('STT_MODEL', 'scribe_v2'),
    sttLanguage: env('STT_LANGUAGE'),
    ttsVoice: env('ELEVENLABS_VOICE_ID'),
    // browser (default, free): the visitor's own browser listens and speaks; no voice API is called.
    // azure: natural Microsoft neural voice speaks (free F0 tier available); the browser still listens, for free.
    // elevenlabs: premium server voice and server speech-to-text.
    // With azure or elevenlabs, the browser voice still takes over whenever the server voice is slow or fails.
    voiceProvider: voiceProvider(),
    azureRegion: env('AZURE_SPEECH_REGION').toLowerCase().replace(/\s+/g, ''),
    azureVoice: env('AZURE_VOICE', 'en-US-AvaMultilingualNeural'),
    ttsTimeoutMs: Math.min(15000, Math.max(1500, num('TTS_TIMEOUT_MS', 3000))),
    rateLimit: num('RATE_LIMIT_PER_MINUTE', 20),
    // Shopify (orders + live store knowledge). Secrets are read only on the server.
    shopDomain: env('SHOPIFY_STORE_DOMAIN').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
    shopClientId: env('SHOPIFY_CLIENT_ID'),
    shopClientSecret: env('SHOPIFY_CLIENT_SECRET'),
    shopAdminToken: env('SHOPIFY_ADMIN_ACCESS_TOKEN'), // only for an older admin-created custom app
    shopApiVersion: env('SHOPIFY_API_VERSION', '2026-10'),
    orderLookup: bool('ORDER_LOOKUP_ENABLED'),
    orderEmailRequired, // false = the order number alone shows status and tracking; the email unlocks items and amounts
    storeKnowledge: bool('STORE_KNOWLEDGE_ENABLED'),
    supportEmail: env('SUPPORT_EMAIL', 'support@glorygain.com'),
    leadMode: env('LEAD_MODE', 'support') === 'sales' ? 'sales' as const : 'support' as const,
    allowedDomains: env('ALLOWED_DOMAINS').split(/[\s,;]+/).map((d) => d.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '')).filter(Boolean),
    greeting: env('WIDGET_GREETING', "Hi! I'm the GloryGain assistant. Ask me about your order, our supplements, shipping or returns. To check an order, just tell me your order number."),
    voiceEnabled: bool('VOICE_ENABLED'),
    chatEnabled: bool('CHAT_ENABLED'),
  }
}

/** The exact public config object the widget script reads (same shape as the dashboard platform's /config endpoint). */
/** True only when a server voice (ElevenLabs or Azure) is chosen AND fully configured. */
export function serverVoiceReady(): boolean {
  const s = settings()
  if (s.voiceProvider === 'azure') return !!(process.env.AZURE_SPEECH_KEY ?? '').trim() && AZURE_REGION_RE.test(s.azureRegion) && AZURE_VOICE_RE.test(s.azureVoice)
  return s.voiceProvider === 'elevenlabs' && !!(process.env.ELEVENLABS_API_KEY ?? '').trim() && /^[A-Za-z0-9]{10,40}$/.test(s.ttsVoice.trim())
}

/** True only when the server can transcribe speech (ElevenLabs). Azure speaks only; the browser listens. */
export function serverSttReady(): boolean {
  return settings().voiceProvider === 'elevenlabs' && serverVoiceReady()
}

const hexOrNone = (v: string) => (/^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toUpperCase() : '')

/** baseUrl = this app's public origin, so the default logo resolves on the store's pages too. */
export function publicConfig(baseUrl = '') {
  const s = settings()
  const title = env('WIDGET_TITLE', 'GloryGain')
  const logoBg = env('WIDGET_LOGO_BG_COLOR', '#000000'), logo = env('WIDGET_LOGO_COLOR', BRAND)
  // The GloryGain icon, high quality (550 x 416, transparent): cropped by Shopify's image server from the store's own logo file,
  // so it is always the original artwork. If it cannot load, the widget falls back to the small copy hosted with this app.
  const logoFallbackUrl = `${env('PUBLIC_APP_URL', baseUrl).replace(/\/+$/, '')}/brand/glorygain-icon.webp`
  const logoUrl = env('WIDGET_LOGO_URL', HQ_LOGO_URL)
  return {
    title,
    agentName: env('WIDGET_AGENT_NAME') || agentName(title),
    subtitle: env('WIDGET_SUBTITLE', 'Customer support'),
    greeting: s.greeting,
    guideText: env('WIDGET_GUIDE_TEXT', 'Would you like to converse in<br>Chat or Voice mode?'),
    accent: env('WIDGET_ACCENT_COLOR', BRAND),
    position: env('WIDGET_POSITION', 'right') === 'left' ? 'left' : 'right',
    font: env('WIDGET_FONT', 'Montserrat'),
    headingFont: env('WIDGET_HEADING_FONT', 'Playfair Display'),
    subFont: env('WIDGET_SUBTITLE_FONT', 'Montserrat'),
    titleCase: env('WIDGET_TITLE_CASE', 'none') === 'uppercase' ? 'uppercase' : 'none',
    titleColor: env('WIDGET_TITLE_COLOR', BRAND),
    topbarColor: env('WIDGET_TOPBAR_COLOR', '#000000'),
    userBubbleColor: env('WIDGET_USER_BUBBLE_COLOR', '#EFEFEF'),
    assistantBubbleColor: env('WIDGET_ASSISTANT_BUBBLE_COLOR', '#DADADA'),
    textColor: env('WIDGET_TEXT_COLOR', '#1A1A1A'),
    logoUrl: logoUrl,
    logoFallbackUrl,
    logoPlain: true, // the logo is shown exactly as provided: transparent, uncropped, no tile behind it
    poweredByName: env('WIDGET_POWERED_BY_NAME', 'GloryGain'),
    contactTeam: env('WIDGET_CONTACT_TEAM', 'the GloryGain team'),
    // Voice screen animation: volt = ring of bars that moves with the voice around the GloryGain icon; classic = the original
    voiceAnimation: env('WIDGET_VOICE_ANIMATION', 'volt') === 'classic' ? 'classic' : 'volt',
    voiceStageColor: env('WIDGET_VOICE_STAGE_COLOR', '#000000'),
    voiceRingColor: env('WIDGET_VOICE_RING_COLOR', BRAND),
    voiceRingSolid: env('WIDGET_VOICE_RING_STYLE', 'solid') !== 'soft', // solid = bars in exactly this colour; soft = translucent bars with a glow
    voiceDiscColor: env('WIDGET_VOICE_DISC_COLOR', 'none'), // none = no disc: the logo sits in the ring on its own
    voiceLogoColor: env('WIDGET_VOICE_LOGO_COLOR', BRAND),
    subtitleColor: env('WIDGET_SUBTITLE_COLOR', '#FFFFFF'),
    subtitleSize: num('WIDGET_SUBTITLE_FONT_SIZE', 14), // px
    subtitleGap: Number.isFinite(Number(env('WIDGET_SUBTITLE_GAP', '4'))) ? Number(env('WIDGET_SUBTITLE_GAP', '4')) : 4, // px above the subtitle
    startBgColor: env('WIDGET_START_BG_COLOR', '#FFFFFF'), // the Chat / Voice start screen
    // The launcher: the logo on a solid tile (none = the logo on its own), and the logo painted in one colour (none = as uploaded)
    launcherBg: hexOrNone(env('WIDGET_LAUNCHER_BG_COLOR', '#000000')),
    logoTint: hexOrNone(env('WIDGET_LOGO_TINT', BRAND)),
    logoFilter: tintFilter(hexOrNone(env('WIDGET_LOGO_TINT', BRAND))),
    sendButtonColor: env('WIDGET_SEND_BUTTON_COLOR', '#1A1A1A'),
    bubbleShadow: env('WIDGET_BUBBLE_SHADOW', 'off') === 'on',
    closeButtonColor: env('WIDGET_CLOSE_BUTTON_COLOR', BRAND), // solid background of the launcher's close (X) state
    voiceIconPath: env('WIDGET_VOICE_ICON_PATH', ''), // empty = the logo image (WIDGET_LOGO_URL) is shown in the ring
    poweredByUrl: env('WIDGET_POWERED_BY_URL', 'https://glorygain.com'),
    iconUrls: { visualizer: logoUrl },
    animation: { codeVersion: '' },
    starterIconColor: '', dictateIconColor: env('WIDGET_MIC_COLOR', '#000000'), voiceStatusColor: '', voiceFootColor: '', startFootColor: '', chatFootColor: '',
    logoColor: logo, logoBgColor: logoBg, chatIconColor: '', voiceIconColor: '', sendIconColor: env('WIDGET_SEND_ICON_COLOR', BRAND), inputColor: '',
    popupText: env('WIDGET_POPUP_TEXT', "We're here to help. | What are your questions?"), // | starts a new line (first line bold)
    startTitle: env('WIDGET_START_TITLE', 'Hello!'),
    startLead: env('WIDGET_START_LEAD', "I'm your GloryGain assistant, how can I help?"),
    fallbackVoice: env('WIDGET_BROWSER_VOICE', 'auto'), // auto | female|en-US | male|en-US | a voice name
    retentionHours: 24,
    messageFontSize: num('WIDGET_MESSAGE_FONT_SIZE', 14),
    topbarFontSize: num('WIDGET_TITLE_FONT_SIZE', 28),
    iconSize: 34,
    language: s.sttLanguage,
    voiceEnabled: s.voiceEnabled,
    serverVoice: serverVoiceReady(), // false: the widget uses the browser voice straight away, without asking the server
    serverStt: serverSttReady(),     // false: never record audio for the server; browsers without speech recognition get chat only
    chatEnabled: s.chatEnabled,
    phrases: WIDGET_PHRASES,
  }
}
