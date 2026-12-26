/**
 * DSH LLM adapter for MiniMax Code accounts.
 *
 * One adapter instance owns one provider route. It advertises the static
 * MiniMax catalog and streams `/messages` requests to the region's agent
 * endpoint with the OAuth access token read (and refreshed) by the credential
 * store.
 */

import { LlmAdapter, LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm'
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  MINIMAX_MODELS,
  REASONING_EFFORTS,
  modelDefinition,
} from './catalog.js'
import { buildRequest, httpFailure, parseSse, translateStream } from './anthropic.js'
import { accountLabel } from './credentials.js'

/** HTTP statuses that describe one account's state, so another account may succeed. */
const ACCOUNT_SCOPED_STATUS = new Set([401, 402, 403, 429])

export class MiniMaxAdapter extends LlmAdapter {
  /**
   * @param {object} options
   * @param {string} options.provider - route key (e.g. `minimax`).
   * @param {string} options.displayName - selector label.
   * @param {string} options.baseURL - Anthropic-compatible API root (no trailing slash).
   * @param {import('./credentials.js').MiniMaxCredentialStore} options.store
   * @param {() => ({ readImage(ref: object, signal?: AbortSignal): Promise<{ data: Uint8Array, ref: { mediaType?: string } }> } | undefined)} [options.resolveAttachments]
   * @param {(message: string, ...rest: unknown[]) => void} [options.warn]
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ provider, displayName, baseURL, store, resolveAttachments, warn = () => {}, fetchImpl = fetch }) {
    super()
    this.route = provider
    this.displayName = displayName
    this.baseURL = baseURL
    this.store = store
    this.resolveAttachments = resolveAttachments
    this.warn = warn
    this.fetchImpl = fetchImpl
    this.endpoint = `${baseURL}/messages`
  }

  providerInfo(provider) {
    return { id: provider, name: this.displayName }
  }

  async listModels(provider) {
    // Advertise the group only while a MiniMax account actually exists, so an
    // unauthenticated profile does not show models whose every call would fail.
    if (!(await this.store.hasAccounts())) return []
    return MINIMAX_MODELS.map(model => ({
      provider,
      id: model.id,
      name: model.name,
      inputModalities: [...model.inputModalities],
    }))
  }

  async resolveModel(provider, model) {
    const definition = modelDefinition(model)
    const info = {
      provider,
      id: model,
      name: definition?.name ?? model,
      ...(definition === undefined ? {} : { inputModalities: [...definition.inputModalities] }),
      context: { contextWindow: definition?.contextWindow ?? DEFAULT_CONTEXT_WINDOW },
      defaultMaxTokens: definition?.maxTokens ?? DEFAULT_MAX_TOKENS,
    }
    if (definition?.reasoning !== false) {
      info.reasoning = {
        efforts: REASONING_EFFORTS.map(effort => ({ ...effort })),
        defaultEffort: 'default',
      }
    }
    return info
  }

  stream(options) {
    return this.generate(options)
  }

  async *generate(options) {
    const signal = options.signal
    const model = modelDefinition(options.model)
    const resolveImage = async (block) => {
      const attachments = this.resolveAttachments?.()
      if (attachments === undefined) {
        throw new LlmError('dsh-connect-minimax: 请求包含图片，但当前组合没有挂载附件服务', 'UNSUPPORTED_CONTENT')
      }
      let stored
      try {
        stored = await attachments.readImage(block.attachment, signal)
      } catch (error) {
        throw new LlmError('dsh-connect-minimax: 读取请求图片失败', 'UNSUPPORTED_CONTENT', { cause: error })
      }
      const mediaType = block.attachment?.mediaType ?? stored.ref?.mediaType
      if (typeof mediaType !== 'string') {
        throw new LlmError('dsh-connect-minimax: 图片附件缺少 mediaType', 'UNSUPPORTED_CONTENT')
      }
      return { mediaType, data: Buffer.from(stored.data).toString('base64') }
    }

    const body = await buildRequest({ options, model, resolveImage })
    const payload = JSON.stringify(body)
    const candidates = await this.store.candidates(signal)
    let lastFailure

    for (let position = 0; position < candidates.length; position++) {
      let credential = candidates[position]
      let refreshed = false
      let movedOn = false

      for (;;) {
        let response
        try {
          response = await this.fetchImpl(this.endpoint, {
            method: 'POST',
            signal,
            redirect: 'error',
            body: payload,
            headers: {
              ...attributionHeaders(),
              'content-type': 'application/json',
              accept: 'text/event-stream',
              'anthropic-version': '2023-06-01',
              authorization: `Bearer ${credential.accessToken}`,
            },
          })
        } catch (error) {
          if (signal?.aborted) {
            throw new LlmError('dsh-connect-minimax: 请求已取消', 'ABORTED', { cause: error })
          }
          throw new LlmError(
            `dsh-connect-minimax: 请求 MiniMax 失败：${error?.message ?? error}`,
            'TRANSPORT',
            { cause: error },
          )
        }

        if (response.ok) {
          if (response.body === null) {
            throw new LlmError('dsh-connect-minimax: MiniMax 返回了空响应体', 'EMPTY_RESPONSE')
          }
          yield* translateStream(parseSse(response.body))
          return
        }

        const text = await response.text().catch(() => '')
        const failure = httpFailure(response.status, text, response.headers)
        lastFailure = failure

        // A stale-but-not-yet-expired access token: refresh this account once
        // and repeat the same request.
        if (response.status === 401 && !refreshed && credential.refreshToken !== '') {
          refreshed = true
          try {
            credential = await this.store.refresh(credential, signal)
            continue
          } catch (error) {
            lastFailure = error
          }
        }

        if (ACCOUNT_SCOPED_STATUS.has(response.status) && position + 1 < candidates.length) {
          this.warn(
            `dsh-connect-minimax: 账号 ${accountLabel(credential.key)} 返回 HTTP ${response.status}`
            + `（${failure.code}），切换到下一个账号`,
          )
          movedOn = true
          break
        }
        throw failure
      }
      if (!movedOn) break
    }

    throw lastFailure ?? new LlmError('dsh-connect-minimax: 没有可用的 MiniMax 账号', 'MISSING_CREDENTIAL')
  }
}
