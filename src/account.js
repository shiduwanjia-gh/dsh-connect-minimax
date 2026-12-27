/**
 * MiniMax account overview: credit balance and plan/model availability, using
 * the same cloud endpoints as the MiniMax Code desktop app:
 *
 *   GET  {cloudOrigin}/minimax-cloud/api/v1/credit/details
 *        -> { details: [{ credit_type, granted_amount, remaining_amount,
 *             consumed_amount, granted_at_ms, expire_at_ms }], total_count, base_resp }
 *   POST {cloudOrigin}/matrix/api/v1/commerce/get_membership_info   body {}
 *        -> { subscription_type, plan_name, expires_at, has_token_plan,
 *             op_credit_summary: { total_remaining_amount,
 *               purchased_remaining_amount, free_remaining_amount },
 *             model_display: { "minimax/<model>": { access_state, ... } }, base_resp }
 *
 * `credit_type`: 1 = purchased, 2 = free (check-in rewards). Amounts arrive as
 * decimal strings and are parsed to numbers here. Everything returned by this
 * module is token-free; account identity fields are never read.
 */

import { MiniMaxCloudClient } from './cloud.js'

const CREDIT_DETAILS_PATH = '/minimax-cloud/api/v1/credit/details'
const MEMBERSHIP_PATH = '/matrix/api/v1/commerce/get_membership_info'
const ACCESS_TTL_MS = 5 * 60_000
const ACCESS_FAILURE_TTL_MS = 60_000

export const CREDIT_TYPE = Object.freeze({ purchased: 1, free: 2 })

function toAmount(value) {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (text === '' || !/^-?\d+(?:\.\d+)?$/u.test(text)) return undefined
  const amount = Number(text)
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined
}

function round2(value) {
  return Math.round(value * 100) / 100
}

/**
 * Normalize the `credit/details` response.
 * @param {unknown} json
 * @param {number} [now]
 * @returns {{ items: Array<{ creditType: number, kind: 'purchased' | 'free', granted: number, remaining: number, consumed: number, grantedAtMs: number, expireAtMs: number, expired: boolean }>, totalRemaining: number, purchasedRemaining: number, freeRemaining: number, nextExpireAtMs?: number }}
 */
export function parseCreditDetails(json, now = Date.now()) {
  if (json === null || typeof json !== 'object') throw new Error('credit details: response is not an object')
  const details = /** @type {Record<string, any>} */ (json).details
  if (!Array.isArray(details)) throw new Error('credit details: missing details array')
  const items = []
  for (const raw of details) {
    if (raw === null || typeof raw !== 'object') continue
    const creditType = raw.credit_type
    if (creditType !== CREDIT_TYPE.purchased && creditType !== CREDIT_TYPE.free) continue
    const granted = toAmount(raw.granted_amount)
    const remaining = toAmount(raw.remaining_amount)
    const consumed = toAmount(raw.consumed_amount)
    const grantedAtMs = Number(raw.granted_at_ms)
    const expireAtMs = Number(raw.expire_at_ms)
    if (granted === undefined || remaining === undefined || consumed === undefined) continue
    if (!Number.isFinite(grantedAtMs) || !Number.isFinite(expireAtMs)) continue
    items.push({
      creditType,
      kind: creditType === CREDIT_TYPE.purchased ? 'purchased' : 'free',
      granted,
      remaining,
      consumed,
      grantedAtMs,
      expireAtMs,
      expired: expireAtMs > 0 && expireAtMs <= now,
    })
  }
  items.sort((a, b) => a.expireAtMs - b.expireAtMs)
  const active = items.filter(item => !item.expired && item.remaining > 0)
  const sum = (list, kind) => round2(list
    .filter(item => kind === undefined || item.kind === kind)
    .reduce((total, item) => total + item.remaining, 0))
  const nextExpireAtMs = active.find(item => item.expireAtMs > 0)?.expireAtMs
  return {
    items,
    totalRemaining: sum(active),
    purchasedRemaining: sum(active, 'purchased'),
    freeRemaining: sum(active, 'free'),
    ...(nextExpireAtMs === undefined ? {} : { nextExpireAtMs }),
  }
}

/**
 * Normalize the membership response (only the fields this plugin displays).
 * @param {unknown} json
 */
export function parseMembership(json) {
  if (json === null || typeof json !== 'object') throw new Error('membership: response is not an object')
  const value = /** @type {Record<string, any>} */ (json)
  const summary = value.op_credit_summary !== null && typeof value.op_credit_summary === 'object'
    ? value.op_credit_summary
    : {}
  const total = toAmount(summary.total_remaining_amount)
  const purchased = toAmount(summary.purchased_remaining_amount ?? summary.purchased_credit)
  const free = toAmount(summary.free_remaining_amount ?? summary.free_credit)
  const expiresAtMs = Number(value.expires_at)
  const modelAccess = {}
  if (value.model_display !== null && typeof value.model_display === 'object' && !Array.isArray(value.model_display)) {
    for (const [key, display] of Object.entries(value.model_display)) {
      if (display === null || typeof display !== 'object') continue
      const state = typeof display.access_state === 'string' ? display.access_state : ''
      if (state === '') continue
      const modelId = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key
      if (modelId !== '') modelAccess[modelId] = state
    }
  }
  return {
    subscriptionType: typeof value.subscription_type === 'string' ? value.subscription_type : 'unknown',
    planName: typeof value.plan_name === 'string' ? value.plan_name : '',
    hasTokenPlan: value.has_token_plan === true,
    ...(Number.isFinite(expiresAtMs) && expiresAtMs > 0 ? { expiresAtMs } : {}),
    ...(typeof value.upgrade_action === 'string' && value.upgrade_action !== '' ? { upgradeAction: value.upgrade_action } : {}),
    ...(total === undefined ? {} : { totalRemaining: total }),
    ...(purchased === undefined ? {} : { purchasedRemaining: purchased }),
    ...(free === undefined ? {} : { freeRemaining: free }),
    modelAccess,
  }
}

/**
 * Account overview client. Each call answers token-free, normalized data and
 * isolates upstream failures so one failing endpoint never hides the other.
 */
export class MiniMaxAccountInfo {
  /**
   * @param {object} options
   * @param {typeof import('./credentials.js').REGIONS.cn} options.region
   * @param {import('./credentials.js').MiniMaxCredentialStore} options.store
   * @param {typeof fetch} [options.fetchImpl]
   * @param {() => number} [options.now]
   * @param {string} [options.cloudOrigin]
   * @param {(message: string, ...rest: unknown[]) => void} [options.warn]
   * @param {() => void} [options.onAccessChanged] - called when the cached model access states changed (so the selector can refresh).
   */
  constructor({ region, store, fetchImpl = fetch, now = () => Date.now(), cloudOrigin = region.cloudOrigin, warn = () => {}, onAccessChanged = () => {} }) {
    this.region = region
    this.store = store
    this.now = now
    this.warn = warn
    this.onAccessChanged = onAccessChanged
    this.cloud = new MiniMaxCloudClient({ region, store, fetchImpl, now, cloudOrigin, subject: '账户' })
    this.access = undefined
    this.accessFetchedAtMs = 0
    this.accessFailedAtMs = 0
    this.accessInflight = undefined
  }

  /**
   * Credit grants currently on one account.
   * @param {AbortSignal} [signal]
   * @param {string} [accountId] - pool account id; defaults to the route's current account.
   */
  async credits(signal, accountId) {
    const { json, credential } = await this.cloud.request('GET', CREDIT_DETAILS_PATH, { signal, accountId })
    if (json?.base_resp && typeof json.base_resp.status_code === 'number' && json.base_resp.status_code !== 0) {
      throw new Error(`MiniMax 积分接口返回错误（${json.base_resp.status_code}）：${json.base_resp.status_msg ?? ''}`)
    }
    const credits = parseCreditDetails(json, this.now())
    if (typeof this.store.recordCredits === 'function' && typeof credential.id === 'string') {
      await this.store.recordCredits(credential.id, {
        totalRemaining: credits.totalRemaining,
        freeRemaining: credits.freeRemaining,
        purchasedRemaining: credits.purchasedRemaining,
        ...(credits.nextExpireAtMs === undefined ? {} : { nextExpireAtMs: credits.nextExpireAtMs }),
      }).catch(() => {})
    }
    return credits
  }

  /** Record per-model access states, notifying only when they changed. */
  setAccess(modelAccess) {
    const next = modelAccess ?? {}
    const changed = this.access === undefined || JSON.stringify(this.access) !== JSON.stringify(next)
    this.access = next
    this.accessFetchedAtMs = this.now()
    this.accessFailedAtMs = 0
    if (changed && this.access !== undefined) {
      try { this.onAccessChanged() } catch { /* notification is best effort */ }
    }
  }

  /**
   * Plan, expiry and per-model availability.
   * @param {AbortSignal} [signal]
   * @param {string} [accountId] - pool account id; defaults to the route's current account.
   */
  async membership(signal, accountId) {
    const { json } = await this.cloud.request('POST', MEMBERSHIP_PATH, { signal, body: {}, accountId })
    if (json?.base_resp && typeof json.base_resp.status_code === 'number' && json.base_resp.status_code !== 0) {
      throw new Error(`MiniMax 会员接口返回错误（${json.base_resp.status_code}）：${json.base_resp.status_msg ?? ''}`)
    }
    const membership = parseMembership(json)
    // Model access badges describe the route's current account; a per-account
    // overview for another pool member must not overwrite them.
    if (accountId === undefined) this.setAccess(membership.modelAccess)
    return membership
  }

  /**
   * One settings-card snapshot. Both requests run in parallel; a failure in
   * one is reported under `errors` while the other still renders.
   * @param {AbortSignal} [signal]
   * @param {string} [accountId] - pool account id; defaults to the route's current account.
   */
  async overview(signal, accountId) {
    const errors = {}
    const [credits, membership] = await Promise.all([
      this.credits(signal, accountId).catch((error) => {
        errors.credits = error?.message ?? String(error)
        return undefined
      }),
      this.membership(signal, accountId).catch((error) => {
        errors.membership = error?.message ?? String(error)
        return undefined
      }),
    ])
    return {
      ...(credits === undefined ? {} : { credits }),
      ...(membership === undefined ? {} : { membership }),
      ...(Object.keys(errors).length === 0 ? {} : { errors }),
    }
  }

  /**
   * Pool overview: the sum of every account's credits plus a merged view
   * of plan / model access. Used by the settings card while the account pool
   * is enabled, so the balance shown is the whole pool's spendable credits.
   * Per-account failures are reported under `errors` and never hide the rest.
   * @param {Array<{ id: string, label: string }>} accounts
   * @param {AbortSignal} [signal]
   */
  async overviewPool(accounts, signal) {
    const errors = {}
    const rows = await Promise.all(accounts.map(async (account) => {
      const overview = await this.overview(signal, account.id)
      return { account, overview }
    }))
    const items = []
    const accountsView = []
    let totalRemaining = 0
    let purchasedRemaining = 0
    let freeRemaining = 0
    let nextExpireAtMs
    let membership
    let failed = 0
    for (const { account, overview } of rows) {
      const label = account.label ?? account.id
      for (const [key, message] of Object.entries(overview.errors ?? {})) {
        errors[`${account.id}.${key}`] = `${label}：${message}`
      }
      const credits = overview.credits
      if (credits === undefined) {
        failed += 1
        continue
      }
      totalRemaining += credits.totalRemaining
      purchasedRemaining += credits.purchasedRemaining
      freeRemaining += credits.freeRemaining
      if (credits.nextExpireAtMs !== undefined
        && (nextExpireAtMs === undefined || credits.nextExpireAtMs < nextExpireAtMs)) {
        nextExpireAtMs = credits.nextExpireAtMs
      }
      for (const item of credits.items) items.push({ ...item, accountLabel: label })
      accountsView.push({
        accountId: account.id,
        accountLabel: label,
        totalRemaining: credits.totalRemaining,
        freeRemaining: credits.freeRemaining,
        purchasedRemaining: credits.purchasedRemaining,
        ...(credits.nextExpireAtMs === undefined ? {} : { nextExpireAtMs: credits.nextExpireAtMs }),
      })
      const member = overview.membership
      if (member !== undefined) {
        if (membership === undefined) {
          membership = { ...member, modelAccess: { ...member.modelAccess } }
        } else {
          // A model counts as available when any member can use it.
          for (const [modelId, access] of Object.entries(member.modelAccess ?? {})) {
            if (membership.modelAccess[modelId] !== 'available') membership.modelAccess[modelId] = access
          }
        }
      }
    }
    items.sort((a, b) => a.expireAtMs - b.expireAtMs)
    const credits = failed === rows.length
      ? undefined
      : {
        items,
        totalRemaining: round2(totalRemaining),
        purchasedRemaining: round2(purchasedRemaining),
        freeRemaining: round2(freeRemaining),
        ...(nextExpireAtMs === undefined ? {} : { nextExpireAtMs }),
      }
    return {
      ...(credits === undefined ? {} : { credits }),
      ...(membership === undefined ? {} : { membership }),
      ...(Object.keys(errors).length === 0 ? {} : { errors }),
      pool: { enabled: true, accounts: accountsView, count: accounts.length },
    }
  }

  /**
   * Attach the hashed upstream identity to accounts that do not carry one yet
   * (desktop accounts start without it). Run right before a fresh login is
   * stored: the new grant then merges into the desktop slot of the same
   * account instead of appearing as a duplicate. Best effort: failures are
   * swallowed and retried on the next login.
   * @returns {Promise<number>} how many accounts received an identity.
   */
  async backfillIdentities() {
    if (typeof this.cloud.identityHash !== 'function' || typeof this.store.attachIdentity !== 'function') return 0
    let attached = 0
    let accounts = []
    try {
      accounts = (await this.store.snapshotAccounts()).accounts
    } catch {
      return 0
    }
    for (const account of accounts) {
      if (typeof account.identityHash === 'string' && account.identityHash !== '') continue
      const hash = await this.cloud.identityHash(account)
      if (hash === undefined) continue
      try {
        await this.store.attachIdentity(account, hash)
        attached += 1
      } catch { /* best effort */ }
    }
    return attached
  }

  /**
   * Probe one pool account with a tiny real request. Delegates to the
   * adapter's `testAccount` when wired, so both paths record observations the
   * same way.
   * @param {string} accountId
   * @param {string} [modelId]
   * @param {AbortSignal} [signal]
   */
  async test(accountId, modelId, signal) {
    if (typeof this.testAccount === 'function') return this.testAccount(accountId, modelId, signal)
    return { ok: false, model: modelId ?? '', error: '当前组合没有可用的模型测试通道' }
  }

  /**
   * Cached per-model access states, or undefined when none has been fetched.
   * Starts a background refresh when the cache is stale. Never waits.
   */
  accessSnapshot() {
    const now = this.now()
    if (this.access !== undefined) {
      if (now - this.accessFetchedAtMs >= ACCESS_TTL_MS) void this.refreshAccess().catch(() => {})
      return this.access
    }
    if (this.accessFailedAtMs === 0 || now - this.accessFailedAtMs >= ACCESS_FAILURE_TTL_MS) {
      void this.refreshAccess().catch(() => {})
    }
    return undefined
  }

  /**
   * Per-model access states for the model selector badges, cached for a few
   * minutes and refreshed behind the scenes once stale.
   * @returns {Promise<Record<string, string>>}
   */
  async modelAccess() {
    const now = this.now()
    if (this.access !== undefined && now - this.accessFetchedAtMs < ACCESS_TTL_MS) return this.access
    if (this.accessFailedAtMs !== 0 && now - this.accessFailedAtMs < ACCESS_FAILURE_TTL_MS) return this.access ?? {}
    if (this.access !== undefined) {
      void this.refreshAccess().catch(() => {})
      return this.access
    }
    try {
      return await this.refreshAccess()
    } catch {
      return {}
    }
  }

  refreshAccess() {
    if (this.accessInflight !== undefined) return this.accessInflight
    const task = (async () => {
      try {
        await this.membership()
        return this.access ?? {}
      } catch (error) {
        this.accessFailedAtMs = this.now()
        this.warn('dsh-connect-minimax: 读取模型可用状态失败', error)
        throw error
      } finally {
        if (this.accessInflight === task) this.accessInflight = undefined
      }
    })()
    this.accessInflight = task
    return task
  }
}
