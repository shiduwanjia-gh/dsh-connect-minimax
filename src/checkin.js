/**
 * MiniMax daily check-in (每日签到), using the same cloud API as the MiniMax
 * Code desktop app's "每日签到" card:
 *
 *   GET  {cloudOrigin}/minimax-cloud/api/v1/signin/status
 *   POST {cloudOrigin}/minimax-cloud/api/v1/signin/claim          body {}
 *
 * Both require the mcode OAuth bearer token and the desktop app's common
 * query parameters (`client=desktop`, `device_platform=web`, `app_id`,
 * `biz_id`, `version_code`, `unix`, `timezone_offset`, …). Without a timezone
 * offset the server answers `1406010011 invalid timezone_id`.
 *
 * The server owns all reward logic: a 7-day cycle, one claim per local day,
 * reward points expire after 30 days and only apply to MiniMax Code. This
 * client never calculates eligibility itself — it renders the returned panel
 * and, when a day is claimable, asks the server to claim it.
 *
 * Response shapes (observed):
 *   status: { data: { scene, days: [{ day_no, points, status, is_today, bonus_points }] }, base_resp }
 *   claim:  { data: { claim_id, claim_result, day_no, points, expire_at_ms, panel }, base_resp }
 *   status code is `{ status_code: 0, status_msg: 'ok' }` on success.
 *   claim_result: 1 = claimed now, 2 = already claimed today.
 *   day status:   1 = upcoming, 2 = claimable, 3 = claimed, 4 = disabled.
 */

import { LlmError } from '@deepseek-ai/dsh-llm'
import { credentialLabel } from './credentials.js'
import { MiniMaxCloudClient } from './cloud.js'

const SIGNIN_STATUS_PATH = '/minimax-cloud/api/v1/signin/status'
const SIGNIN_CLAIM_PATH = '/minimax-cloud/api/v1/signin/claim'

/** Day status / claim result enums, mirrored from the desktop UI. */
export const DAY_STATUS = Object.freeze({ upcoming: 1, claimable: 2, claimed: 3, disabled: 4 })
export const CLAIM_RESULT = Object.freeze({ claimed: 1, alreadyClaimed: 2 })

function malformed(detail) {
  return new LlmError(`dsh-connect-minimax: 签到接口响应异常：${detail}`, 'MALFORMED_RESPONSE')
}

/**
 * Validate one sign-in panel the same way the desktop UI's `c(e)` does.
 * @param {unknown} panel
 * @returns {{ scene: number, days: Array<{ day_no: number, points: number, status: number, is_today: boolean, bonus_points?: number }> }}
 */
export function validatePanel(panel) {
  if (panel === null || typeof panel !== 'object') throw malformed('panel 不是对象')
  const value = /** @type {Record<string, any>} */ (panel)
  if (![0, 1, 2, 3, 4].includes(value.scene)) throw malformed('scene 非法')
  const days = value.days
  if (!Array.isArray(days) || days.length !== 7) throw malformed('days 不是 7 天')
  const seen = new Set()
  let claimable = 0
  let todays = 0
  for (const day of days) {
    if (day === null || typeof day !== 'object') throw malformed('day 不是对象')
    if (!Number.isInteger(day.day_no) || day.day_no < 1 || day.day_no > 7 || seen.has(day.day_no)) {
      throw malformed('day_no 非法或重复')
    }
    if (typeof day.points !== 'number' || !Number.isFinite(day.points) || day.points < 0) {
      throw malformed('points 非法')
    }
    if (day.bonus_points !== undefined
      && (typeof day.bonus_points !== 'number' || !Number.isFinite(day.bonus_points) || day.bonus_points < 0)) {
      throw malformed('bonus_points 非法')
    }
    if (typeof day.is_today !== 'boolean') throw malformed('is_today 非法')
    if (![1, 2, 3, 4].includes(day.status)) throw malformed('status 非法')
    seen.add(day.day_no)
    if (day.status === DAY_STATUS.claimable) claimable += 1
    if (day.is_today) todays += 1
  }
  if (claimable > 1 || todays > 1) throw malformed('同一天存在多个 claimable / today')
  return value
}

/**
 * Consecutive claimed days ending at today (or yesterday when today is still
 * claimable) — the desktop UI's streak rule.
 * @param {Array<{ day_no: number, status: number, is_today: boolean }>} days
 * @returns {number}
 */
export function streakOf(days) {
  const sorted = [...days].sort((a, b) => a.day_no - b.day_no)
  const index = sorted.findIndex(day => day.is_today)
  if (index < 0) return 0
  let cursor = sorted[index].status === DAY_STATUS.claimed
    ? index
    : sorted[index].status === DAY_STATUS.claimable ? index - 1 : -1
  let count = 0
  while (cursor >= 0 && sorted[cursor]?.status === DAY_STATUS.claimed) {
    count += 1
    cursor -= 1
  }
  return count
}

/**
 * Turn a validated panel into the token-free view the settings card renders.
 * @param {{ scene: number, days: Array<any> }} panel
 */
export function panelView(panel) {
  const days = [...panel.days]
    .sort((a, b) => a.day_no - b.day_no)
    .map(day => ({
      day_no: day.day_no,
      points: day.points,
      ...(day.bonus_points === undefined ? {} : { bonus_points: day.bonus_points }),
      status: day.status,
      is_today: day.is_today,
    }))
  const today = days.find(day => day.is_today)
  return {
    scene: panel.scene,
    days,
    ...(today === undefined ? {} : { today }),
    claimable: days.some(day => day.status === DAY_STATUS.claimable),
    claimedToday: today?.status === DAY_STATUS.claimed,
    streak: streakOf(days),
  }
}

function envelopeData(json) {
  if (json === null || typeof json !== 'object') throw malformed('响应不是 JSON 对象')
  const base = json.base_resp
  if (base !== null && typeof base === 'object' && typeof base.status_code === 'number' && base.status_code !== 0) {
    throw new LlmError(
      `dsh-connect-minimax: MiniMax 签到失败（${base.status_code}）：${typeof base.status_msg === 'string' ? base.status_msg : ''}`,
      'SERVER',
    )
  }
  if (json.data === null || typeof json.data !== 'object') throw malformed('缺少 data')
  return json.data
}

/**
 * Client for the MiniMax Code daily check-in API.
 */
export class MiniMaxCheckin {
  /**
   * @param {object} options
   * @param {typeof import('./credentials.js').REGIONS.cn} options.region
   * @param {import('./credentials.js').MiniMaxCredentialStore} options.store
   * @param {typeof fetch} [options.fetchImpl]
   * @param {() => number} [options.now]
   * @param {string} [options.cloudOrigin]
   */
  constructor({ region, store, fetchImpl = fetch, now = () => Date.now(), cloudOrigin = region.cloudOrigin }) {
    this.region = region
    this.store = store
    this.cloud = new MiniMaxCloudClient({ region, store, fetchImpl, now, cloudOrigin, subject: '签到' })
  }

  /**
   * Read today's check-in panel (read-only).
   * @param {AbortSignal} [signal]
   * @param {{ accountId?: string }} [options] - target one pool account.
   */
  async status(signal, { accountId } = {}) {
    const { json, credential } = await this.cloud.request('GET', SIGNIN_STATUS_PATH, { signal, accountId })
    const panel = validatePanel(envelopeData(json))
    return {
      accountId: credential.id ?? undefined,
      accountLabel: credentialLabel(credential),
      ...panelView(panel),
    }
  }

  /**
   * Claim today's reward if the server says a day is claimable.
   * @param {AbortSignal} [signal]
   * @param {{ accountId?: string }} [options] - target one pool account.
   */
  async claim(signal, { accountId } = {}) {
    const { json, credential } = await this.cloud.request('POST', SIGNIN_CLAIM_PATH, { signal, body: {}, accountId })
    const data = envelopeData(json)
    if (data === null || typeof data !== 'object') throw malformed('claim data 不是对象')
    if (typeof data.claim_id !== 'string' || data.claim_id === '') throw malformed('缺少 claim_id')
    if (data.claim_result !== CLAIM_RESULT.claimed && data.claim_result !== CLAIM_RESULT.alreadyClaimed) {
      throw malformed('claim_result 非法')
    }
    if (!Number.isInteger(data.day_no) || data.day_no < 1 || data.day_no > 7) throw malformed('day_no 非法')
    if (typeof data.points !== 'number' || !Number.isFinite(data.points) || data.points < 0) throw malformed('points 非法')
    if (typeof data.expire_at_ms !== 'number' || !Number.isFinite(data.expire_at_ms)) throw malformed('expire_at_ms 非法')
    let panel = validatePanel(data.panel)
    // The claim answer's own panel is not always the post-claim state: the
    // server can answer claim_result 1 while still reporting today's day as
    // claimable, and a later status read is what shows it claimed. Re-read the
    // panel after a "claimed" answer so the caller renders what the server
    // actually holds (the button then re-enables if the claim did not stick).
    // If the re-read says today is still claimable the reward was not recorded
    // — report it as unconfirmed instead of claiming success.
    let recorded = data.claim_result === CLAIM_RESULT.claimed
    if (data.claim_result === CLAIM_RESULT.claimed) {
      try {
        const fresh = await this.cloud.request('GET', SIGNIN_STATUS_PATH, {
          signal,
          ...(accountId === undefined ? {} : { accountId }),
          credential,
        })
        const freshPanel = validatePanel(envelopeData(fresh.json))
        const freshToday = freshPanel.days.find(day => day.is_today)
        if (freshToday !== undefined) {
          panel = freshPanel
          // Same day and still claimable means nothing was recorded. A
          // different day_no means midnight rolled over between the claim and
          // the re-read: the claim named the earlier day and did land.
          recorded = freshToday.day_no !== data.day_no || freshToday.status === DAY_STATUS.claimed
        }
      } catch { /* the claim's own panel stays as the answer */ }
    }
    return {
      accountId: credential.id ?? undefined,
      accountLabel: credentialLabel(credential),
      claimed: recorded,
      alreadyClaimed: data.claim_result === CLAIM_RESULT.alreadyClaimed,
      result: recorded
        ? 'claimed'
        : data.claim_result === CLAIM_RESULT.alreadyClaimed ? 'already-claimed' : 'unconfirmed',
      dayNo: data.day_no,
      points: data.points,
      expireAtMs: data.expire_at_ms,
      ...panelView(panel),
    }
  }
}

function localDay(now = Date.now()) {
  const date = new Date(now)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * Background daily check-in runner. On start and every `intervalMs` it reads
 * each target account's panel and claims only when the server reports a
 * claimable day — a claimed day makes the next status non-claimable, so a day
 * is never claimed twice. The runner is inert while the feature is off: the
 * switch lives in the vault (`store.autoCheckinSettings()`) and can be flipped
 * from the settings card; its initial value comes from the config
 * `autoCheckin` flag (`store.autoCheckinDefault`). A store without the switch
 * (tests, minimal stubs) counts as enabled.
 *
 * When the store exposes a pool (`listAccounts` + `poolSettings`), every
 * checked pool member is processed in turn; with no members only the route's
 * current account is handled. One account's failure never stops the batch.
 * Each run records per-account check-in observations and a run summary
 * (`recordCheckin` / `recordAutoCheckinRun`) for the settings card.
 * @param {object} options
 * @param {MiniMaxCheckin} options.checkin
 * @param {import('./credentials.js').MiniMaxCredentialStore} [options.store]
 * @param {(message: string, ...rest: unknown[]) => void} [options.info]
 * @param {(message: string, ...rest: unknown[]) => void} [options.warn]
 * @param {number} [options.intervalMs]
 * @param {number} [options.initialDelayMs]
 * @param {(accountId: string | undefined, result: any) => Promise<void> | void} [options.onClaimed]
 * @returns {{ start: () => void, stop: () => void, tick: (options?: { manual?: boolean }) => Promise<any>, runNow: () => Promise<any>, isRunning: () => boolean }}
 */
export function createAutoCheckinRunner({
  checkin,
  store,
  info = () => {},
  warn = () => {},
  intervalMs = 30 * 60_000,
  initialDelayMs = 15_000,
  onClaimed = () => {},
}) {
  let stopped = false
  let running = false

  const enabled = async () => {
    if (store !== undefined && typeof store.autoCheckinSettings === 'function') {
      try { return (await store.autoCheckinSettings()).enabled === true } catch { return false }
    }
    return true
  }

  const tick = async ({ manual = false } = {}) => {
    if (running) return undefined
    if (!manual && (stopped || !(await enabled()))) return undefined
    running = true
    const summary = { atMs: Date.now(), day: localDay(), claimed: 0, accounts: 0, failed: 0 }
    try {
      let accountIds = []
      if (store !== undefined && typeof store.listAccounts === 'function' && typeof store.poolSettings === 'function') {
        try {
          const [accounts, settings] = await Promise.all([store.listAccounts(), store.poolSettings()])
          const known = new Set(accounts.map(account => account.id))
          accountIds = settings.memberIds.filter(id => known.has(id))
        } catch (error) {
          if (!stopped) warn('dsh-connect-minimax: 读取账号池失败', error)
        }
      }
      const targets = accountIds.length > 0 ? accountIds : [undefined]
      for (const accountId of targets) {
        if (stopped) break
        summary.accounts += 1
        const options = accountId === undefined ? {} : { accountId }
        try {
          const panel = await checkin.status(undefined, options)
          const targetId = accountId ?? panel?.accountId
          if (!panel.claimable) {
            if (typeof store?.recordCheckin === 'function' && typeof targetId === 'string') {
              try {
                await store.recordCheckin(targetId, {
                  claimed: false,
                  already: panel.claimedToday === true,
                  ...(panel.today?.day_no === undefined ? {} : { dayNo: panel.today.day_no }),
                })
              } catch { /* observation is best effort */ }
            }
            continue
          }
          const result = await checkin.claim(undefined, options)
          if (result.claimed) {
            summary.claimed += 1
            info(`dsh-connect-minimax: 自动签到成功 +${result.points} 积分（账号 ${result.accountLabel}）`)
            if (typeof store?.recordCheckin === 'function' && typeof targetId === 'string') {
              try {
                await store.recordCheckin(targetId, { claimed: true, dayNo: result.dayNo, points: result.points })
              } catch { /* observation is best effort */ }
            }
            try { await onClaimed(targetId, result) } catch { /* credit refresh is best effort */ }
          } else if (result.result === 'unconfirmed') {
            // The server answered "claimed" but its own status still reports
            // today as claimable: the reward was not recorded. Count it as a
            // failure so the summary never reports a check-in that did not
            // land, and keep the day claimable for the next pass.
            summary.failed += 1
            if (!stopped) {
              warn(`dsh-connect-minimax: 账号 ${result.accountLabel} 签到未入账（服务端仍显示今日可签），下次再试`)
            }
            if (typeof store?.recordCheckin === 'function' && typeof targetId === 'string') {
              try {
                await store.recordCheckin(targetId, {
                  claimed: false,
                  ...(result.dayNo === undefined ? {} : { dayNo: result.dayNo }),
                })
              } catch { /* observation is best effort */ }
            }
          } else if (typeof store?.recordCheckin === 'function' && typeof targetId === 'string') {
            try {
              await store.recordCheckin(targetId, { claimed: false, already: true, dayNo: result.dayNo })
            } catch { /* observation is best effort */ }
          }
        } catch (error) {
          summary.failed += 1
          if (!stopped) warn(`dsh-connect-minimax: 账号 ${accountId ?? '当前'} 自动签到失败`, error)
        }
      }
    } catch (error) {
      summary.error = error?.message ?? String(error)
      if (!stopped) warn('dsh-connect-minimax: 自动签到失败', error)
    } finally {
      running = false
    }
    if (typeof store?.recordAutoCheckinRun === 'function') {
      try { await store.recordAutoCheckinRun(summary) } catch { /* summary is best effort */ }
    }
    return summary
  }

  let first
  let timer
  const start = () => {
    first = setTimeout(() => { void tick() }, initialDelayMs)
    timer = setInterval(() => { void tick() }, intervalMs)
    first.unref?.()
    timer.unref?.()
  }
  const stop = () => {
    stopped = true
    clearTimeout(first)
    clearInterval(timer)
  }
  return { start, stop, tick, runNow: () => tick({ manual: true }), isRunning: () => running }
}

/**
 * Convenience wrapper: start a runner and return its stop function.
 * @param {Parameters<typeof createAutoCheckinRunner>[0]} options
 * @returns {() => void} stop function
 */
export function startAutoCheckin(options) {
  const runner = createAutoCheckinRunner(options)
  runner.start()
  return runner.stop
}

