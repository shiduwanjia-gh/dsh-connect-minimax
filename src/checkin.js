/**
 * MiniMax daily check-in (每日签到), using the same cloud API as the MiniMax
 * Code desktop app's "每日签到" card:
 *
 *   GET  {cloudOrigin}/minimax-cloud/api/v1/signin/status
 *   POST {cloudOrigin}/minimax-cloud/api/v1/signin/claim          body {}
 *
 * Both require the mcode OAuth bearer token. The endpoint enforces the caller's
 * local day through a `timezone_offset` query parameter (seconds east of UTC),
 * so this client sends the machine's current offset together with the desktop
 * app's common query parameters (`client=desktop`, `device_platform=web`,
 * `app_id`, `biz_id`, `version_code`, `unix`, `lang`, …). Without a timezone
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
import { accountLabel } from './credentials.js'

const SIGNIN_STATUS_PATH = '/minimax-cloud/api/v1/signin/status'
const SIGNIN_CLAIM_PATH = '/minimax-cloud/api/v1/signin/claim'
const CHECKIN_TIMEOUT_MS = 20_000
/** Query parameters the desktop app's axios layer adds to every cloud request. */
const DESKTOP_VERSION = '3.1.30'
const VERSION_CODE = '22201'
const APP_ID = '3001'
const BIZ_ID = '3'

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

function osName() {
  switch (process.platform) {
    case 'win32': return 'Windows'
    case 'darwin': return 'macOS'
    case 'linux': return 'Linux'
    default: return 'unknown'
  }
}

function osEnv() {
  return {
    device_platform: 'web',
    biz_id: BIZ_ID,
    app_id: APP_ID,
    version_code: VERSION_CODE,
    is_desktop: '1',
    desktop_version: DESKTOP_VERSION,
    sys_language: 'zh',
    lang: 'zh',
    os_name: osName(),
    browser_name: 'Chrome',
    client: 'desktop',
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
    this.fetchImpl = fetchImpl
    this.now = now
    this.cloudOrigin = cloudOrigin.replace(/\/+$/, '')
    // Desktop requests carry a session device id; a stable per-process value is
    // enough here and is not an identity credential.
    this.deviceId = String(10_000_000 + Math.floor(Math.random() * 90_000_000))
  }

  /** Query parameters for one request (the desktop app's common parameter set). */
  params() {
    const now = this.now()
    const date = new Date(now)
    return {
      ...osEnv(),
      ...(this.region.key === 'en' ? { sys_language: 'en', lang: 'en' } : {}),
      device_id: this.deviceId,
      unix: String(Math.floor(now / 1000)),
      // Message says "timezone_id"; the desktop app sends the offset in seconds.
      timezone_offset: String(-date.getTimezoneOffset() * 60),
    }
  }

  /**
   * One authenticated request to the sign-in API. Uses the freshest account
   * grant; a 401 triggers one refresh + retry.
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {AbortSignal} [signal]
   */
  async request(method, path, signal) {
    const candidates = await this.store.candidates(signal)
    let credential = candidates[0]
    const base = new URL(path, this.cloudOrigin)
    for (const [key, value] of Object.entries(this.params())) base.searchParams.set(key, value)

    for (let attempt = 0; attempt < 2; attempt++) {
      const timeout = AbortSignal.timeout(CHECKIN_TIMEOUT_MS)
      const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      let response
      try {
        response = await this.fetchImpl(base.toString(), {
          method,
          signal: combined,
          // A 3xx could point at another host; never replay the bearer token there.
          redirect: 'error',
          headers: {
            authorization: `Bearer ${credential.accessToken}`,
            accept: 'application/json',
            ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          },
          ...(method === 'POST' ? { body: '{}' } : {}),
        })
      } catch (error) {
        if (signal?.aborted) throw new LlmError('dsh-connect-minimax: 签到请求已取消', 'ABORTED', { cause: error })
        const timedOut = error?.name === 'TimeoutError' || timeout.aborted
        throw new LlmError(
          `dsh-connect-minimax: 请求 MiniMax 签到服务失败：${error?.message ?? error}`,
          timedOut ? 'TIMEOUT' : 'TRANSPORT',
          { cause: error },
        )
      }
      const text = await response.text().catch(() => '')
      if (response.status === 401 && attempt === 0 && credential.refreshToken !== '') {
        credential = await this.store.refresh(credential, signal)
        continue
      }
      if (!response.ok) {
        const code = response.status === 401 || response.status === 403
          ? 'AUTH'
          : response.status === 429 ? 'RATE_LIMIT' : `HTTP_${response.status}`
        let detail = text.slice(0, 200)
        try {
          const parsed = JSON.parse(text)
          detail = parsed?.base_resp?.status_msg ?? parsed?.error?.message ?? parsed?.error ?? detail
        } catch { /* non-JSON gateway error */ }
        throw new LlmError(
          `dsh-connect-minimax: MiniMax 签到请求失败（HTTP ${response.status}）：${detail}`,
          code,
          { status: response.status },
        )
      }
      let json
      try {
        json = JSON.parse(text)
      } catch (error) {
        throw new LlmError('dsh-connect-minimax: 签到接口返回了非法 JSON', 'MALFORMED_RESPONSE', { cause: error })
      }
      return { data: envelopeData(json), credential }
    }
    throw new LlmError('dsh-connect-minimax: 签到凭据续期后仍被拒绝', 'AUTH')
  }

  /**
   * Read today's check-in panel (read-only).
   * @param {AbortSignal} [signal]
   */
  async status(signal) {
    const { data, credential } = await this.request('GET', SIGNIN_STATUS_PATH, signal)
    const panel = validatePanel(data)
    return { accountLabel: accountLabel(credential.key), ...panelView(panel) }
  }

  /**
   * Claim today's reward if the server says a day is claimable.
   * @param {AbortSignal} [signal]
   */
  async claim(signal) {
    const { data, credential } = await this.request('POST', SIGNIN_CLAIM_PATH, signal)
    if (data === null || typeof data !== 'object') throw malformed('claim data 不是对象')
    if (typeof data.claim_id !== 'string' || data.claim_id === '') throw malformed('缺少 claim_id')
    if (data.claim_result !== CLAIM_RESULT.claimed && data.claim_result !== CLAIM_RESULT.alreadyClaimed) {
      throw malformed('claim_result 非法')
    }
    if (!Number.isInteger(data.day_no) || data.day_no < 1 || data.day_no > 7) throw malformed('day_no 非法')
    if (typeof data.points !== 'number' || !Number.isFinite(data.points) || data.points < 0) throw malformed('points 非法')
    if (typeof data.expire_at_ms !== 'number' || !Number.isFinite(data.expire_at_ms)) throw malformed('expire_at_ms 非法')
    const panel = validatePanel(data.panel)
    return {
      accountLabel: accountLabel(credential.key),
      claimed: data.claim_result === CLAIM_RESULT.claimed,
      alreadyClaimed: data.claim_result === CLAIM_RESULT.alreadyClaimed,
      result: data.claim_result === CLAIM_RESULT.claimed ? 'claimed' : 'already-claimed',
      dayNo: data.day_no,
      points: data.points,
      expireAtMs: data.expire_at_ms,
      ...panelView(panel),
    }
  }
}

/**
 * Opt-in background check-in: on start and every `intervalMs`, read the panel
 * and claim only when the server reports a claimable day. Never claims twice:
 * a claimed day makes the next status report non-claimable. Disabled unless the
 * plugin config sets `autoCheckin: true`.
 * @param {object} options
 * @param {MiniMaxCheckin} options.checkin
 * @param {(message: string, ...rest: unknown[]) => void} [options.info]
 * @param {(message: string, ...rest: unknown[]) => void} [options.warn]
 * @param {number} [options.intervalMs]
 * @param {number} [options.initialDelayMs]
 * @returns {() => void} stop function
 */
export function startAutoCheckin({ checkin, info = () => {}, warn = () => {}, intervalMs = 30 * 60_000, initialDelayMs = 15_000 }) {
  let stopped = false
  let running = false
  const tick = async () => {
    if (stopped || running) return
    running = true
    try {
      const panel = await checkin.status()
      if (!panel.claimable) return
      const result = await checkin.claim()
      if (result.claimed) {
        info(`dsh-connect-minimax: 自动签到成功 +${result.points} 积分（账号 ${result.accountLabel}）`)
      }
    } catch (error) {
      if (!stopped) warn('dsh-connect-minimax: 自动签到失败', error)
    } finally {
      running = false
    }
  }
  const first = setTimeout(() => { void tick() }, initialDelayMs)
  const timer = setInterval(() => { void tick() }, intervalMs)
  first.unref?.()
  timer.unref?.()
  return () => {
    stopped = true
    clearTimeout(first)
    clearInterval(timer)
  }
}
