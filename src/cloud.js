/**
 * Shared client for the MiniMax Code desktop app's cloud API
 * (`https://code.minimax.cn/minimax-cloud/api/v1/...`).
 *
 * The desktop app's axios layer adds a common parameter set to every cloud
 * request (`client=desktop`, `device_platform=web`, `app_id`, `biz_id`,
 * `version_code`, `unix`, `device_id`, `lang`, `timezone_offset`, …). Both the
 * daily check-in and the account summary endpoints expect it, plus the mcode
 * OAuth bearer token. A 401 triggers one refresh + retry.
 *
 * The desktop app also signs every request: `x-timestamp` (seconds),
 * `x-signature` = md5(timestamp + secret + body) and `yy` =
 * md5(encodeURIComponent(path?query) + '_' + bodyOrEmptyObject
 *       + md5(milliseconds) + 'ooui').
 * It also sends a browser-like User-Agent (`MiniMaxAgent Mozilla/5.0 …`) with
 * `Origin` / `Referer` set to the cloud origin. Requests without those can be
 * answered `claim_result: 1` (a "success") while the server records nothing, so
 * the check-in never sticks. We reproduce the same headers so the server treats
 * us like the desktop app.
 */

import { createHash } from 'node:crypto'
import { LlmError } from '@deepseek-ai/dsh-llm'

const DEFAULT_TIMEOUT_MS = 20_000
/** Shared secret of the desktop app's request signature (renderer + main). */
const REQUEST_SIGNATURE_SECRET = 'I*7Cf%WZ#S&%1RlZJ&C2'
/** Query parameters the desktop app's axios layer adds to every cloud request. */
const DESKTOP_VERSION = '3.1.30'
const VERSION_CODE = '22201'
const APP_ID = '3001'
const BIZ_ID = '3'

function md5(text) {
  return createHash('md5').update(text, 'utf8').digest('hex')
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

/**
 * The User-Agent the desktop app sends: its Electron UA with the Electron /
 * internal tags stripped, prefixed with `MiniMaxAgent` (see the app's
 * `getStandardUserAgent`). The cloud gateway treats a request as a real
 * desktop client only when the User-Agent looks like a browser: with Node's
 * default `node` UA the claim endpoint answers `claim_result: 1` and a fresh
 * `claim_id` on every call while recording nothing, so the check-in never
 * sticks. Any UA containing `Mozilla/5.0` lands on the recorded path.
 * @returns {string}
 */
function desktopUserAgent() {
  const engine = 'AppleWebKit/537.36 (KHTML, like Gecko)'
  const tail = 'Chrome/148.0.7778.280 Safari/537.36'
  switch (process.platform) {
    case 'darwin':
      return `MiniMaxAgent Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${engine} MiniMax/${DESKTOP_VERSION} ${tail}`
    case 'linux':
      return `MiniMaxAgent Mozilla/5.0 (X11; Linux x86_64) ${engine} MiniMax/${DESKTOP_VERSION} ${tail}`
    case 'win32':
    default:
      return `MiniMaxAgent Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${engine} MiniMax/${DESKTOP_VERSION} ${tail}`
  }
}

/**
 * Parse an error detail out of a non-2xx cloud response.
 * @param {string} text
 */
function errorDetail(text) {
  let detail = text.slice(0, 200)
  try {
    const parsed = JSON.parse(text)
    detail = parsed?.base_resp?.status_msg ?? parsed?.error?.message ?? parsed?.error ?? detail
  } catch { /* non-JSON gateway error */ }
  return typeof detail === 'string' ? detail : JSON.stringify(detail)
}

export class MiniMaxCloudClient {
  /**
   * @param {object} options
   * @param {typeof import('./credentials.js').REGIONS.cn} options.region
   * @param {import('./credentials.js').MiniMaxCredentialStore} options.store
   * @param {typeof fetch} [options.fetchImpl]
   * @param {() => number} [options.now]
   * @param {string} [options.cloudOrigin]
   * @param {string} [options.subject] - noun used in error messages (签到 / 账户信息).
   * @param {number} [options.timeoutMs]
   */
  constructor({
    region,
    store,
    fetchImpl = fetch,
    now = () => Date.now(),
    cloudOrigin = region.cloudOrigin,
    subject = 'MiniMax',
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    this.region = region
    this.store = store
    this.fetchImpl = fetchImpl
    this.now = now
    this.cloudOrigin = cloudOrigin.replace(/\/+$/, '')
    this.subject = subject
    this.timeoutMs = timeoutMs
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
      // The desktop app sends the timestamp in milliseconds (`unix=1798732287000`).
      unix: String(now),
      // Message says "timezone_id"; the desktop app sends the offset in seconds.
      timezone_offset: String(-date.getTimezoneOffset() * 60),
    }
  }

  /**
   * Headers the desktop app's axios layer adds to every request: bearer token,
   * the legacy `token` header, and the request signature (`x-timestamp`,
   * `x-signature`, `yy`). `bodyText` is the exact JSON string sent ('' for GET).
   * @param {'GET' | 'POST'} method
   * @param {URL} url - final URL including the common query parameters.
   * @param {string} bodyText
   * @param {string} accessToken
   */
  signedHeaders(method, url, bodyText, accessToken) {
    const ms = this.now()
    const second = String(Math.floor(ms / 1000))
    const forYy = method === 'POST' ? bodyText : '{}'
    const yy = md5(
      `${encodeURIComponent(`${url.pathname}${url.search}`)}_${forYy}${md5(String(ms))}ooui`,
    )
    return {
      authorization: `Bearer ${accessToken}`,
      token: accessToken,
      yy,
      'x-timestamp': second,
      'x-signature': md5(`${second}${REQUEST_SIGNATURE_SECRET}${bodyText}`),
    }
  }

  /**
   * One authenticated request. By default uses the freshest account grant; pass
   * `accountId` to target one pool account, or `credential` to use a grant the
   * caller already holds (for example right after a device login). A 401
   * triggers one refresh + retry when the grant carries a refresh token.
   * Returns the parsed JSON body.
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {{ signal?: AbortSignal, body?: unknown, accountId?: string, credential?: any }} [options]
   * @returns {Promise<{ json: any, credential: any }>}
   */
  async request(method, path, { signal, body, accountId, credential: given } = {}) {
    let credential = given
    if (credential === undefined) {
      credential = typeof accountId === 'string' && accountId !== ''
        ? await this.store.credentialFor(accountId, signal)
        : (await this.store.candidates(signal))[0]
    }
    const base = new URL(path, this.cloudOrigin)
    for (const [key, value] of Object.entries(this.params())) base.searchParams.set(key, value)
    const bodyText = method === 'POST' ? JSON.stringify(body ?? {}) : ''

    for (let attempt = 0; attempt < 2; attempt++) {
      const timeout = AbortSignal.timeout(this.timeoutMs)
      const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      const signed = this.signedHeaders(method, base, bodyText, credential.accessToken)
      let response
      try {
        response = await this.fetchImpl(base.toString(), {
          method,
          signal: combined,
          // A 3xx could point at another host; never replay the bearer token there.
          redirect: 'error',
          headers: {
            ...signed,
            accept: 'application/json, text/plain, */*',
            // The cloud gateway only records a claim for requests that look
            // like the desktop app. With Node's default `node` User-Agent the
            // claim endpoint answers `claim_result: 1` with a fresh `claim_id`
            // on every call while recording nothing, so the next status read
            // still shows today as claimable and the panel reverts. A
            // browser-like UA (any string containing `Mozilla/5.0`) lands on
            // the recorded path; the desktop app's Origin / Referer / XHR
            // marker are sent along to match it.
            'user-agent': desktopUserAgent(),
            origin: this.cloudOrigin,
            referer: `${this.cloudOrigin}/`,
            'x-requested-with': 'XMLHttpRequest',
            ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          },
          ...(method === 'POST' ? { body: bodyText } : {}),
        })
      } catch (error) {
        if (signal?.aborted) throw new LlmError(`dsh-connect-minimax: ${this.subject}请求已取消`, 'ABORTED', { cause: error })
        const timedOut = error?.name === 'TimeoutError' || timeout.aborted
        throw new LlmError(
          `dsh-connect-minimax: 请求 MiniMax ${this.subject}服务失败：${error?.message ?? error}`,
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
        throw new LlmError(
          `dsh-connect-minimax: MiniMax ${this.subject}请求失败（HTTP ${response.status}）：${errorDetail(text)}`,
          code,
          { status: response.status },
        )
      }
      let json
      try {
        json = JSON.parse(text)
      } catch (error) {
        throw new LlmError(`dsh-connect-minimax: ${this.subject}接口返回了非法 JSON`, 'MALFORMED_RESPONSE', { cause: error })
      }
      return { json, credential }
    }
    throw new LlmError(`dsh-connect-minimax: ${this.subject}凭据续期后仍被拒绝`, 'AUTH')
  }
  /**
   * Stable, non-reversible account identity hash from the desktop app's user
   * info endpoint (`/v1/api/user/info`). Only the hash leaves this method; the
   * raw user id is never stored or logged. Returns `undefined` when the
   * endpoint is unreachable or the response carries no id — the caller then
   * falls back to a per-grant id.
   * @param {any} credential - grant to query with.
   * @param {AbortSignal} [signal]
   * @returns {Promise<string | undefined>}
   */
  async identityHash(credential, signal) {
    try {
      const { json } = await this.request('GET', '/v1/api/user/info', { signal, credential })
      if (json?.statusInfo && typeof json.statusInfo.code === 'number' && json.statusInfo.code !== 0) return undefined
      const info = json?.data?.userInfo
      if (info === null || typeof info !== 'object') return undefined
      const raw = [info.realUserID, info.userID].find(value => typeof value === 'string' && value !== '')
      if (raw === undefined) return undefined
      return createHash('sha256').update(`minimax-identity\0${raw}`, 'utf8').digest('hex').slice(0, 16)
    } catch {
      return undefined
    }
  }
}

export { DESKTOP_VERSION, VERSION_CODE, APP_ID, BIZ_ID }
