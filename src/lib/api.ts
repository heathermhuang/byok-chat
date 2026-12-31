import { advice } from './outcomes'
import { parseModelList, type ByokModel, type ModelCapability } from './model-utils'
import { estimateTokens, estimateUsageCost } from './usage'
import type { ByokProfile } from './profiles'
import type { RunMetadata, ThreadMessage, ToolRecord } from './threads'
import type { ToolSettings } from './tools'
import type { InputAttachment } from './attachments'

function errorDetail(body: { error?: { message?: string; code?: string }; message?: string }, fallback: string) {
  const message = body.error?.message || body.message || fallback
  const code = body.error?.code
  const hint = code && Object.hasOwn(advice, code) ? advice[code as keyof typeof advice] : ''
  return hint && !message.includes(hint) ? message + ' ' + hint : message
}

export async function fetchModels(profile: ByokProfile): Promise<ByokModel[]> {
  const response = await fetch('/api/models', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: profile.provider,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
    }),
  })
  const body = await response.json().catch(() => ({})) as { error?: { message?: string }; message?: string }
  if (!response.ok) {
    throw new Error(errorDetail(body, `Failed to fetch models (${response.status})`))
  }
  return parseModelList(body)
}

export type MediaMode = Extract<ModelCapability, 'image_generation' | 'video_generation'>

export type GeneratedMediaAttachment = {
  contentId?: string
  kind: 'image' | 'video'
  url: string
  mediaType: string
  name: string
}

export type PendingMediaJob = {
  mode: 'video_generation'
  requestId: string
  model: string
  status?: string
  updatedAt?: string
}

export type MediaGenerationResult = {
  mode: MediaMode
  model: string
  text: string
  attachments: GeneratedMediaAttachment[]
  pendingJob?: PendingMediaJob
  upstreamStatus?: number
  fallbackUsed?: boolean
}

export type ChatToolSettings = ToolSettings

export type ChatJsonResult = {
  text: string
  metadata: RunMetadata
  tools: ToolRecord[]
  diagnostic?: string
}

export type DiagnosticsResult = {
  status: 'ok' | 'error'
  checks: Array<{ label: string; status: 'ok' | 'warn' | 'error'; message: string }>
}

function messagesForApi(messages: ThreadMessage[], memoryEnabled: boolean) {
  const conversation = memoryEnabled
    ? messages
    : [...messages].reverse().find((message) => message.role === 'user')
      ? [[...messages].reverse().find((message) => message.role === 'user')!]
      : []
  return conversation
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      role: message.role,
      content: message.text,
      ...(message.inputAttachments?.some((attachment) => attachment.dataUrl)
        ? { attachments: message.inputAttachments.filter((attachment) => attachment.dataUrl) }
        : {}),
    }))
}

export async function sendChat(profile: ByokProfile, messages: ThreadMessage[], tools: ChatToolSettings): Promise<ChatJsonResult> {
  const startedAt = performance.now()
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      profile: {
        provider: profile.provider,
        baseUrl: profile.baseUrl,
        apiKey: profile.apiKey,
        model: profile.selectedModel,
        systemPrompt: profile.systemPrompt,
        defaultAssistantInstructions: profile.defaultAssistantInstructions,
        generationParams: profile.generationParams,
        searchApiKey: tools.searchApiKey || profile.searchApiKey,
      },
      messages: messagesForApi(messages, tools.memory),
      tools,
    }),
  })
  const body = await response.json().catch(() => ({})) as Partial<ChatJsonResult> & { error?: { message?: string }; message?: string }
  const latencyMs = Math.round(performance.now() - startedAt)
  if (!response.ok) {
    throw new Error(errorDetail(body, `Chat request failed (${response.status})`))
  }
  if (!body.text?.trim()) throw new Error(advice.invalid_response)
  const inputTokens = body.metadata?.inputTokens ?? estimateTokens(messages.map((message) => message.text).join('\n'))
  const outputTokens = body.metadata?.outputTokens ?? estimateTokens(body.text || '')
  const metadata = estimateUsageCost(profile.selectedModel, {
    provider: profile.provider,
    model: profile.selectedModel,
    createdAt: new Date().toISOString(),
    ...body.metadata,
    latencyMs: body.metadata?.latencyMs || latencyMs,
    inputTokens,
    outputTokens,
    totalTokens: body.metadata?.totalTokens || inputTokens + outputTokens,
    statusCode: body.metadata?.statusCode || response.status,
  })
  return {
    text: body.text || '',
    metadata,
    tools: Array.isArray(body.tools) ? body.tools : [],
    diagnostic: body.diagnostic,
  }
}

export async function diagnoseProvider(profile: ByokProfile, signal?: AbortSignal): Promise<DiagnosticsResult> {
  const response = await fetch('/api/diagnostics', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: profile.provider,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: profile.selectedModel,
    }),
  })
  const body = await response.json().catch(() => ({})) as DiagnosticsResult & { error?: { message?: string } }
  if (!response.ok) {
    throw new Error(body.error?.message || 'Diagnostics failed.')
  }
  return body
}

export async function generateMedia(profile: ByokProfile, mode: MediaMode, prompt: string, attachments: InputAttachment[] = []): Promise<MediaGenerationResult> {
  const response = await fetch('/api/media', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: profile.selectedModel,
      provider: profile.provider,
      mode,
      prompt,
      attachments: attachments.filter((attachment) => attachment.dataUrl),
      generationParams: profile.generationParams,
    }),
  })
  const body = await response.json().catch(() => ({})) as Partial<MediaGenerationResult> & { error?: { message?: string }; message?: string }
  if (!response.ok) {
    throw new Error(errorDetail(body, `Media request failed (${response.status})`))
  }
  return {
    mode,
    model: profile.selectedModel,
    text: body.text || '',
    attachments: Array.isArray(body.attachments) ? body.attachments : [],
    pendingJob: body.pendingJob,
    upstreamStatus: body.upstreamStatus,
    fallbackUsed: body.fallbackUsed,
  }
}

export async function checkMediaJob(profile: ByokProfile, job: PendingMediaJob, signal?: AbortSignal): Promise<MediaGenerationResult> {
  const response = await fetch('/api/media/status', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      provider: profile.provider,
      model: job.model || profile.selectedModel,
      requestId: job.requestId,
    }),
  })
  const body = await response.json().catch(() => ({})) as Partial<MediaGenerationResult> & { error?: { message?: string }; message?: string }
  if (!response.ok) {
    throw new Error(errorDetail(body, `Video status request failed (${response.status})`))
  }
  return {
    mode: 'video_generation',
    model: job.model || profile.selectedModel,
    text: body.text || '',
    attachments: Array.isArray(body.attachments) ? body.attachments : [],
    pendingJob: body.pendingJob,
    upstreamStatus: body.upstreamStatus,
    fallbackUsed: body.fallbackUsed,
  }
}


export async function downloadVideo(profile: ByokProfile, requestId: string, signal: AbortSignal) {
  if (!['openai', 'openrouter'].includes(profile.provider) || !profile.apiKey) throw new Error('Unlock the original provider profile to load this video.')
  const response = await fetch('/api/media/status', {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: profile.provider, baseUrl: profile.baseUrl, apiKey: profile.apiKey,
      requestId, model: profile.selectedModel, content: true }),
  })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('video/mp4')) {
    throw new Error('Video download failed. Check the original account and whether the file is still available.')
  }
  return response.blob()
}
