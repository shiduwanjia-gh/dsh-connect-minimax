/**
 * MiniMax Code (mcode) OAuth device authorization, the same flow the desktop
 * app's "sign in" button runs:
 *
 *   1. POST {accountOrigin}/oauth2/device/code with a PKCE S256 challenge
 *      (client mcode-public, scope agent.default, audience agent-backend).
 *   2. The answer carries device_code + user_code + verification_uri(_complete).
 *      Opening that URI in a browser (or scanning it as a QR with a phone)
 *      leads to the unified login page; after the user signs in and approves,
 *      the token endpoint releases an access/refresh token pair.
 *   3. POST {accountOrigin}/oauth2/token with grant type
 *      urn:ietf:params:oauth:grant-type:device_code until the grant lands.
 *
 * The QR image returned to the browser is an SVG data URL encoding
 * verification_uri_complete, so a phone camera opens the exact authorization
 * page with the code already attached. The browser modal additionally opens
 * the page in a new tab, matching the desktop app.
 *
 * Session state (device_code, PKCE verifier) stays in this Host process; the
 * browser only ever sees an opaque loginId. Tokens are written by the
 * credential store into the plugin's own vault.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { LlmError } from '@deepseek-ai/dsh-llm'
import qrcode from '../vendor/qrcode.mjs'
import {
  AUDIENCE,
  CLIENT_ID,
  SCOPE,
  credentialLabel,
} from './credentials.js'

/** RFC 8628 device-code grant type used by the mcode OAuth server. */
export const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'

/** A login session lives for the server's expires_in (typically 300 s). */
export const DEFAULT_DEVICE_EXPIRES_IN_SEC = 300
export const DEFAULT_POLL_INTERVAL_SEC = 5
/** Hard ceiling on simultaneous login sessions for one region. */
const MAX_ACTIVE_SESSIONS = 3
const OAUTH_REQUEST_TIMEOUT_MS = 20_000
const NETWORK_FAILURE_LIMIT = 3

/**
 * Render an SVG QR code for one string. Uses a 4-module quiet zone so scanners
 * work against a dark UI even where the surrounding page is not white.
 * @param {string} text
 * @returns {string} standalone SVG document
 */
export function renderQrSvg(text) {
  const qr = qrcode(0, 'M')
  qr.addData(text, 'Byte')
  qr.make()
  const cellSize = 6
  return qr.createSvgTag({ cellSize, margin: cellSize * 4, scalable: true })
}

/**
 * Build a data: URL the browser can hand straight to an <img> element.
 * @param {string} text
 * @returns {string}
 */
export function qrDataUrl(text) {
  const svg = renderQrSvg(text)
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

function positiveNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : undefined
}

/** The account-style variant of `expired_in` may be a timestamp instead of seconds. */
function normalizeExpirySeconds(value, nowMs) {
  if (value === undefined) return undefined
  if (value < 1e12) return value
  const remaining = value - nowMs
  return remaining > 0 ? Math.ceil(remaining / 1000) : undefined
}

function textOf(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function describeOAuthBody(text, json) {
  if (json && typeof json === 'object') {
    const detail = json.error_description ?? json.error ?? json.message
    if (typeof detail === 'string' && detail !== '') return detail
  }
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

/**
 * One region's device-login sessions.
 */
export class MiniMaxDeviceLogin {
  /**
   * @param {object} options
   * @param {typeof import('./credentials.js').REGIONS.cn} options.region
   * @param {import('./credentials.js').MiniMaxCredentialStore} options.store
   * @param {typeof fetch} [options.fetchImpl]
   * @param {() => number} [options.now]
   * @param {(grant: { accessToken: string }) => Promise<string | undefined>} [options.resolveIdentity] - upstream identity hash for the fresh grant (merges re-logins of the same account).
   */
  constructor({ region, store, fetchImpl = fetch, now = () => Date.now(), resolveIdentity }) {
    this.region = region
    this.store = store
    this.fetchImpl = fetchImpl
    this.now = now
    this.resolveIdentity = resolveIdentity
    /** @type {Map<string, any>} */
    this.sessions = new Map()
  }

  /** Drop sessions whose authorization window is long over. */
  prune() {
    const now = this.now()
    for (const [id, session] of this.sessions) {
      if (now > session.expiresAtMs + 60_000) this.sessions.delete(id)
    }
  }

  /**
   * Begin a device authorization: request a code pair and return the public
   * view the browser renders (URL, code, QR, expiry). device_code and the
   * PKCE verifier never leave the Host.
   * @returns {Promise<Record<string, unknown>>}
   */
  async start() {
    this.prune()
    const active = [...this.sessions.values()].filter(session => session.status === 'pending')
    if (active.length >= MAX_ACTIVE_SESSIONS) {
      const oldest = active.sort((a, b) => a.startedAtMs - b.startedAtMs)[0]
      this.sessions.delete(oldest.id)
    }

    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
    const form = new URLSearchParams({
      client_id: CLIENT_ID,
      scope: SCOPE,
      audience: AUDIENCE,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })

    let response
    try {
      response = await this.fetchImpl(`${this.region.accountOrigin}/oauth2/device/code`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: form,
        signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new LlmError(`dsh-connect-minimax: 无法连接 MiniMax 登录服务：${error?.message ?? error}`, 'TRANSPORT', { cause: error })
    }
    const raw = await response.text().catch(() => '')
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      body = undefined
    }
    if (!response.ok || body === null || typeof body !== 'object') {
      throw new LlmError(
        `dsh-connect-minimax: 发起登录失败（HTTP ${response.status}）：${describeOAuthBody(raw, body)}`,
        response.status === 429 ? 'RATE_LIMIT' : 'TRANSPORT',
        { status: response.status },
      )
    }

    const startedAtMs = this.now()
    const userCode = textOf(body.user_code)
    const verificationUri = textOf(body.verification_uri)
    let deviceCode = textOf(body.device_code)
    let pollAsUserCode = false
    if (deviceCode === undefined && userCode !== undefined && positiveNumber(body.expired_in) !== undefined) {
      // The account-style variant of the device flow polls with user_code.
      deviceCode = userCode
      pollAsUserCode = true
    }
    if (deviceCode === undefined || userCode === undefined || verificationUri === undefined) {
      throw new LlmError('dsh-connect-minimax: 登录服务返回的授权信息不完整', 'MALFORMED_RESPONSE')
    }
    const rawInterval = positiveNumber(body.interval)
    const intervalSec = pollAsUserCode && rawInterval !== undefined
      ? rawInterval / 1000
      : (rawInterval ?? DEFAULT_POLL_INTERVAL_SEC)
    const expiresInSec = positiveNumber(body.expires_in)
      ?? normalizeExpirySeconds(positiveNumber(body.expired_in), startedAtMs)
      ?? DEFAULT_DEVICE_EXPIRES_IN_SEC
    const verificationUriComplete = textOf(body.verification_uri_complete) ?? verificationUri

    const id = randomUUID()
    this.sessions.set(id, {
      id,
      verifier,
      deviceCode,
      pollAsUserCode,
      userCode,
      verificationUri,
      verificationUriComplete,
      startedAtMs,
      expiresAtMs: startedAtMs + expiresInSec * 1000,
      intervalMs: Math.max(1000, Math.round(intervalSec * 1000)),
      nextPollAtMs: 0,
      polling: false,
      networkFailures: 0,
      status: 'pending',
      accountLabel: undefined,
    })

    return {
      loginId: id,
      region: this.region.key,
      provider: this.region.provider,
      userCode,
      verificationUri,
      verificationUriComplete,
      qrDataUrl: qrDataUrl(verificationUriComplete),
      expiresInSec,
      intervalMs: Math.max(1000, Math.round(intervalSec * 1000)),
      expiresAtMs: startedAtMs + expiresInSec * 1000,
    }
  }

  /**
   * One poll step. The browser calls this about every 2.5 s; the Host
   * additionally throttles upstream calls to the server-provided interval.
   * @param {unknown} loginId
   * @returns {Promise<{ status: string, error?: string, provider?: string, accountLabel?: string }>}
   */
  async poll(loginId) {
    const session = this.sessions.get(typeof loginId === 'string' ? loginId : '')
    if (session === undefined) {
      return { status: 'unknown', error: '登录会话不存在或已过期，请重新发起登录' }
    }
    if (session.status === 'done') {
      return { status: 'done', provider: this.region.provider, accountLabel: session.accountLabel }
    }
    if (session.status === 'denied') return { status: 'denied', error: '授权已被拒绝，请重新发起登录' }
    if (session.status === 'error') return { status: 'error', error: session.error ?? '登录失败' }
    const now = this.now()
    if (now > session.expiresAtMs) {
      session.status = 'expired'
      return { status: 'expired', error: '二维码已过期，请重新发起登录' }
    }
    if (session.polling || now < session.nextPollAtMs) return { status: 'pending' }

    session.polling = true
    try {
      const form = new URLSearchParams({
        grant_type: DEVICE_GRANT_TYPE,
        [session.pollAsUserCode ? 'user_code' : 'device_code']: session.deviceCode,
        client_id: CLIENT_ID,
        code_verifier: session.verifier,
      })
      let response
      let raw
      try {
        response = await this.fetchImpl(`${this.region.accountOrigin}/oauth2/token`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: form,
          signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
        })
        raw = await response.text().catch(() => '')
      } catch (error) {
        session.networkFailures += 1
        session.nextPollAtMs = this.now() + 2_000
        if (session.networkFailures >= NETWORK_FAILURE_LIMIT) {
          session.status = 'error'
          session.error = `无法连接 MiniMax 登录服务：${error?.message ?? error}`
          return { status: 'error', error: session.error }
        }
        return { status: 'pending' }
      }
      session.nextPollAtMs = this.now() + session.intervalMs
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        body = undefined
      }
      const oauthError = textOf(body?.error)
      const pollStatus = textOf(body?.status)

      if (oauthError === 'authorization_pending' || pollStatus === 'pending') {
        session.networkFailures = 0
        return { status: 'pending' }
      }
      if (oauthError === 'slow_down' || pollStatus === 'slow_down') {
        session.networkFailures = 0
        session.intervalMs += 5_000
        session.nextPollAtMs = this.now() + session.intervalMs
        return { status: 'pending' }
      }
      if (oauthError === 'access_denied' || pollStatus === 'denied' || pollStatus === 'access_denied') {
        session.status = 'denied'
        return { status: 'denied', error: '授权已被拒绝，请重新发起登录' }
      }
      if (oauthError === 'expired_token' || pollStatus === 'expired' || pollStatus === 'expired_token') {
        session.status = 'expired'
        return { status: 'expired', error: '二维码已过期，请重新发起登录' }
      }
      if (response.status >= 500) {
        // Server-side hiccup: keep the session alive and retry on the next tick.
        return { status: 'pending' }
      }
      if (response.ok) {
        const accessToken = textOf(body?.access_token)
        const refreshToken = textOf(body?.refresh_token)
        const tokenType = typeof body?.token_type === 'string' ? body.token_type.toLowerCase() : 'bearer'
        const expiresIn = positiveNumber(body?.expires_in)
        if (accessToken === undefined || refreshToken === undefined || expiresIn === undefined || tokenType !== 'bearer') {
          session.status = 'error'
          session.error = 'MiniMax 登录服务返回的令牌不完整'
          return { status: 'error', error: session.error }
        }
        const identityHash = await this.resolveIdentity?.({ accessToken }) ?? undefined
        let account = await this.store.addAccount({
          accessToken,
          refreshToken,
          expiresAtMs: this.now() + expiresIn * 1000,
          loginEpoch: randomUUID(),
          generation: 0,
          identityHash,
        })
        if (identityHash !== undefined && typeof this.store.attachIdentity === 'function') {
          const survivingId = await this.store.attachIdentity(account, identityHash)
          if (survivingId !== account.id) account = { ...account, id: survivingId, label: survivingId }
        }
        session.status = 'done'
        session.accountId = account.id
        session.accountLabel = credentialLabel(account)
        session.accessToken = undefined
        session.deviceCode = undefined
        session.verifier = undefined
        return {
          status: 'done',
          provider: this.region.provider,
          accountId: session.accountId,
          accountLabel: session.accountLabel,
        }
      }
      session.status = 'error'
      session.error = `MiniMax 登录失败（HTTP ${response.status}）：${describeOAuthBody(raw, body)}`
      return { status: 'error', error: session.error }
    } finally {
      session.polling = false
    }
  }

  /**
   * Forget a session (the user closed the dialog or pressed cancel). Any
   * grant already written to the vault stays; a device code left unused simply
   * expires upstream.
   * @param {unknown} loginId
   * @returns {{ ok: boolean }}
   */
  cancel(loginId) {
    const id = typeof loginId === 'string' ? loginId : ''
    this.sessions.delete(id)
    return { ok: true }
  }
}
