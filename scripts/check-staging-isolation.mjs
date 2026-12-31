import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const origin = 'https://staging.byok.chat'
const html = await readFile('dist/index.html','utf8')
const failures = []
for (const path of ['/', '/privacy', '/terms', '/cookies', '/analytics-bridge/']) {
  const response = await fetch(origin + path, {
    headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    signal: AbortSignal.timeout(20_000),
  })
  const body = await response.text()
  const beacon = /static\.cloudflareinsights\.com|googletagmanager\.com|google-analytics\.com/i.test(body)
  const match = body === (path === '/analytics-bridge/' ? await readFile('dist/analytics-bridge/index.html','utf8') : html)
  console.log(JSON.stringify({ path, status:response.status, beacon, match, cache:response.headers.get('cache-control') }))
  if (response.status !== 200 || beacon || !match) failures.push(path)
}
assert.deepEqual(failures, [])
