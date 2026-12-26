/**
 * MiniMax (mcode) wire protocol: Anthropic Messages.
 *
 * The MiniMax Code desktop app talks to
 * `https://agent.minimaxi.com/mavis/api/v1/llm/v1` with an Anthropic-style
 * `/messages` endpoint. The desktop shell injects
 * `Authorization: Bearer <mcode access token>`; the request and response bodies
 * are ordinary Anthropic Messages JSON / SSE.
 *
 * This module translates DSH's canonical request into that body, decodes the
 * SSE stream back into DSH chunks, and classifies provider failures.
 */

import { LlmError } from '@deepseek-ai/dsh-llm'
import { EFFORT_BUDGETS } from './catalog.js'

const SYSTEM_JOIN = '\n\n'
const TOOL_RESULT = 'tool_result'

/* ------------------------------------------------------------------ */
/* Request serialization                                               */
/* ------------------------------------------------------------------ */

/**
 * Collect the effective system prompt: one-shot `options.system` plus every
 * system/developer message text, in message order. Tool update markers are
 * deliberately ignored because the full current tool list is always sent.
 * @param {{ system?: string, messages?: readonly object[] }} options
 * @returns {string}
 */
export function collectSystem(options) {
  const parts = []
  if (typeof options.system === 'string' && options.system !== '') parts.push(options.system)
  for (const message of options.messages ?? []) {
    if (message.role !== 'system' && message.role !== 'developer') continue
    for (const block of message.content ?? []) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text)
    }
  }
  return parts.join(SYSTEM_JOIN)
}

function toolInput(argumentsText) {
  if (typeof argumentsText !== 'string' || argumentsText.trim() === '') return {}
  try {
    const parsed = JSON.parse(argumentsText)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function mergeInto(messages, role, blocks) {
  if (blocks.length === 0) return
  const last = messages[messages.length - 1]
  if (last === undefined || last.role !== role) {
    messages.push({ role, content: [...blocks] })
    return
  }
  // Anthropic expects tool_result blocks at the front of the user turn.
  const isToolResult = block => block.type === TOOL_RESULT
  last.content = [
    ...last.content.filter(isToolResult),
    ...blocks.filter(isToolResult),
    ...last.content.filter(block => !isToolResult(block)),
    ...blocks.filter(block => !isToolResult(block)),
  ]
}

async function translateImage(block, resolveImage) {
  if (block.offloaded === true) return undefined
  const image = await resolveImage(block)
  if (!image) return undefined
  return {
    type: 'image',
    source: { type: 'base64', media_type: image.mediaType, data: image.data },
  }
}

/**
 * Translate DSH messages into Anthropic `messages`.
 * - reasoning blocks are not replayed to the model;
 * - `tool-call` becomes `tool_use` and a `tool` message becomes `tool_result`;
 * - consecutive messages of the same role are merged.
 * @param {{ messages?: readonly object[] }} options
 * @param {(block: object) => Promise<{ mediaType: string, data: string } | undefined>} resolveImage
 * @returns {Promise<Array<{ role: 'user' | 'assistant', content: object[] }>>}
 */
export async function translateMessages(options, resolveImage) {
  const messages = []
  for (const message of options.messages ?? []) {
    if (message.role === 'system' || message.role === 'developer') continue
    if (message.role === 'user') {
      const blocks = []
      for (const block of message.content ?? []) {
        if (block.type === 'text') {
          if (typeof block.text === 'string' && block.text !== '') blocks.push({ type: 'text', text: block.text })
        } else if (block.type === 'image') {
          const image = await translateImage(block, resolveImage)
          if (image) blocks.push(image)
        }
      }
      mergeInto(messages, 'user', blocks)
    } else if (message.role === 'assistant') {
      const blocks = []
      for (const block of message.content ?? []) {
        if (block.type === 'text') {
          if (typeof block.text === 'string' && block.text !== '') blocks.push({ type: 'text', text: block.text })
        } else if (block.type === 'tool-call') {
          blocks.push({ type: 'tool_use', id: String(block.id), name: String(block.name), input: toolInput(block.arguments) })
        }
        // reasoning / thinking history is intentionally not sent back
      }
      mergeInto(messages, 'assistant', blocks)
    } else if (message.role === 'tool') {
      const toolUseId = String(message.toolCallId ?? message.source?.callId ?? '')
      if (toolUseId === '') continue
      const content = []
      for (const block of message.content ?? []) {
        if (block.type === 'text') {
          if (typeof block.text === 'string' && block.text !== '') content.push({ type: 'text', text: block.text })
        } else if (block.type === 'image') {
          const image = await translateImage(block, resolveImage)
          if (image) content.push(image)
        }
      }
      mergeInto(messages, 'user', [{
        type: TOOL_RESULT,
        tool_use_id: toolUseId,
        content: content.length === 0 ? [{ type: 'text', text: '(no output)' }] : content,
        ...(message.isError === true ? { is_error: true } : {}),
      }])
    }
  }
  return messages
}

/**
 * Build one Anthropic Messages request body for a MiniMax model.
 * @param {object} input
 * @param {object} input.options - DSH GenerateOptions.
 * @param {{ reasoning?: boolean, maxTokens?: number } | undefined} input.model - catalog entry.
 * @param {(block: object) => Promise<{ mediaType: string, data: string } | undefined>} input.resolveImage
 * @returns {Promise<Record<string, unknown>>}
 */
export async function buildRequest({ options, model, resolveImage }) {
  const messages = await translateMessages(options, resolveImage)
  if (messages.length === 0) {
    throw new LlmError('dsh-connect-minimax: 请求里没有可发送的消息内容', 'INVALID_REQUEST')
  }
  const maxTokens = Number.isInteger(options.maxTokens) && options.maxTokens > 0
    ? options.maxTokens
    : (model?.maxTokens ?? 64000)
  const body = {
    model: options.model,
    max_tokens: maxTokens,
    messages,
    stream: true,
  }
  const system = collectSystem(options)
  if (system !== '') body.system = system
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map((tool) => ({
      name: String(tool.name),
      description: typeof tool.description === 'string' ? tool.description : '',
      input_schema: tool.parameters !== null && typeof tool.parameters === 'object' && !Array.isArray(tool.parameters)
        ? tool.parameters
        : { type: 'object', properties: {} },
    }))
  }
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop_sequences = options.stop

  const effort = typeof options.reasoningEffort === 'string' ? options.reasoningEffort : undefined
  const budget = model?.reasoning === false || effort === undefined ? undefined : EFFORT_BUDGETS[effort]
  if (budget !== undefined) {
    // thinking.budget_tokens must leave room for the answer.
    const clamped = Math.min(budget, maxTokens - 1024)
    if (clamped >= 1024) body.thinking = { type: 'enabled', budget_tokens: clamped }
  }
  if (body.thinking === undefined && Number.isFinite(options.temperature)) {
    body.temperature = options.temperature
  }
  return body
}

/* ------------------------------------------------------------------ */
/* Failure classification                                              */
/* ------------------------------------------------------------------ */

/**
 * Parse an error response body into `{ type?, message }` without assuming one
 * provider error envelope.
 * @param {string} text
 * @returns {{ type?: string, message: string }}
 */
export function parseErrorBody(text) {
  const fallback = text.length > 500 ? `${text.slice(0, 500)}…` : text
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return { message: fallback || 'empty error body' }
  }
  if (raw === null || typeof raw !== 'object') {
    return { message: String(raw) }
  }
  const error = raw.error
  if (typeof error === 'string') {
    return {
      ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
      message: error,
    }
  }
  if (error !== null && typeof error === 'object') {
    return {
      ...(typeof error.type === 'string' ? { type: error.type } : {}),
      message: typeof error.message === 'string'
        ? error.message
        : (typeof error.code === 'string' ? error.code : JSON.stringify(error).slice(0, 500)),
    }
  }
  if (typeof raw.message === 'string') {
    return {
      ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
      message: raw.message,
    }
  }
  const code = raw.errorCode ?? raw.error_code
  const reason = raw.errorReason ?? raw.error_msg ?? raw.error_msg
  if (code !== undefined || reason !== undefined) {
    return {
      ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
      message: [code, reason].filter(value => value !== undefined).join(' '),
    }
  }
  return { message: fallback || 'empty error body' }
}

/**
 * Map an HTTP status / provider error type / message to a DSH failure code.
 * @param {{ status?: number, type?: string, message?: string }} failure
 * @returns {string}
 */
export function failureCode({ status, type, message }) {
  const kind = typeof type === 'string' ? type.toLowerCase() : ''
  const detail = typeof message === 'string' ? message : ''
  if (status === 401 || status === 403 || kind.includes('authentication') || kind.includes('permission')) return 'AUTH'
  if (status === 429 || kind.includes('rate_limit')) return 'RATE_LIMIT'
  if (status === 402 || kind.includes('insufficient_quota')) return 'QUOTA'
  if (/insufficient[\s_-]*(?:quota|balance|credits?)|余额不足|额度不足/i.test(detail)) return 'QUOTA'
  if (/context[\s_-]*(?:length|window)|maximum context|prompt is too long|too many tokens|input is too long|上下文.{0,6}(?:超|过长)/i.test(detail)) {
    return 'CONTEXT_WINDOW_EXCEEDED'
  }
  if (kind.includes('overloaded')) return 'SERVER'
  if (status !== undefined && status >= 500) return 'SERVER'
  if (status === 400 || kind === 'invalid_request_error') return 'INVALID_REQUEST'
  if (kind === 'api_error') return 'SERVER'
  if (status !== undefined) return `HTTP_${status}`
  return 'SERVER'
}

function parseRetryAfter(headers) {
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : null
  if (raw === null || raw === undefined) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 24 * 60 * 60 * 1000)
  const date = Date.parse(raw)
  if (Number.isFinite(date)) {
    const delay = date - Date.now()
    if (delay > 0) return Math.min(delay, 24 * 60 * 60 * 1000)
  }
  return undefined
}

/**
 * Build the LlmError for a non-2xx response.
 * @param {number} status
 * @param {string} text
 * @param {Headers} [headers]
 * @returns {LlmError}
 */
export function httpFailure(status, text, headers) {
  const { type, message } = parseErrorBody(text)
  const code = failureCode({ status, type, message })
  const retryAfterMs = parseRetryAfter(headers)
  return new LlmError(
    `MiniMax 请求失败（HTTP ${status}，${code}）：${message}`,
    code,
    {
      status,
      ...(retryAfterMs === undefined ? {} : { providerRetryAfterMs: retryAfterMs }),
    },
  )
}

/* ------------------------------------------------------------------ */
/* SSE parsing and chunk translation                                   */
/* ------------------------------------------------------------------ */

function decodeEvent(payload) {
  let raw
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new LlmError('MiniMax SSE 帧包含非法 JSON', 'MALFORMED_RESPONSE')
  }
  if (raw === null || typeof raw !== 'object') {
    throw new LlmError('MiniMax SSE 帧不是对象', 'MALFORMED_RESPONSE')
  }
  if (raw.type === 'error') {
    const { type, message } = parseErrorBody(JSON.stringify(raw))
    const code = failureCode({ type, message })
    throw new LlmError(`MiniMax 流内错误（${code}）：${message}`, code)
  }
  return raw
}

/**
 * Decode SSE frames into JSON event objects.
 * @param {AsyncIterable<Uint8Array>} body - provider response bytes.
 * @returns {AsyncGenerator<Record<string, unknown>>}
 */
export async function* parseSse(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  let data = []

  const consumeLine = (line) => {
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (line === '') {
      if (data.length === 0) return undefined
      const payload = data.join('\n')
      data = []
      return decodeEvent(payload)
    }
    if (line.startsWith(':')) return undefined
    if (line.startsWith('data:')) {
      let value = line.slice(5)
      if (value.startsWith(' ')) value = value.slice(1)
      data.push(value)
    }
    return undefined
  }

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline === -1) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      const event = consumeLine(line)
      if (event !== undefined) yield event
    }
  }
  buffer += decoder.decode()
  if (buffer !== '') {
    const event = consumeLine(buffer)
    if (event !== undefined) yield event
  }
  if (data.length > 0) {
    const payload = data.join('\n')
    data = []
    yield decodeEvent(payload)
  }
}

function updateUsage(usage, raw) {
  if (raw === null || typeof raw !== 'object') return
  const keys = {
    input_tokens: 'inputTokens',
    output_tokens: 'outputTokens',
    cache_read_input_tokens: 'cacheReadTokens',
    cache_creation_input_tokens: 'cacheWriteTokens',
  }
  for (const [wire, local] of Object.entries(keys)) {
    const value = raw[wire]
    if (Number.isSafeInteger(value) && value >= 0) usage[local] = value
  }
  const thinking = raw.output_tokens_details?.thinking_tokens ?? raw.reasoning_tokens
  if (Number.isSafeInteger(thinking) && thinking >= 0) usage.reasoningTokens = thinking
}

function finishReason(raw) {
  switch (raw) {
    case 'end_turn':
    case 'stop_sequence':
    case 'pause_turn':
    case 'refusal':
      return { kind: 'stop' }
    case 'tool_use':
      return { kind: 'tool-calls' }
    case 'max_tokens':
    case 'model_context_window_exceeded':
    case 'context_window_exceeded':
      return { kind: 'max-tokens' }
    default:
      return { kind: 'stop' }
  }
}

function requiredString(value, field) {
  if (typeof value !== 'string') {
    throw new LlmError(`MiniMax 响应字段 ${field} 不是字符串`, 'MALFORMED_RESPONSE')
  }
  return value
}

/**
 * Translate decoded MiniMax/Anthropic SSE events into DSH stream chunks.
 * @param {AsyncIterable<Record<string, unknown>>} events
 * @returns {AsyncGenerator<import('@deepseek-ai/dsh-llm').StreamChunk>}
 */
export async function* translateStream(events) {
  /** @type {Map<number, { index: number, content: any, closed: boolean, json: string, ignored?: true }>} */
  const blocks = new Map()
  const usage = { inputTokens: 0, outputTokens: 0 }
  let started = false
  let reason

  for await (const event of events) {
    const type = event.type
    if (type === 'message_start') {
      if (started) throw new LlmError('MiniMax 流出现重复的 message_start', 'MALFORMED_RESPONSE')
      updateUsage(usage, event.message?.usage)
      started = true
      continue
    }
    if (type === 'ping') continue
    if (type === 'content_block_start') {
      if (!started) throw new LlmError('MiniMax 事件早于 message_start', 'MALFORMED_RESPONSE')
      const wireIndex = event.index
      if (!Number.isSafeInteger(wireIndex) || wireIndex < 0) {
        throw new LlmError('MiniMax 流块索引非法', 'MALFORMED_RESPONSE')
      }
      if (blocks.has(wireIndex)) throw new LlmError('MiniMax 流重复的块索引', 'MALFORMED_RESPONSE')
      const native = event.content_block
      if (native === null || typeof native !== 'object') {
        throw new LlmError('MiniMax 流缺少 content_block', 'MALFORMED_RESPONSE')
      }
      if (native.type === 'text') {
        const initial = typeof native.text === 'string' ? native.text : ''
        const block = { index: blocks.size, content: { type: 'text', text: initial }, closed: false, json: '' }
        blocks.set(wireIndex, block)
        yield { type: 'block-start', index: block.index, blockType: 'text' }
        if (initial !== '') yield { type: 'text-delta', index: block.index, text: initial }
      } else if (native.type === 'thinking') {
        const initial = typeof native.thinking === 'string' ? native.thinking : ''
        const block = { index: blocks.size, content: { type: 'reasoning', text: initial }, closed: false, json: '' }
        blocks.set(wireIndex, block)
        yield { type: 'block-start', index: block.index, blockType: 'reasoning' }
        if (initial !== '') yield { type: 'reasoning-delta', index: block.index, text: initial }
      } else if (native.type === 'tool_use') {
        const id = requiredString(native.id, 'tool_use.id')
        const name = requiredString(native.name, 'tool_use.name')
        const input = native.input !== null && typeof native.input === 'object' ? native.input : {}
        const block = {
          index: blocks.size,
          content: { type: 'tool-call', id, name, arguments: JSON.stringify(input) },
          closed: false,
          json: '',
        }
        blocks.set(wireIndex, block)
        yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: block.index, id, name, argumentsDelta: '' }
      } else {
        // redacted_thinking or a newer block type: keep the index reserved but
        // do not surface it.
        blocks.set(wireIndex, { index: -1, content: undefined, closed: true, json: '', ignored: true })
      }
      continue
    }
    if (type === 'content_block_delta' || type === 'content_block_stop') {
      const wireIndex = event.index
      const block = Number.isSafeInteger(wireIndex) ? blocks.get(wireIndex) : undefined
      if (block === undefined) throw new LlmError('MiniMax 流的 delta/stop 指向未知块', 'MALFORMED_RESPONSE')
      if (block.ignored === true) continue
      if (block.closed) throw new LlmError('MiniMax 流的块已关闭', 'MALFORMED_RESPONSE')
      if (type === 'content_block_stop') {
        block.closed = true
        if (block.content.type === 'tool-call' && block.json !== '') block.content.arguments = block.json
        yield { type: 'block-end', index: block.index, block: structuredClone(block.content) }
        continue
      }
      const delta = event.delta
      if (delta === null || typeof delta !== 'object') continue
      if (delta.type === 'text_delta' && block.content.type === 'text') {
        const text = typeof delta.text === 'string' ? delta.text : ''
        if (text !== '') {
          block.content.text += text
          yield { type: 'text-delta', index: block.index, text }
        }
      } else if (delta.type === 'thinking_delta' && block.content.type === 'reasoning') {
        const text = typeof delta.thinking === 'string' ? delta.thinking : ''
        if (text !== '') {
          block.content.text += text
          yield { type: 'reasoning-delta', index: block.index, text }
        }
      } else if (delta.type === 'input_json_delta' && block.content.type === 'tool-call') {
        const argumentsDelta = typeof delta.partial_json === 'string' ? delta.partial_json : ''
        block.json += argumentsDelta
        yield { type: 'tool-call-delta', index: block.index, id: block.content.id, argumentsDelta }
      }
      // signature_delta and unknown deltas are ignored on purpose
      continue
    }
    if (type === 'message_delta') {
      const delta = event.delta
      if (delta !== null && typeof delta === 'object' && delta.stop_reason !== null && delta.stop_reason !== undefined) {
        reason = finishReason(delta.stop_reason)
      }
      if (event.usage !== undefined) updateUsage(usage, event.usage)
      continue
    }
    if (type === 'message_stop') {
      if (!started) throw new LlmError('MiniMax 流在 message_start 之前结束', 'MALFORMED_RESPONSE')
      // Be forgiving about a server that omits a final content_block_stop:
      // close any open block in wire order before settling.
      for (const block of blocks.values()) {
        if (block.ignored === true) continue
        if (!block.closed) {
          block.closed = true
          if (block.content.type === 'tool-call' && block.json !== '') block.content.arguments = block.json
          yield { type: 'block-end', index: block.index, block: structuredClone(block.content) }
        }
      }
      const settled = reason ?? { kind: 'stop' }
      if (blocks.size === 0 && (settled.kind === 'stop' || settled.kind === 'max-tokens')) {
        throw new LlmError('MiniMax 返回了空响应', 'EMPTY_RESPONSE')
      }
      if (settled.kind !== 'max-tokens') {
        for (const block of blocks.values()) {
          if (block.ignored === true || block.content.type !== 'tool-call') continue
          try {
            const parsed = JSON.parse(block.content.arguments)
            if (parsed === null || typeof parsed !== 'object') throw new Error('not an object')
          } catch (error) {
            throw new LlmError('MiniMax 返回的工具参数不是合法 JSON', 'MALFORMED_RESPONSE', { cause: error })
          }
        }
      }
      usage.totalTokens = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: settled }
      return
    }
    // Unknown event types (keep-alive and future additions) are ignored.
  }
  throw new LlmError('MiniMax 流在 message_stop 之前结束', 'STREAM_CLOSED')
}
