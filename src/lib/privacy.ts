export type ConsentPreferences = {
  version: 1
  essential: true
  analytics: boolean
  updatedAt: string
}

declare global {
  interface Window {
    dataLayer?: IArguments[]
    gtag?: (...args: unknown[]) => void
  }
}

export const CONSENT_STORAGE_KEY = 'byok.chat.consent.v1'
export const PRIVACY_SETTINGS_EVENT = 'byok:open-privacy-settings'

const OPT_OUT_COOKIE = 'byok_analytics_off'
let storageFallback: ConsentPreferences | null = null
const CONSENT_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000
const GOOGLE_TAG_ID = 'byok-google-analytics'
const PRODUCTION_GA_MEASUREMENT_ID = 'G-GJRR7KP2G1'
const ENV_GA_MEASUREMENT_ID = import.meta.env?.VITE_GA_MEASUREMENT_ID?.trim() || ''
const GA_MEASUREMENT_ID = ENV_GA_MEASUREMENT_ID || PRODUCTION_GA_MEASUREMENT_ID
const PRODUCTION_ANALYTICS_HOSTS = new Set(['byok.chat', 'www.byok.chat'])

let analyticsConfigured = false
let tagLoadPromise: Promise<void> | undefined
let lastTrackedPage = ''
let consentRevision = 0
let analyticsFrame: HTMLIFrameElement | null = null
let cancelFrameLoad: (() => void) | undefined

function isValidMeasurementId(value: string) {
  return /^G-[A-Z0-9]+$/i.test(value)
}

export function analyticsIsConfigured() {
  const hostname = globalThis.location?.hostname || ''
  return allowMeasurement(hostname, GA_MEASUREMENT_ID)
}

export function allowMeasurement(host: string, id: string) {
  if (!isValidMeasurementId(id) || host === 'staging.byok.chat') return false
  return id.toUpperCase() !== PRODUCTION_GA_MEASUREMENT_ID || PRODUCTION_ANALYTICS_HOSTS.has(host)
}

// An anonymous denial bit is shared only between the official production sites.
// A cookie can veto analytics, but never override an explicit local refusal.
function officialHost() {
  return PRODUCTION_ANALYTICS_HOSTS.has(globalThis.location?.hostname)
}

function sharedOptOut() {
  if (!officialHost()) return false
  try {
    return document.cookie.split(';').some(item => item.trim() === OPT_OUT_COOKIE + '=1')
  } catch {
    return true
  }
}

function setSharedOptOut(off: boolean) {
  if (!officialHost()) return
  try {
    document.cookie = `${OPT_OUT_COOKIE}=${off ? '1' : ''}; Domain=byok.chat; Path=/; Max-Age=${off ? 31536000 : 0}; SameSite=Lax; Secure`
  } catch { /* Local storage still protects this origin when cookies are blocked. */ }
}

export function analyticsAllowedByChoice() {
  const preferences = readConsentPreferences()
  return preferences?.analytics !== false && !sharedOptOut()
}

function privacySignal() {
  const browser = globalThis.navigator as (Navigator & { globalPrivacyControl?: boolean }) | undefined
  return browser?.doNotTrack === '1' || browser?.globalPrivacyControl === true
}

// Same-origin counters only. No identifier, body, referrer, profile or model is sent.
export function recordMilestone(milestone: 'first_reply' | 'first_probe') {
  const key = 'byok.chat.session.' + milestone
  try {
    if (!['byok.chat', 'www.byok.chat', 'staging.byok.chat'].includes(location.hostname) ||
      !analyticsAllowedByChoice() || privacySignal() || sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    void fetch('/api/activation', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      headers: { 'x-byok-milestone': milestone }, keepalive: true,
    }).catch(() => undefined)
  } catch {
    // Missing session storage must never interrupt a provider operation.
  }
}

export function readConsentPreferences(): ConsentPreferences | null {
  if (storageFallback) return storageFallback
  try {
    if (typeof localStorage === 'undefined') return null
    const parsed = JSON.parse(localStorage.getItem(CONSENT_STORAGE_KEY) || 'null') as Partial<ConsentPreferences> | null
    if (!parsed || parsed.version !== 1 || parsed.essential !== true || typeof parsed.analytics !== 'boolean' || !parsed.updatedAt) return null
    const updatedAt = new Date(parsed.updatedAt).getTime()
    if (!Number.isFinite(updatedAt)) return null
    if (parsed.analytics !== false && Date.now() - updatedAt > CONSENT_MAX_AGE_MS) return null
    return parsed as ConsentPreferences
  } catch {
    return null
  }
}

export function saveConsentPreferences(analytics: boolean): ConsentPreferences {
  const preferences: ConsentPreferences = {
    version: 1,
    essential: true,
    analytics,
    updatedAt: new Date().toISOString(),
  }
  try {
    localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(preferences))
    storageFallback = null
  } catch {
    storageFallback = preferences
  }
  setSharedOptOut(!analytics)
  return preferences
}

export function openPrivacySettings() {
  globalThis.dispatchEvent(new Event(PRIVACY_SETTINGS_EVENT))
}

function ensureGtag() {
  window.dataLayer ||= []
  window.gtag ||= function () {
    const command = arguments
    window.dataLayer?.push(command)
    const [kind, name, params] = Array.from(command)
    if (kind === 'event' && name === 'page_view') analyticsFrame?.contentWindow?.postMessage({ type: 'byok.analytics.page', id: GA_MEASUREMENT_ID, page: params.page_location }, window.location.origin)
    if (kind === 'consent' && name === 'update') analyticsFrame?.contentWindow?.postMessage({ type: 'byok.analytics.state', allowed: params.analytics_storage === 'granted' }, window.location.origin)
  }
  return window.gtag
}

function consentState(analytics: 'granted' | 'denied') {
  return {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: analytics,
    functionality_storage: 'granted',
    personalization_storage: 'denied',
    security_storage: 'granted',
  }
}

function safePageLocation() {
  const path = ['/', '/privacy', '/terms', '/cookies'].includes(window.location.pathname) ? window.location.pathname : '/'
  return `${window.location.origin}${path}`
}

function clearGoogleAnalyticsCookies() {
  const cookieNames = document.cookie
    .split(';')
    .map((cookie) => cookie.split('=')[0]?.trim())
    .filter((name): name is string => Boolean(name && (name === '_ga' || name.startsWith('_ga_'))))
  const hostname = window.location.hostname
  const domains = new Set<string>()
  if (hostname && hostname !== 'localhost') {
    domains.add(hostname)
    domains.add(`.${hostname}`)
    if (hostname === 'byok.chat' || hostname.endsWith('.byok.chat')) {
      domains.add('byok.chat')
      domains.add('.byok.chat')
    }
  }
  for (const name of cookieNames) {
    document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax`
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; path=/; domain=${domain}; SameSite=Lax; Secure`
    }
  }
}

function loadGoogleTag() {
  if (tagLoadPromise) return tagLoadPromise
  tagLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(GOOGLE_TAG_ID) as HTMLIFrameElement | null
    if (existing?.dataset.loaded === 'true') {
      resolve()
      return
    }
    cancelFrameLoad = resolve
    const script = existing || document.createElement('iframe')
    script.id = GOOGLE_TAG_ID
    analyticsFrame = script
    script.hidden = true
    script.title = 'Site analytics'
    script.referrerPolicy = 'no-referrer'
    script.src = '/analytics-bridge'
    script.addEventListener('load', () => {
      script.dataset.loaded = 'true'
      resolve()
    }, { once: true })
    script.addEventListener('error', () => reject(new Error('Google Analytics failed to load.')), { once: true })
    if (!existing) document.body.appendChild(script)
  })
  return tagLoadPromise
}

export async function applyAnalyticsConsent(analyticsAllowed: boolean) {
  if (typeof window === 'undefined') return
  if (readConsentPreferences()?.analytics === false && !sharedOptOut()) setSharedOptOut(true)
  analyticsAllowed = analyticsAllowed && analyticsAllowedByChoice() && !privacySignal()
  if (!analyticsAllowed) {
    try {
      sessionStorage.removeItem('byok.chat.session.first_probe')
      sessionStorage.removeItem('byok.chat.session.first_reply')
    } catch { /* Storage may be blocked. */ }
  }
  if (!analyticsIsConfigured()) return
  const revision = ++consentRevision

  const gtag = ensureGtag()
  gtag('consent', 'default', consentState('denied'))

  if (!analyticsAllowed) {
    gtag('consent', 'update', consentState('denied'))
    // Disable the running tag before frame teardown can fire an unload event.
    const frameWindow = analyticsFrame?.contentWindow
    if (frameWindow) Reflect.set(frameWindow, 'ga-disable-' + GA_MEASUREMENT_ID, true)
    analyticsFrame?.remove()
    analyticsFrame = null
    cancelFrameLoad?.()
    cancelFrameLoad = undefined
    tagLoadPromise = undefined
    analyticsConfigured = false
    clearGoogleAnalyticsCookies()
    lastTrackedPage = ''
    return
  }

  gtag('consent', 'update', consentState('granted'))
  await loadGoogleTag()
  if (revision !== consentRevision || !analyticsAllowedByChoice() || privacySignal()) return
  if (!analyticsConfigured) {
    const pageLocation = safePageLocation()
    gtag('js', new Date())
    gtag('config', GA_MEASUREMENT_ID, {
      allow_ad_personalization_signals: false,
      allow_google_signals: false,
      cookie_domain: window.location.hostname,
      cookie_expires: 31_536_000,
      cookie_update: false,
      page_location: pageLocation,
      page_referrer: '',
      send_page_view: false,
    })
    analyticsConfigured = true
  }
  const pageLocation = safePageLocation()
  if (lastTrackedPage === pageLocation) return
  lastTrackedPage = pageLocation
  gtag('event', 'page_view', {
    page_location: pageLocation,
    page_path: window.location.pathname,
    page_referrer: '',
    page_title: 'BYOK Chat',
  })
}
