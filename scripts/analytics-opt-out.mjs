import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'

// Count attempts before interception. No collection, credentials or chat content
// reach providers. Live mode reads the deployed pages including edge transforms.
const candidate = process.argv.includes('--candidate')
const hosts = ['byok.chat', 'www.byok.chat']
const browser = await chromium.launch({ channel: process.env.BYOK_CHAT_BROWSER_CHANNEL || 'chrome' })
const pages = ['/', '/privacy', '/terms', '/cookies']
const injected = /static\.cloudflareinsights\.com|cloudflareinsights\.com\/cdn-cgi\/rum/
const marker = 'analytics-check-marker'
const consentKey = 'byok.chat.consent.v1'

function kind(url) {
  if (url.hostname === 'cloudflareinsights.com' || url.hostname.endsWith('.cloudflareinsights.com') || url.pathname.startsWith('/cdn-cgi/rum')) return 'cloudflare'
  if (url.hostname === 'googletagmanager.com' || url.hostname.endsWith('.googletagmanager.com')) return 'tag'
  if (url.hostname === 'google-analytics.com' || url.hostname.endsWith('.google-analytics.com') || url.pathname.endsWith('/collect')) return 'google'
  if (url.pathname.startsWith('/analytics-bridge')) return 'frame'
  if (url.pathname === '/api/activation') return 'activation'
  return hosts.includes(url.hostname) ? '' : 'unexpected-external'
}

async function candidateAsset(route, path) {
  const file = pages.includes(path) ? 'index.html'
    : /^\/analytics-bridge\/?$/.test(path) ? 'analytics-bridge/index.html'
    : /^\/assets\/[\w.-]+$/.test(path) || path === '/analytics-bridge.js' ? path.slice(1) : ''
  if (!file) return route.fulfill({ status: 204 })
  const contentType = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
  return route.fulfill({ body: await readFile('dist/' + file), contentType })
}

async function exercise(host, other) {
  const context = await browser.newContext({ viewport: { width: host.startsWith('www') ? 390 : 1280, height: 844 } })
  const events = [], errors = []
  let phase = 'fresh'
  context.on('request', request => {
    const url = new URL(request.url())
    const type = kind(url)
    if (!type) return
    events.push({ phase, type, event: url.searchParams.get('en'), marker:
      (url.href + (request.postData() || '') + (request.headers().referer || '')).includes(marker) })
  })
  context.on('weberror', error => errors.push(error.error().message))
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (url.hostname === 'www.googletagmanager.com' && path === '/gtag/js' && phase !== 'off') return route.continue()
    if (!hosts.includes(url.hostname) || path.startsWith('/cdn-cgi/') || path === '/api/activation') return route.fulfill({ status: 204 })
    if (path === '/api/models') return route.fulfill({ status: 530, json: { error: { message: 'Fixture unavailable' } } })
    if (path === '/api/diagnostics') return route.fulfill({ json: { status: 'ok', checks: [{ label: 'Chat endpoint', status: 'ok', message: 'OK' }] } })
    if (path === '/api/chat') return route.fulfill({ json: { text: 'Fixture reply', tools: [], metadata: { statusCode: 200 } } })
    if (request.method() !== 'GET' || path.startsWith('/api/')) return route.abort()
    return candidate ? candidateAsset(route, path) : route.continue()
  })
  const page = await context.newPage()
  const peer = await context.newPage()
  const visit = async (tab, site, path) => {
    const response = await tab.goto('https://' + site + path + '?check=' + marker + '#' + marker, { waitUntil: 'networkidle' })
    assert.equal(response.status(), 200)
    assert.doesNotMatch(await response.text(), injected)
    await tab.locator('.site-root').waitFor()
  }
  const noFrame = tab => tab.locator('#byok-google-analytics').waitFor({ state: 'detached', timeout: 5000 })
  const settings = tab => tab.getByRole('button', { name: 'Privacy settings', exact: true }).click()
  try {
    await visit(page, host, '/cookies')
    await page.waitForTimeout(2000)
    const views = events.filter(e => e.type === 'google' && e.event === 'page_view')
    assert.equal(views.length, 1)
    assert.equal(events.some(e => e.marker || e.type === 'cloudflare'), false)
    assert.equal(await page.evaluate(key => localStorage.getItem(key), consentKey), null)
    phase = 'peer'
    await visit(peer, other, '/terms')
    await peer.locator('#byok-google-analytics').waitFor({ state: 'attached' })
    await peer.waitForTimeout(1400)
    await page.bringToFront()
    await settings(page)
    const useButton = host === hosts[0]
    if (!useButton) await page.getByRole('checkbox').uncheck()
    phase = 'off'
    await page.getByRole('button', { name: useButton ? 'Use necessary only' : 'Save choices', exact: true }).click()
    await noFrame(page)
    await noFrame(peer)
    await page.reload({ waitUntil: 'networkidle' })
    await noFrame(page)
    await visit(peer, other, '/cookies')
    await settings(peer)
    assert.equal(await peer.getByRole('checkbox').isChecked(), false)
    await visit(peer, other, '/')
    await peer.getByLabel('API key', { exact: true }).fill('fixture-only')
    await peer.getByRole('button', { name: 'Fetch models' }).click()
    await peer.getByText(/Model list unavailable/).waitFor()
    await peer.getByLabel('Model ID', { exact: true }).fill('fixture-chat')
    await peer.getByRole('button', { name: 'Test key', exact: true }).click()
    await peer.getByRole('button', { name: 'Chat with fixture-chat', exact: true }).click()
    await peer.getByPlaceholder('Ask anything').fill('Fixture question')
    await peer.getByTitle('Send message', { exact: true }).click()
    await peer.getByText('Fixture reply', { exact: true }).waitFor()
    await visit(page, host, '/privacy')
    await visit(page, host, '/')
    await visit(peer, other, '/privacy')
    await page.waitForTimeout(1800)
    const cookies = (await context.cookies()).filter(c => /^_ga($|_)/.test(c.name)).length
    const attempts = events.filter(e => e.phase === 'off')
    console.log(JSON.stringify({ host, other, candidate, freshViews: views.length, afterOptOut: attempts, cookies, errors }))
    assert.deepEqual(attempts, [])
    assert.equal(cookies, 0)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
try {
  await exercise(hosts[0], hosts[1])
  await exercise(hosts[1], hosts[0])
} finally {
  await browser.close()
}
