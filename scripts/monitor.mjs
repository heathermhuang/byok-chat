// Wrangler may pretty-print a JSON object over multiple lines. Never echo
// requests, raw log messages or errors from the tail.
import { createInterface } from 'node:readline'
const counts = new Map()
let buffer = ''
for await (const line of createInterface({ input: process.stdin })) {
  if (!buffer && !line.startsWith('{')) continue
  buffer += line
  if (buffer.length > 1_000_000) { buffer = ''; continue }
  if (!line.endsWith('}')) continue
  let data
  try { data = JSON.parse(buffer) } catch { continue }
  buffer = ''
  for (const log of data.logs || []) {
    const record = log.message?.[0]
    if (record?.event !== 'byok_outcome') continue
    const { operation, provider, result, status, media, catalog, upstreamStatus } = record
    const group = JSON.stringify({ operation, provider, result, status, media, catalog, upstreamStatus })
    const count = (counts.get(group) || 0) + 1
    counts.set(group, count)
    console.log(JSON.stringify({ ...JSON.parse(group), count }))
  }
}
