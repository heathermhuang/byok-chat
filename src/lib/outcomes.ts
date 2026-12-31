import { getProviderPreset } from './providers.ts'

export function failureReason(status: number, message = '') {
  if (status === 402 || /quota|insufficient (credit|balance)|billing|out of credits/i.test(message)) return 'quota'
  if (status === 401 || status === 403) return 'access_denied'
  if (status === 429) return 'rate_limited'
  if (status === 408 || status === 504 || /timed? ?out/i.test(message)) return 'timeout'
  if (status === 404) return 'not_found'
  if (status >= 500) return 'upstream_unavailable'
  return 'request_rejected'
}

export const advice = {
  quota: 'Check your provider balance or quota before trying again.',
  access_denied: 'Check the API key and account permissions.',
  rate_limited: 'Wait for the provider rate limit to reset.',
  timeout: 'The provider timed out. Check its status before retrying.',
  not_found: 'Check the base URL and the exact model ID.',
  upstream_unavailable: 'Check the provider status and base URL.',
  request_rejected: 'Check model access and request settings.',
  invalid_response: 'The provider returned an unreadable or empty result. Check endpoint compatibility.',
  response_too_large: 'The provider response exceeded the size limit.',
  job_failed: 'The provider reported that this video job failed.',
  invalid_configuration: 'Check your provider settings.',
  network: 'Could not reach the provider. Check the base URL and provider availability.',
  empty_catalog: 'The provider returned no models.',
}

export type Failure = keyof typeof advice
export class ProviderError extends Error {
  constructor(public code: Failure, public status = 502, message = advice[code]) {
    super(message)
  }
}

export const operations = {
  '/api/models': 'models', '/api/chat': 'chat', '/api/chat-json': 'chat',
  '/api/diagnostics': 'probe', '/api/media': 'media', '/api/media/status': 'video_status',
  '/api/activation': 'activation',
} as const

// One instance per request. Never accept free-form strings for logging.
export class Outcome {
  provider = 'unknown'
  result?: Failure | 'success' | 'pending' | 'first_reply' | 'first_probe' | 'poll_deferred'
  catalog?: Failure | 'success' | 'manual'
  media?: 'image' | 'video' | 'download'
  upstreamStatus?: number

  select(id?: string) { this.provider = getProviderPreset(id).id }

  report(path: string, response: Response, start: number) {
    if (!Object.hasOwn(operations, path)) return
    const operation = operations[path as keyof typeof operations]
    const result = this.result ?? (response.ok ? 'success' : response.status === 400 ? 'invalid_configuration' : failureReason(response.status))
    console.info({
      event: 'byok_outcome', operation, result, provider: this.provider,
      status: response.status, upstreamStatus: this.upstreamStatus,
      catalog: this.catalog, media: this.media, elapsedMs: Date.now() - start,
    })
  }
}
