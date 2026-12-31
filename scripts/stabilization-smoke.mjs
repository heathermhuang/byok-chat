import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const host = 'https://staging.byok.chat'
const browser = await chromium.launch({channel: process.env.BYOK_CHAT_BROWSER_CHANNEL || 'chrome'})
try {
  for (const optOut of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    const events = [], errors = [], trackers = []
    page.on('pageerror', error => errors.push(error.message))
    if (optOut) await page.addInitScript(() => {
      localStorage.setItem('byok.chat.consent.v1',JSON.stringify({version:1,essential:true,analytics:false,updatedAt:new Date().toISOString()}))
    })
    await page.route('**/*', async route => {
      const request = route.request()
      const { origin, pathname } = new URL(request.url())
      if (origin !== host) {
        if (/google-analytics|googletagmanager|cloudflareinsights/.test(origin)) trackers.push(origin)
        return route.fulfill({status:204})
      }
      if (!pathname.startsWith('/api/')) return route.continue()
      if (pathname === '/api/activation') {
        assert.equal(request.postData(), null)
        assert.equal(request.headers().referer, undefined)
        return route.continue()
      }
      if (pathname === '/api/models') return route.fulfill({status:530,json:{error:{message:'Catalog unavailable'}}})
      if (pathname === '/api/diagnostics') return route.fulfill({json:{status:'ok',checks:[
        {label:'Models endpoint',status:'warn',message:'Use manual entry.'},
        {label:'Chat endpoint',status:'ok',message:'Probe passed.'},
      ]}})
      if (pathname === '/api/chat') return route.fulfill({json:{text:'Fixture reply',tools:[],metadata:{statusCode:200}}})
      return route.abort()
    })
    page.on('response', r => {
      if (r.url() === host + '/api/activation') events.push([r.request().headers()['x-byok-milestone'],r.status()])
    })
    await page.goto(host + '/', {waitUntil:'networkidle'})
    await page.getByLabel('API key',{exact:true}).fill('fixture-only')
    await page.getByRole('button',{name:'Fetch models'}).click()
    await page.getByText(/Model list unavailable/).waitFor()
    await page.getByLabel('Model ID',{exact:true}).fill('fixture-chat')
    await page.getByRole('button',{name:'Test key'}).click()
    await page.getByRole('button',{name:'Run test again'}).click()
    await page.getByRole('button',{name:'Chat with fixture-chat',exact:true}).click()
    for (let i=0;i<2;i++) {
      await page.getByPlaceholder('Ask anything').fill('Synthetic turn ' + i)
      await page.getByTitle('Send message',{exact:true}).click()
      await page.getByText('Fixture reply',{exact:true}).nth(i).waitFor()
    }
    await page.waitForLoadState('networkidle')
    await page.reload({waitUntil:'networkidle'})
    assert.deepEqual(events.sort(),optOut?[]:[['first_probe',204],['first_reply',204]])
    assert.deepEqual(trackers,[])
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({optOut,manualFallback:true,events,trackers,errors}))
    await context.close()
  }
} finally { await browser.close() }
