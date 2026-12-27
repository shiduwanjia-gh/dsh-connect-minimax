/**
 * MiniMax model catalog.
 *
 * The agent route does not serve `GET /llm/v1/models` (it answers 503
 * `direct_route_not_configured`), so the catalog has two layers:
 *
 *   - a static table that mirrors the MiniMax Code desktop app's bundled
 *     `MINIMAX_MODELS`, always available offline;
 *   - the desktop app's own `GET /minimax-cloud/api/v1/config` payload, which
 *     lists the models the account may pick, their context limit, thinking
 *     mode and effort options.
 *
 * `MiniMaxCatalog` serves the cloud table while it is fresh, refreshes it in
 * the background after the TTL, and falls back to the static table whenever
 * the cloud call fails.
 */

/** Thinking budgets sent as Anthropic `thinking.budget_tokens` per effort id. */
export const EFFORT_BUDGETS = Object.freeze({
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
  max: 65536,
})

const EFFORT_NAMES = Object.freeze({
  default: 'Default',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
})

/**
 * Selectable reasoning efforts. `default` is the provider's own default and
 * sends no `thinking` field at all.
 */
export const REASONING_EFFORTS = Object.freeze([
  { id: 'default', name: 'Default' },
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'Extra high' },
  { id: 'max', name: 'Max' },
])

export const DEFAULT_CONTEXT_WINDOW = 512000
export const DEFAULT_MAX_TOKENS = 128000

const ALL_EFFORTS = REASONING_EFFORTS.map(effort => ({ ...effort }))

function staticModel(id, name, contextWindow, efforts) {
  return Object.freeze({
    id,
    name,
    contextWindow,
    maxTokens: DEFAULT_MAX_TOKENS,
    inputModalities: Object.freeze(['text', 'image']),
    reasoning: efforts.length > 0,
    efforts: Object.freeze(efforts.map(effort => Object.freeze({ ...effort }))),
    defaultEffort: efforts.some(effort => effort.id === 'default') ? 'default' : undefined,
  })
}

/**
 * Models offered by the MiniMax Code plan, in the desktop app's own order.
 * `MiniMax-M3` is switchable without effort levels, so it has no effort list.
 */
export const MINIMAX_MODELS = Object.freeze([
  staticModel('MiniMax-M4', 'MiniMax M4', 400000, ALL_EFFORTS),
  staticModel('DeepSeek-Flash', 'DeepSeek Flash', 400000, ALL_EFFORTS),
  staticModel('MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 512000, ALL_EFFORTS),
  staticModel('MiniMax-M3', 'MiniMax M3', 512000, []),
])

/**
 * Find one entry in the static table.
 * @param {string} id - exact model id.
 * @returns {(typeof MINIMAX_MODELS)[number] | undefined}
 */
export function modelDefinition(id) {
  return MINIMAX_MODELS.find(model => model.id === id)
}

/**
 * Definition for a model id the catalog does not know (for example a model
 * typed in by hand). Keeps the provider's default capabilities.
 * @param {string} id
 */
export function defaultModelDefinition(id) {
  return {
    id,
    name: id,
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
    inputModalities: ['text', 'image'],
    reasoning: true,
    efforts: ALL_EFFORTS.map(effort => ({ ...effort })),
    defaultEffort: 'default',
  }
}

function malformed(detail) {
  return new Error(`invalid MiniMax model config: ${detail}`)
}

function normalizeEfforts(raw) {
  if (!Array.isArray(raw)) return []
  const ids = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (id === '' || ids.includes(id)) continue
    // Only efforts this client has a thinking budget for can be offered.
    if (id !== 'default' && !Object.hasOwn(EFFORT_BUDGETS, id)) continue
    ids.push(id)
  }
  ids.sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : 0))
  return ids.map(id => ({ id, name: EFFORT_NAMES[id] ?? id }))
}

function displayNameOf(rawName, id) {
  const name = typeof rawName === 'string' ? rawName.trim() : ''
  if (name !== '') return name
  return modelDefinition(id)?.name ?? id
}

/**
 * Normalize the `models` array of the desktop app's cloud config payload.
 * @param {unknown} json - parsed response body of `GET /minimax-cloud/api/v1/config`.
 * @returns {Array<{ id: string, name: string, contextWindow: number, maxTokens: number, inputModalities: string[], reasoning: boolean, efforts: Array<{ id: string, name: string }>, defaultEffort?: string, thinkingMode?: string }>}
 */
export function parseModelConfig(json) {
  if (json === null || typeof json !== 'object') throw malformed('response is not an object')
  const rawModels = /** @type {Record<string, unknown>} */ (json).models
  if (!Array.isArray(rawModels)) throw malformed('missing models')
  const models = []
  const seen = new Set()
  for (const raw of rawModels) {
    if (raw === null || typeof raw !== 'object') continue
    const value = /** @type {Record<string, any>} */ (raw)
    const id = typeof value.model_id === 'string' ? value.model_id.trim() : ''
    if (id === '' || seen.has(id)) continue
    if (typeof value.provider_id === 'string' && value.provider_id !== '' && value.provider_id !== 'minimax') continue
    seen.add(id)

    const base = modelDefinition(id)
    const contextWindow = Number.isInteger(value.context_limit) && value.context_limit > 0
      ? value.context_limit
      : (base?.contextWindow ?? DEFAULT_CONTEXT_WINDOW)
    const efforts = normalizeEfforts(value.effort_options)
    const forcedOn = value.thinking_config !== null
      && typeof value.thinking_config === 'object'
      && value.thinking_config.mode === 'forced_on'
    const effectiveEfforts = efforts.length > 0
      ? efforts
      : forcedOn ? ALL_EFFORTS.map(effort => ({ ...effort })) : []
    const requestedDefault = typeof value.default_effort === 'string' ? value.default_effort.trim() : ''
    const defaultEffort = effectiveEfforts.some(effort => effort.id === requestedDefault)
      ? requestedDefault
      : effectiveEfforts.some(effort => effort.id === 'default')
        ? 'default'
        : effectiveEfforts[0]?.id

    models.push({
      id,
      name: displayNameOf(value.display_name, id),
      contextWindow,
      maxTokens: base?.maxTokens ?? DEFAULT_MAX_TOKENS,
      inputModalities: [...(base?.inputModalities ?? ['text', 'image'])],
      reasoning: effectiveEfforts.length > 0,
      efforts: effectiveEfforts,
      ...(defaultEffort === undefined ? {} : { defaultEffort }),
      ...(typeof value.thinking_config?.mode === 'string' ? { thinkingMode: value.thinking_config.mode } : {}),
    })
  }
  if (models.length === 0) throw malformed('no usable models')
  return models
}

/**
 * Cached view of the model catalog with a static fallback.
 *
 * `list()` never waits on the network: it returns the cloud table when it has
 * one, the static table otherwise, and refreshes behind the scenes once the TTL
 * has passed. When a refresh changes the table, `onChanged` fires so the host
 * can announce `llm/models-updated`. `resolve(id)` awaits one refresh only for
 * an id the current table does not know.
 */
export class MiniMaxCatalog {
  /**
   * @param {object} options
   * @param {(signal: AbortSignal) => Promise<Array<object>>} options.fetchModels
   * @param {number} [options.ttlMs]
   * @param {number} [options.failureTtlMs]
   * @param {number} [options.timeoutMs]
   * @param {() => number} [options.now]
   * @param {(message: string, ...rest: unknown[]) => void} [options.warn]
   * @param {(source: 'static' | 'cloud') => void} [options.onChanged]
   */
  constructor({
    fetchModels,
    ttlMs = 10 * 60_000,
    failureTtlMs = 60_000,
    timeoutMs = 8_000,
    now = () => Date.now(),
    warn = () => {},
    onChanged = () => {},
  }) {
    this.fetchModels = fetchModels
    this.ttlMs = ttlMs
    this.failureTtlMs = failureTtlMs
    this.timeoutMs = timeoutMs
    this.now = now
    this.warn = warn
    this.onChanged = onChanged
    this.cloudModels = undefined
    this.fetchedAtMs = 0
    this.failedAtMs = 0
    this.lastError = undefined
    this.inflight = undefined
  }

  /**
   * Token-free description of the table currently in use.
   */
  snapshot() {
    return {
      models: this.cloudModels ?? MINIMAX_MODELS,
      source: this.cloudModels === undefined ? 'static' : 'cloud',
      fetchedAtMs: this.fetchedAtMs,
      ...(this.lastError === undefined ? {} : { error: this.lastError }),
    }
  }

  /** Start a background refresh when the cached table is stale or absent. */
  maybeRefresh() {
    const now = this.now()
    if (this.inflight !== undefined) return
    if (this.cloudModels !== undefined && now - this.fetchedAtMs < this.ttlMs) return
    if (this.failedAtMs !== 0 && now - this.failedAtMs < this.failureTtlMs) return
    void this.refresh().catch(() => {})
  }

  /**
   * Models to advertise right now. Never waits on the network.
   * @returns {readonly object[]}
   */
  list() {
    this.maybeRefresh()
    return this.cloudModels ?? MINIMAX_MODELS
  }

  /**
   * Force a cloud refresh. Concurrent callers share one request.
   * @returns {Promise<Array<object>>}
   */
  refresh() {
    if (this.inflight !== undefined) return this.inflight
    const task = (async () => {
      const signal = AbortSignal.timeout(this.timeoutMs)
      try {
        const models = await this.fetchModels(signal)
        if (!Array.isArray(models) || models.length === 0) throw malformed('empty model list')
        const before = this.cloudModels === undefined ? '' : JSON.stringify(this.cloudModels)
        const wasStatic = this.cloudModels === undefined
        this.cloudModels = models
        this.fetchedAtMs = this.now()
        this.failedAtMs = 0
        this.lastError = undefined
        if (wasStatic || before !== JSON.stringify(models)) {
          try { this.onChanged(this.snapshot().source) } catch { /* notification is best effort */ }
        }
        return models
      } catch (error) {
        this.failedAtMs = this.now()
        this.lastError = error?.message ?? String(error)
        this.warn('dsh-connect-minimax: 读取云端模型目录失败，使用内置目录', error)
        throw error
      } finally {
        if (this.inflight === task) this.inflight = undefined
      }
    })()
    this.inflight = task
    return task
  }

  /**
   * Look up one model. Waits for one refresh only when the id is unknown to
   * the table in use (for example a model the cloud config added).
   * @param {string} id
   */
  async resolve(id) {
    let models = this.list()
    let found = models.find(model => model.id === id)
    if (found !== undefined) return found
    if (this.cloudModels === undefined || this.now() - this.fetchedAtMs >= this.ttlMs) {
      try {
        await this.refresh()
        models = this.list()
        found = models.find(model => model.id === id)
      } catch { /* fall through to the default definition */ }
    }
    return found
  }
}
