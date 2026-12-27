/**
 * DSH LLM adapter for MiniMax Code accounts.
 *
 * One adapter instance owns one provider route. It advertises the MiniMax
 * catalog (the desktop app's cloud config when reachable, the static table
 * otherwise) and streams `/messages` requests to the region's agent endpoint
 * with the OAuth access token read (and refreshed) by the credential store.
 */

import { LlmAdapter, LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm'
import {
  DEFAULT_MAX_TOKENS,
  REASONING_EFFORTS,
  defaultModelDefinition,
} from './catalog.js'
import { buildRequest, httpFailure, parseSse, translateStream } from './anthropic.js'
import { credentialLabel } from './credentials.js'

/** HTTP statuses that describe one account's state, so another account may succeed. */
const ACCOUNT_SCOPED_STATUS = new Set([401, 402, 403, 429])

const UPGRADE_BADGE = Object.freeze({
  text: Object.freeze({ en: 'Upgrade', zh: '需升级' }),
  tone: 'warning',
})

export class MiniMaxAdapter extends LlmAdapter {
  /**
   * @param {object} options
   * @param {string} options.provider - route key (e.g. `minimax`).
   * @param {string} options.displayName - selector label.
   * @param {string} options.baseURL - Anthropic-compatible API root (no trailing slash).
   * @param {import('./credentials.js').MiniMaxCredentialStore} options.store
   * @param {import('./catalog.js').MiniMaxCatalog} [options.catalog]
   * @param {() => Record<string, string> | undefined} [options.modelAccess] - synchronous snapshot of per-model access states (`available` / `upgrade`) for selector badges.
   * @param {() => ({ readImage(ref: object, signal?: AbortSignal): Promise<{ data: Uint8Array, ref: { mediaType?: string } }> } | undefined)} [options.resolveAttachments]
   * @param {(message: string, ...rest: unknown[]) => void} [options.warn]
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ provider, displayName, baseURL, store, catalog, modelAccess, resolveAttachments, warn = () => {}, fetchImpl = fetch }) {
    super()
    this.route = provider
    this.displayName = displayName
    this.baseURL = baseURL
    this.store = store
    this.catalog = catalog
    this.modelAccess = modelAccess
    this.resolveAttachments = resolveAttachments
    this.warn = warn
    this.fetchImpl = fetchImpl
    this.endpoint = `${baseURL}/messages`
  }

  providerInfo(provider) {
    return { id: provider, name: this.displayName }
  }

  models() {
    return this.catalog === undefined ? [] : this.catalog.list()
  }

  async listModels(provider) {
    // Advertise the group only while a MiniMax account actually exists, so an
    // unauthenticated profile does not show models whose every call would fail.
    if (!(await this.store.hasAccounts())) return []
    let access = {}
    try {
      access = this.modelAccess?.() ?? {}
    } catch { /* badges are best effort */ }
    const models = this.models()
    return models.map((model) => {
      const badge = access[model.id] === 'upgrade' ? UPGRADE_BADGE : undefined
      return {
        provider,
        id: model.id,
        name: model.name,
        inputModalities: [...model.inputModalities],
        ...(badge === undefined ? {} : { badge: { text: { ...badge.text }, tone: badge.tone } }),
      }
    })
  }

  async resolveModel(provider, model) {
    const definition = (this.catalog === undefined ? undefined : await this.catalog.resolve(model))
      ?? defaultModelDefinition(model)
    const info = {
      provider,
      id: model,
      name: definition.name,
      inputModalities: [...definition.inputModalities],
      context: { contextWindow: definition.contextWindow },
      defaultMaxTokens: definition.maxTokens ?? DEFAULT_MAX_TOKENS,
    }
    if (definition.reasoning !== false && definition.efforts.length > 0) {
      info.reasoning = {
        efforts: definition.efforts.map(effort => ({ ...effort })),
        ...(definition.defaultEffort === undefined ? {} : { defaultEffort: definition.defaultEffort }),
      }
    }
    return info
  }

  stream(options) {
    return this.generate(options)
  }

  async *generate(options) {
    const signal = options.signal
    const model = (this.catalog === undefined ? undefined : await this.catalog.resolve(options.model))
      ?? defaultModelDefinition(options.model)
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
          await this.markSuccess(credential)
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

        if (ACCOUNT_SCOPED_STATUS.has(response.status)) {
          // The failure belongs to this account, not to the request: remember
          // it so the next request starts from a usable account, then try the
          // next pool member.
          await this.markFailure(credential, failure)
          if (position + 1 < candidates.length) {
            this.warn(
              `dsh-connect-minimax: 账号 ${credentialLabel(credential)} 返回 HTTP ${response.status}`
              + `（${failure.code}），切换到下一个账号`,
            )
            movedOn = true
            break
          }
        }
        throw failure
      }
      if (!movedOn) break
    }

    throw lastFailure ?? new LlmError('dsh-connect-minimax: 没有可用的 MiniMax 账号', 'MISSING_CREDENTIAL')
  }

  async markFailure(credential, failure) {
    if (typeof this.store.recordFailure !== 'function' || typeof credential.id !== 'string') return
    try {
      await this.store.recordFailure(credential.id, failure)
    } catch (error) {
      this.warn('dsh-connect-minimax: 记录账号失败状态时出错', error)
    }
  }

  async markSuccess(credential) {
    if (typeof this.store.recordSuccess !== 'function' || typeof credential.id !== 'string') return
    try {
      await this.store.recordSuccess(credential.id)
    } catch (error) {
      this.warn('dsh-connect-minimax: 清除账号失败状态时出错', error)
    }
  }

  /**
   * One tiny real request against one pool account, to see whether that
   * account can serve the model right now. Used by the batch "test" action in
   * the settings card. Account-scoped failures are recorded as observations so
   * the next request starts from a usable account; a 400 (bad request) is not
   * an account problem and leaves the observation untouched.
   * @param {string} accountId - pool account id.
   * @param {string} [modelId] - model to probe; defaults to a light model.
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ ok: boolean, model: string, latencyMs: number, error?: string, code?: string }>}
   */
  async testAccount(accountId, modelId, signal) {
    const model = modelId !== undefined && modelId !== '' ? modelId : 'MiniMax-M3.1-Flash'
    const startedAt = Date.now()
    let credential
    try {
      credential = await this.store.credentialFor(accountId, signal)
    } catch (error) {
      return {
        ok: false,
        model,
        latencyMs: Date.now() - startedAt,
        error: error?.message ?? String(error),
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      }
    }
    const body = {
      model,
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
    }
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        signal,
        redirect: 'error',
        body: JSON.stringify(body),
        headers: {
          ...attributionHeaders(),
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'anthropic-version': '2023-06-01',
          authorization: `Bearer ${credential.accessToken}`,
        },
      })
      if (response.ok) {
        // Consume a little of the stream so the connection is not left open.
        try {
          const reader = response.body?.getReader?.()
          if (reader !== undefined) {
            await reader.read()
            await reader.cancel().catch(() => {})
          } else {
            await response.text().catch(() => '')
          }
        } catch { /* the 200 already answered the question */ }
        await this.markSuccess(credential)
        return { ok: true, model, latencyMs: Date.now() - startedAt }
      }
      const text = await response.text().catch(() => '')
      const failure = httpFailure(response.status, text, response.headers)
      if (ACCOUNT_SCOPED_STATUS.has(response.status)) await this.markFailure(credential, failure)
      return {
        ok: false,
        model,
        latencyMs: Date.now() - startedAt,
        error: failure.message,
        ...(typeof failure.code === 'string' ? { code: failure.code } : {}),
      }
    } catch (error) {
      return {
        ok: false,
        model,
        latencyMs: Date.now() - startedAt,
        error: error?.message ?? String(error),
        code: 'TRANSPORT',
      }
    }
  }
}
