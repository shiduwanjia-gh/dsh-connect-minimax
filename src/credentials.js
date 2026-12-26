/**
 * MiniMax Code (mcode) credentials.
 *
 * The desktop app stores its OAuth grant as plain JSON under
 * `~/.minimax/auth/<env>/<region>/mcode-public/auth.json`:
 *
 *   { "records": { "com.minimax.mcode.oauth...\0<account>": { accessToken, refreshToken, expiresAtMs, ... } } }
 *
 * This store only READS that file. Tokens refreshed by this plugin are written
 * to the plugin's own vault under DSH_HOME, so the desktop app's file is never
 * modified. Every request re-reads both files and keeps the fresher grant per
 * account, so a token the desktop app just refreshed is picked up without a
 * restart. One account file may hold several accounts; all of them form the
 * pool, and the route rotates to the next account when one is rate limited or
 * its grant is rejected.
 */

import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { LlmError } from '@deepseek-ai/dsh-llm'

export const CLIENT_ID = 'mcode-public'
export const SCOPE = 'agent.default'
export const AUDIENCE = 'agent-backend'

/** The OAuth endpoints and model hosts that belong to each MiniMax Code region. */
export const REGIONS = Object.freeze({
  cn: Object.freeze({
    key: 'cn',
    provider: 'minimax',
    displayName: 'MiniMax',
    accountOrigin: 'https://account.minimax.cn',
    cloudOrigin: 'https://code.minimax.cn',
    defaultBaseURL: 'https://agent.minimaxi.com/mavis/api/v1/llm/v1',
  }),
  en: Object.freeze({
    key: 'en',
    provider: 'minimax-global',
    displayName: 'MiniMax Global',
    accountOrigin: 'https://account.minimax.io',
    cloudOrigin: 'https://code.minimax.io',
    defaultBaseURL: 'https://agent.minimax.io/mavis/api/v1/llm/v1',
  }),
})

const REFRESH_TIMEOUT_MS = 20000

/**
 * Resolve the DSH home directory the same way the host does.
 * @returns {string}
 */
export function resolveDshHome() {
  const configured = process.env.DSH_HOME
  return configured && configured.trim() !== '' ? resolve(configured) : join(homedir(), '.dsh')
}

/**
 * Default desktop-app credential file for one region.
 * @param {'cn' | 'en'} regionKey - region key.
 * @returns {string}
 */
export function defaultAuthFile(regionKey) {
  return join(homedir(), '.minimax', 'auth', 'prod', regionKey, 'mcode-public', 'auth.json')
}

/**
 * Normalize plugin config into concrete, validated settings.
 * @param {Record<string, unknown>} [raw] - row config from cordis.patch.yml.
 * @returns {{ regionKey: 'cn' | 'en', region: typeof REGIONS.cn, authFile: string, vaultFile: string, baseURL: string, cloudOrigin: string, autoCheckin: boolean }}
 */
export function normalizeConfig(raw = {}) {
  const requested = String(raw.region ?? process.env.MINIMAX_CODE_REGION ?? 'cn').trim().toLowerCase()
  const regionKey = requested === 'en' || requested === 'global' ? 'en' : 'cn'
  const region = REGIONS[regionKey]

  const authFile = expandHome(
    firstNonEmpty(
      typeof raw.authFile === 'string' ? raw.authFile : undefined,
      process.env.MINIMAX_CODE_AUTH_FILE,
      defaultAuthFile(regionKey),
    ),
  )
  const vaultFile = expandHome(
    firstNonEmpty(
      typeof raw.vaultFile === 'string' ? raw.vaultFile : undefined,
      join(resolveDshHome(), 'minimax-vault', `${regionKey}.json`),
    ),
  )
  const baseURL = firstNonEmpty(
    typeof raw.baseURL === 'string' ? raw.baseURL : undefined,
    process.env.MINIMAX_CODE_BASE_URL,
    region.defaultBaseURL,
  ).replace(/\/+$/, '')

  // Tokens are sent to these origins, so by default they must belong to the
  // MiniMax service. `allowCustomEndpoint` is the explicit opt-out for a
  // self-hosted reverse proxy; the README documents the trust change.
  const allowCustomEndpoint = raw.allowCustomEndpoint === true
    || ['1', 'true', 'yes'].includes(String(process.env.MINIMAX_CODE_ALLOW_CUSTOM_ENDPOINT ?? '').trim().toLowerCase())
  if (!isHttpsUrl(baseURL, allowCustomEndpoint)) {
    throw new LlmError(
      `dsh-connect-minimax: baseURL 必须是 MiniMax 域名下的 https 地址，当前为 "${baseURL}"`
      + '（自建代理可显式设置 allowCustomEndpoint: true）',
      'INVALID_CONFIG',
    )
  }
  // The daily check-in lives on the desktop app's cloud origin (DOMAIN_URL):
  // https://code.minimax.cn/minimax-cloud/api/v1/signin/{status,claim}.
  const cloudOrigin = firstNonEmpty(
    typeof raw.cloudOrigin === 'string' ? raw.cloudOrigin : undefined,
    process.env.MINIMAX_CODE_CLOUD_ORIGIN,
    region.cloudOrigin,
  ).replace(/\/+$/, '')
  if (!isHttpsUrl(cloudOrigin, allowCustomEndpoint)) {
    throw new LlmError(
      `dsh-connect-minimax: cloudOrigin 必须是 MiniMax 域名下的 https 地址，当前为 "${cloudOrigin}"`
      + '（自建代理可显式设置 allowCustomEndpoint: true）',
      'INVALID_CONFIG',
    )
  }
  const autoCheckin = raw.autoCheckin === true
    || (typeof raw.autoCheckin === 'string' && raw.autoCheckin.trim().toLowerCase() === 'true')
    || ['1', 'true', 'yes'].includes(String(process.env.MINIMAX_CODE_AUTO_CHECKIN ?? '').trim().toLowerCase())
  return { regionKey, region, authFile, vaultFile, baseURL, cloudOrigin, autoCheckin, allowCustomEndpoint }
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function expandHome(path) {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return isAbsolute(path) ? path : resolve(path)
}

/** Service domains that may receive the account's bearer/refresh tokens. */
const SERVICE_DOMAINS = Object.freeze([
  'minimax.cn', 'minimax.io', 'minimax.com', 'minimaxi.com', 'minimax.chat',
])

function isServiceHost(hostname) {
  const host = String(hostname ?? '').toLowerCase()
  return SERVICE_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))
}

function isHttpsUrl(value, allowCustomHost = false) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
    return allowCustomHost || isServiceHost(url.hostname)
  } catch {
    return false
  }
}

/**
 * Short, non-reversible label for an account record key; never a token or a
 * raw account identifier in logs.
 * @param {string} key - credential record key.
 * @returns {string}
 */
export function accountLabel(key) {
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 8)
}

/**
 * Read the accounts currently stored by the MiniMax Code desktop app.
 * @param {string} authFile - absolute path to `auth.json`.
 * @returns {Array<{ key: string, accessToken: string, refreshToken: string, expiresAtMs: number, generation: number, loginEpoch?: string }>}
 */
export function readDesktopAccounts(authFile) {
  let raw
  try {
    raw = readFileSync(authFile, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const records = parsed && typeof parsed === 'object' ? parsed.records : undefined
  if (!records || typeof records !== 'object') return []
  const accounts = []
  for (const [key, record] of Object.entries(records)) {
    if (!record || typeof record !== 'object') continue
    if (typeof record.accessToken !== 'string' || record.accessToken.length === 0) continue
    accounts.push({
      key,
      accessToken: record.accessToken,
      refreshToken: typeof record.refreshToken === 'string' ? record.refreshToken : '',
      expiresAtMs: Number.isFinite(record.expiresAtMs) ? record.expiresAtMs : 0,
      generation: Number.isInteger(record.generation) ? record.generation : 0,
      ...(typeof record.loginEpoch === 'string' ? { loginEpoch: record.loginEpoch } : {}),
    })
  }
  return accounts
}

function normalizeVaultAccount(key, value) {
  if (!value || typeof value !== 'object') return undefined
  const accessToken = typeof value.accessToken === 'string' ? value.accessToken : ''
  const refreshToken = typeof value.refreshToken === 'string' ? value.refreshToken : ''
  if (accessToken === '' && refreshToken === '') return undefined
  return {
    key,
    accessToken,
    refreshToken,
    expiresAtMs: Number.isFinite(value.expiresAtMs) ? value.expiresAtMs : 0,
    generation: Number.isInteger(value.generation) ? value.generation : 0,
    ...(typeof value.loginEpoch === 'string' ? { loginEpoch: value.loginEpoch } : {}),
  }
}

function pickFresher(live, vaulted) {
  if (!vaulted) return live
  if (!live) return vaulted
  // The copy with the later expiry is the one most recently refreshed, no
  // matter which process refreshed it.
  return vaulted.expiresAtMs > live.expiresAtMs ? vaulted : live
}

/**
 * Credential store for one MiniMax Code region.
 */
export class MiniMaxCredentialStore {
  /**
   * @param {object} options
   * @param {typeof REGIONS.cn} options.region - region definition.
   * @param {string} options.authFile - desktop-app credential file (read only).
   * @param {string} options.vaultFile - this plugin's own refreshed-token vault.
   * @param {typeof fetch} [options.fetchImpl] - injectable fetch for tests.
   * @param {() => number} [options.now] - injectable clock.
   * @param {(message: string, ...rest: unknown[]) => void} [options.warn] - diagnostic sink.
   */
  constructor({ region, authFile, vaultFile, fetchImpl = fetch, now = () => Date.now(), warn = () => {} }) {
    this.region = region
    this.authFile = authFile
    this.vaultFile = vaultFile
    this.fetchImpl = fetchImpl
    this.now = now
    this.warn = warn
    this.refreshSkewMs = 120_000
    /** @type {Map<string, Promise<object>>} */
    this.inflight = new Map()
    this.writeChain = Promise.resolve()
  }

  /**
   * The desktop app's credential record key for this region:
   * `com.minimax.mcode.oauth.<env>.<region>\0<account>`, where `<account>` is
   * base64url(sha256(<authHome>\0mcode-public)) over the native auth-home path.
   * Using the same key makes a token obtained by the plugin's device login and
   * one written by the desktop app address the same account, so the fresher
   * grant wins on merge instead of the account appearing twice.
   * @returns {string}
   */
  recordKey() {
    const authHome = dirname(dirname(dirname(dirname(this.authFile))))
    const account = createHash('sha256').update(`${authHome}\0${CLIENT_ID}`).digest('base64url')
    return `com.minimax.mcode.oauth.prod.${this.region.key}\0${account}`
  }

  /**
   * Store a grant obtained from the device login in the plugin's vault.
   * @param {{ accessToken: string, refreshToken: string, expiresAtMs: number, loginEpoch?: string, generation?: number }} grant
   * @returns {Promise<{ key: string, accessToken: string, refreshToken: string, expiresAtMs: number, generation: number, loginEpoch?: string }>}
   */
  async addAccount({ accessToken, refreshToken, expiresAtMs, loginEpoch, generation = 0 }) {
    const account = {
      key: this.recordKey(),
      accessToken,
      refreshToken,
      expiresAtMs,
      generation,
      ...(typeof loginEpoch === 'string' ? { loginEpoch } : {}),
    }
    await this.persist(account)
    return account
  }

  /**
   * Token-free account summary for the settings card: merged desktop + vault
   * grants, newest expiry first.
   * @returns {Promise<{ accounts: Array<{ label: string, expiresAtMs: number, expired: boolean }>, authFile: string, error?: string }>}
   */
  async summarize() {
    let live = []
    let error
    try {
      live = readDesktopAccounts(this.authFile)
    } catch (failed) {
      error = failed?.message ?? String(failed)
    }
    const vault = await this.readVault()
    const merged = new Map()
    for (const account of live) merged.set(account.key, account)
    for (const [key, value] of Object.entries(vault)) {
      const vaulted = normalizeVaultAccount(key, value)
      if (!vaulted) continue
      merged.set(key, pickFresher(merged.get(key), vaulted))
    }
    const now = this.now()
    const accounts = [...merged.values()]
      .sort((a, b) => b.expiresAtMs - a.expiresAtMs)
      .map(account => ({
        label: accountLabel(account.key),
        expiresAtMs: account.expiresAtMs,
        expired: account.accessToken === '' || account.expiresAtMs <= now,
      }))
    return {
      accounts,
      authFile: this.authFile,
      ...(error === undefined ? {} : { error }),
    }
  }

  /**
   * Whether any stored account exists, without refreshing or doing network I/O.
   * Used by the model catalog to decide whether to advertise the route.
   * @returns {Promise<boolean>}
   */
  async hasAccounts() {
    try {
      if (readDesktopAccounts(this.authFile).length > 0) return true
    } catch {
      // fall through to the vault
    }
    const vault = await this.readVault()
    return Object.keys(vault).length > 0
  }

  /**
   * Ordered, usable grants for the next request: currently valid access tokens
   * first (longest expiry first), then grants refreshed on demand. Expired
   * grants are refreshed here; a refresh that fails for one account does not
   * hide the other accounts.
   * @param {AbortSignal} [signal]
   * @returns {Promise<Array<ReturnType<typeof normalizeVaultAccount>>>}
   */
  async candidates(signal) {
    let live
    try {
      live = readDesktopAccounts(this.authFile)
    } catch (error) {
      throw new LlmError(
        `dsh-connect-minimax: 读取 MiniMax Code 凭据失败（${this.authFile}）：${error?.message ?? error}`,
        'TRANSPORT',
        { cause: error },
      )
    }
    const vault = await this.readVault()
    const merged = new Map()
    for (const account of live) merged.set(account.key, account)
    for (const [key, value] of Object.entries(vault)) {
      const vaulted = normalizeVaultAccount(key, value)
      if (!vaulted) continue
      merged.set(key, pickFresher(merged.get(key), vaulted))
    }
    if (merged.size === 0) {
      throw new LlmError(
        `dsh-connect-minimax: 未找到 MiniMax 账号。请先在 MiniMax Code 桌面端登录（凭据文件：${this.authFile}）`,
        'MISSING_CREDENTIAL',
      )
    }

    const now = this.now()
    const usable = []
    const stale = []
    for (const account of merged.values()) {
      if (account.accessToken && account.expiresAtMs - now > this.refreshSkewMs) usable.push(account)
      else stale.push(account)
    }
    stale.sort((a, b) => b.expiresAtMs - a.expiresAtMs)

    let refreshFailure
    for (const account of stale) {
      if (!account.refreshToken) continue
      try {
        usable.push(await this.refresh(account, signal))
      } catch (error) {
        refreshFailure ??= error
        this.warn(`dsh-connect-minimax: 账号 ${accountLabel(account.key)} 续期失败`, error)
      }
    }
    if (usable.length === 0) {
      throw refreshFailure ?? new LlmError(
        `dsh-connect-minimax: MiniMax 账号凭据已过期且没有可用的 refresh token；请重新登录 MiniMax Code 桌面端（${this.authFile}）`,
        'AUTH',
      )
    }
    usable.sort((a, b) => b.expiresAtMs - a.expiresAtMs)
    return usable
  }

  /**
   * Refresh one grant, deduplicating concurrent refreshes of the same account.
   * @param {ReturnType<typeof normalizeVaultAccount>} account
   * @param {AbortSignal} [signal]
   * @returns {Promise<ReturnType<typeof normalizeVaultAccount>>}
   */
  refresh(account, signal) {
    const existing = this.inflight.get(account.key)
    if (existing) return existing
    const task = this.refreshOnce(account, signal).finally(() => {
      this.inflight.delete(account.key)
    })
    this.inflight.set(account.key, task)
    return task
  }

  async refreshOnce(account, signal) {
    if (!account.refreshToken) {
      throw new LlmError('dsh-connect-minimax: 该账号缺少 refresh token，无法续期', 'AUTH')
    }
    const endpoint = `${this.region.accountOrigin}/oauth2/token`
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: account.refreshToken,
      client_id: CLIENT_ID,
      scope: SCOPE,
      audience: AUDIENCE,
    })
    const timeout = AbortSignal.timeout(REFRESH_TIMEOUT_MS)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        // The form body carries the refresh token; never follow a redirect.
        redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: form,
        signal: combined,
      })
    } catch (error) {
      if (signal?.aborted) {
        throw new LlmError('dsh-connect-minimax: token 续期已取消', 'ABORTED', { cause: error })
      }
      throw new LlmError(
        `dsh-connect-minimax: token 续期请求失败：${error?.message ?? error}`,
        'TRANSPORT',
        { cause: error },
      )
    }
    const text = await response.text().catch(() => '')
    let body
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    if (!response.ok || !body || typeof body.access_token !== 'string' || body.access_token.length === 0) {
      const detail = body?.error_description ?? body?.error ?? body?.message ?? text.slice(0, 200)
      throw new LlmError(
        `dsh-connect-minimax: token 续期失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}。请在 MiniMax Code 桌面端重新登录。`,
        'AUTH',
        { status: response.status },
      )
    }
    const expiresIn = Number(body.expires_in)
    if (!(expiresIn > 0)) {
      throw new LlmError('dsh-connect-minimax: token 续期响应缺少 expires_in', 'MALFORMED_RESPONSE')
    }
    const tokenType = typeof body.token_type === 'string' ? body.token_type.toLowerCase() : 'bearer'
    if (tokenType !== 'bearer') {
      throw new LlmError('dsh-connect-minimax: token 续期响应不是 bearer 类型', 'MALFORMED_RESPONSE')
    }
    const next = {
      key: account.key,
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' && body.refresh_token !== ''
        ? body.refresh_token
        : account.refreshToken,
      expiresAtMs: this.now() + expiresIn * 1000,
      generation: (Number.isInteger(account.generation) ? account.generation : 0) + 1,
      ...(typeof account.loginEpoch === 'string' ? { loginEpoch: account.loginEpoch } : {}),
    }
    try {
      await this.persist(next)
    } catch (error) {
      this.warn('dsh-connect-minimax: 写入续期凭据库失败，本次请求继续使用新 token', error)
    }
    return next
  }

  async readVault() {
    try {
      const raw = await readFile(this.vaultFile, 'utf8')
      const parsed = JSON.parse(raw)
      const accounts = parsed && typeof parsed === 'object' ? parsed.accounts : undefined
      return accounts && typeof accounts === 'object' && !Array.isArray(accounts) ? accounts : {}
    } catch {
      return {}
    }
  }

  persist(account) {
    // Serialize this process's own vault writes; other processes are not
    // coordinated (only this plugin writes this file).
    const task = this.writeChain.then(async () => {
      const accounts = await this.readVault()
      accounts[account.key] = {
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
        expiresAtMs: account.expiresAtMs,
        generation: account.generation,
        ...(account.loginEpoch === undefined ? {} : { loginEpoch: account.loginEpoch }),
        updatedAtMs: this.now(),
      }
      await mkdir(dirname(this.vaultFile), { recursive: true, mode: 0o700 })
      const temporary = `${this.vaultFile}.${process.pid}.tmp`
      await writeFile(temporary, `${JSON.stringify({ version: 1, region: this.region.key, accounts }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      await rename(temporary, this.vaultFile)
    })
    this.writeChain = task.catch(() => {})
    return task
  }
}
