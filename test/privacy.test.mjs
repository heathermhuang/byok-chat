import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  CONSENT_STORAGE_KEY,
  applyAnalyticsConsent,
  analyticsIsConfigured,
  readConsentPreferences,
  saveConsentPreferences,
} from '../src/lib/privacy.ts'

class MemoryStorage {
  constructor() {
    this.values = new Map()
  }

  getItem(key) {
    return this.values.get(key) ?? null
  }

  setItem(key, value) {
    this.values.set(key, String(value))
  }
}

test('stores an explicit versioned analytics choice and reads it back', () => {
  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = new MemoryStorage()
  try {
    const saved = saveConsentPreferences(false)
    assert.equal(saved.version, 1)
    assert.equal(saved.essential, true)
    assert.equal(saved.analytics, false)
    assert.deepEqual(readConsentPreferences(), saved)
  } finally {
    if (originalLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalLocalStorage
  }
})

test('expires stale preferences without requiring an initial prompt', () => {
  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = new MemoryStorage()
  try {
    globalThis.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({
      version: 1,
      essential: true,
      analytics: true,
      updatedAt: '2025-01-01T00:00:00.000Z',
    }))
    assert.equal(readConsentPreferences(), null)
  } finally {
    if (originalLocalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalLocalStorage
  }
})

test('keeps Google Analytics out of static HTML and gates tag loading in the consent module', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const privacySource = readFileSync(new URL('../src/lib/privacy.ts', import.meta.url), 'utf8')

  assert.doesNotMatch(html, /googletagmanager|google-analytics|gtag\(/i)
  assert.match(privacySource, /G-GJRR7KP2G1/)
  assert.match(privacySource, /if \(!analyticsAllowed\)/)
  assert.match(privacySource, /await loadGoogleTag\(\)/)
  assert.match(privacySource, /ad_storage: 'denied'/)
  assert.match(privacySource, /ad_user_data: 'denied'/)
  assert.match(privacySource, /ad_personalization: 'denied'/)
  assert.match(privacySource, /allow_google_signals: false/)
  assert.match(privacySource, /cookie_domain: window\.location\.hostname/)
  assert.match(privacySource, /hostname\.endsWith\('\.byok\.chat'\)/)
  assert.match(privacySource, /window\.location\.pathname/)
  assert.doesNotMatch(privacySource, /window\.location\.search/)
})

test('enables the built-in GA4 property only on production hosts', () => {
  const originalLocation = globalThis.location
  try {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { hostname: 'byok.chat' } })
    assert.equal(analyticsIsConfigured(), true)
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { hostname: 'staging.byok.chat' } })
    assert.equal(analyticsIsConfigured(), false)
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { hostname: 'localhost' } })
    assert.equal(analyticsIsConfigured(), false)
  } finally {
    if (originalLocation === undefined) delete globalThis.location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: originalLocation })
  }
})

test('withdrawing consent on www clears legacy parent-domain GA cookies', async () => {
  const cookieWrites = []
  const location = { hostname: 'www.byok.chat' }
  const document = {
    get cookie() {
      return '_ga=legacy; _ga_GJRR7KP2G1=session'
    },
    set cookie(value) {
      cookieWrites.push(value)
    },
  }
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
  }
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
    Object.defineProperty(globalThis, 'location', { configurable: true, value: location })

    await applyAnalyticsConsent(false)

    for (const name of ['_ga', '_ga_GJRR7KP2G1']) {
      assert.ok(cookieWrites.some((value) => value.startsWith(`${name}=`) && value.includes('domain=.byok.chat')))
    }
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key]
      else Object.defineProperty(globalThis, key, { configurable: true, value })
    }
  }
})

test('ships direct legal routes and production discovery files', () => {
  const legalSource = readFileSync(new URL('../src/components/LegalPage.tsx', import.meta.url), 'utf8')
  const sitemap = readFileSync(new URL('../public/sitemap.xml', import.meta.url), 'utf8')
  const robots = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8')

  for (const path of ['/privacy', '/terms', '/cookies']) {
    assert.match(legalSource, new RegExp(path))
    assert.match(sitemap, new RegExp(`https://byok\\.chat${path}`))
  }
  assert.match(robots, /Sitemap: https:\/\/byok\.chat\/sitemap\.xml/)
})

test('withdrawal cancels an analytics continuation waiting for the tag load', async () => {
  const calls = []
  const listeners = new Map()
  const script = { dataset: {}, remove: () => { script.dataset = {} }, addEventListener: (name, callback) => listeners.set(name, callback) }
  const location = { hostname: 'byok.chat', origin: 'https://byok.chat', pathname: '/' }
  const document = {
    cookie: '', title: 'BYOK Chat',
    getElementById: () => null,
    createElement: () => script,
    body: { appendChild: () => {} },
  }
  const originals = Object.fromEntries(['window', 'document', 'location'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location, gtag: (...args) => calls.push(args) } })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
    Object.defineProperty(globalThis, 'location', { configurable: true, value: location })
    const allowing = applyAnalyticsConsent(true)
    assert.equal(typeof listeners.get('load'), 'function')
    await applyAnalyticsConsent(false)
    const afterWithdrawal = calls.length
    listeners.get('load')()
    await allowing
    assert.deepEqual(calls.slice(afterWithdrawal), [], 'a superseded grant must not configure or emit analytics')
    const newGrant = applyAnalyticsConsent(true)
    listeners.get('load')()
    await newGrant
    assert.equal(calls.filter((entry) => entry[0] === 'event' && entry[1] === 'page_view').length, 1, 'fresh consent still permits one page view')
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

test('fresh visits default to automatic analytics without an initial consent banner', () => {
  const source = readFileSync(new URL('../src/components/PrivacyControls.tsx', import.meta.url), 'utf8')
  assert.match(source, /analyticsAllowedByChoice/)
  assert.match(source, /useState<ConsentView>\('closed'\)/)
  assert.doesNotMatch(source, /view === 'banner'/)
})

test('only the analytics bridge allows same-origin framing', async () => {
  const { default: worker } = await import('../src/worker.ts')
  const env = { ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html', 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' } }) } }
  const bridge = await worker.fetch(new Request('https://byok.chat/analytics-bridge'), env, {})
  assert.equal(bridge.headers.get('x-frame-options'), 'SAMEORIGIN')
  assert.match(bridge.headers.get('content-security-policy'), /frame-ancestors 'self'/)
  const root = await worker.fetch(new Request('https://byok.chat/'), env, {})
  assert.equal(root.headers.get('x-frame-options'), 'DENY')
  assert.match(root.headers.get('content-security-policy'), /frame-ancestors 'none'/)
})

test('an expired explicit analytics refusal stays off after the automatic default change', () => {
  const original = globalThis.localStorage
  globalThis.localStorage = new MemoryStorage()
  try {
    localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: 1, essential: true, analytics: false, updatedAt: '2025-01-01T00:00:00.000Z' }))
    assert.equal(readConsentPreferences()?.analytics, false)
  } finally {
    if (original === undefined) delete globalThis.localStorage
    else globalThis.localStorage = original
  }
})

test('staging blocks analytics even if the official property was explicitly configured',async()=>{
  const {allowMeasurement}=await import('../src/lib/privacy.ts')
  assert.equal(allowMeasurement('staging.byok.chat','G-GJRR7KP2G1'),false)
  assert.equal(allowMeasurement('staging.byok.chat','G-OTHER123'),false)
  assert.equal(allowMeasurement('localhost','g-gjrr7kp2g1'),false)
  assert.equal(allowMeasurement('www.byok.chat','G-GJRR7KP2G1'),true)
  assert.equal(allowMeasurement('independent.example','G-OTHER123'),true)
})

test('an opt-out on either official host suppresses the other host and its milestones', async t => {
  const { analyticsAllowedByChoice, recordMilestone } = await import('../src/lib/privacy.ts')
  const storage = new MemoryStorage()
  const session = new MemoryStorage()
  const document = { cookie: '' }
  const location = { hostname: 'www.byok.chat' }
  const originals = new Map(['document','location','localStorage','sessionStorage'].map(k => [k,Object.getOwnPropertyDescriptor(globalThis,k)]))
  t.after(() => {
    for (const [k, desc] of originals) {
      if (desc) Object.defineProperty(globalThis,k,desc)
      else delete globalThis[k]
    }
  })
  for (const [key,value] of Object.entries({ document,location,localStorage:storage,sessionStorage:session })) {
    Object.defineProperty(globalThis,key,{configurable:true,value})
  }
  const network = t.mock.method(globalThis,'fetch',async () => new Response())
  assert.equal(analyticsAllowedByChoice(),true)
  saveConsentPreferences(false)
  assert.match(document.cookie,/^byok_analytics_off=1;.*Domain=byok\.chat;.*Secure/)
  storage.values.clear()
  location.hostname='byok.chat'
  assert.equal(analyticsAllowedByChoice(),false)
  recordMilestone('first_probe')
  recordMilestone('first_reply')
  assert.equal(network.mock.callCount(),0)
  location.hostname='staging.byok.chat'
  assert.equal(analyticsAllowedByChoice(),true)
  const originalCookie=document.cookie
  saveConsentPreferences(true)
  assert.equal(document.cookie,originalCookie)
  location.hostname='byok.chat'
  assert.equal(analyticsAllowedByChoice(),false)
  saveConsentPreferences(true)
  assert.match(document.cookie,/Max-Age=0/)
  assert.equal(analyticsAllowedByChoice(),true)
})

test('the isolated bridge suppresses queued Google transports after withdrawal and during teardown', async () => {
  const { runInNewContext } = await import('node:vm')
  const listeners = new Map()
  const network = []
  const scope = {
    navigator: { sendBeacon: () => { network.push('beacon'); return true } },
    window: {
      frameElement: { isConnected: true },
      fetch: async () => { network.push('fetch'); return new Response(null, { status: 204 }) },
      addEventListener: (name, fn) => listeners.set(name, fn),
    },
    document: { cookie: '' },
    localStorage: new MemoryStorage(),
    parent: {}, Response,
  }
  runInNewContext(readFileSync(new URL('../public/analytics-bridge.js', import.meta.url), 'utf8'), scope)
  const attempt = async () => {
    scope.navigator.sendBeacon('/collect')
    await scope.window.fetch('/collect')
  }
  await attempt()
  assert.deepEqual(network, ['beacon', 'fetch'])
  scope.document.cookie = 'byok_analytics_off=1'
  await attempt()
  scope.document.cookie = ''
  scope.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({analytics:false}))
  await attempt()
  scope.localStorage.values.clear()
  listeners.get('pagehide')()
  await attempt()
  assert.deepEqual(network, ['beacon', 'fetch'])
})

test('changing the opt-out cannot count an already reported milestone twice in one tab', async t => {
  const { recordMilestone } = await import('../src/lib/privacy.ts')
  const session = new MemoryStorage()
  session.removeItem = key => session.values.delete(key)
  const values = {
    location: { hostname: 'staging.byok.chat' }, window: {},
    localStorage: new MemoryStorage(), sessionStorage: session,
  }
  for (const [key, value] of Object.entries(values)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved)
      else delete globalThis[key]
    })
  }
  const network = t.mock.method(globalThis, 'fetch', async () => new Response())
  recordMilestone('first_probe')
  saveConsentPreferences(false)
  await applyAnalyticsConsent(false)
  recordMilestone('first_reply')
  assert.equal(network.mock.callCount(), 1)
  saveConsentPreferences(true)
  await applyAnalyticsConsent(true)
  recordMilestone('first_probe')
  recordMilestone('first_reply')
  assert.deepEqual(network.mock.calls.map(call => call.arguments[1].headers['x-byok-milestone']), ['first_probe', 'first_reply'])
})
