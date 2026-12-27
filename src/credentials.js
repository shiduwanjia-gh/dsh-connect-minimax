/**
 * MiniMax Code (mcode) credentials and account pool.
 *
 * The desktop app stores its OAuth grants as plain JSON under
 * `~/.minimax/auth/<env>/<region>/mcode-public/auth.json`:
 *
 *   { "records": { "com.minimax.mcode.oauth...\0<account>": { accessToken, refreshToken, expiresAtMs, ... } } }
 *
 * This store only READS that file. Tokens refreshed or added by this plugin are
 * written to the plugin's own vault under DSH_HOME, so the desktop app's file
 * is never modified. Every request re-reads both sources and keeps the fresher
 * grant per account, so a token the desktop app just refreshed is picked up
 * without a restart.
 *
 * One region can hold several accounts (the desktop file may carry more than
 * one record, and the plugin's QR sign-in adds more). They form an **account
 * pool**:
 *
 *   - every account has a short, token-free id (`accountLabel` of its record
 *     key, or a hash of its upstream user id);
 *   - pool settings live in the vault (`pool.enabled`, `pool.memberIds`,
 *     `pool.preferredAccountId`); members are explicitly checked, nothing is
 *     implied by "this account exists";
 *   - with the pool enabled, requests go to the ordered members and the route
 *     fails over to the next one; with the pool disabled only the selected
 *     account is used;
 *   - failure observations (rate limit, exhausted credits, rejected grant)
 *     are kept in the vault so the next request starts from a usable account.
 *
 * Vault schema (version 2):
 *
 *   {
 *     "version": 2, "region": "cn",
 *     "accounts": { "<id>": { accessToken, refreshToken, expiresAtMs, generation,
 *                              loginEpoch?, source, addedAtMs, updatedAtMs, identityHash? } },
 *     "pool": { "enabled": false, "memberIds": [], "preferredAccountId": null },
 *     "observations": { "<id>": { state, untilMs, reason, code, credits, checkin } },
 *     "hiddenDesktopIds": []
 *   }
 *
 * A version-1 vault (accounts keyed by the raw record key) is migrated on read.
 */

import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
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
const VAULT_VERSION = 2
/** A credit snapshot older than this no longer influences pool ordering. */
export const CREDIT_FRESH_MS = 10 * 60_000
/** Credits expiring within this window are spent first. */
export const EXPIRING_SOON_MS = 3 * 24 * 60 * 60_000
const RATE_LIMIT_FALLBACK_MS = 5 * 60_000
const TRANSIENT_FALLBACK_MS = 10 * 60_000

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
 * Display label for a credential object (new shape carries `label`, legacy
 * test fixtures only carry `key`).
 * @param {{ label?: string, key?: string } | undefined} credential
 * @returns {string}
 */
export function credentialLabel(credential) {
  if (credential !== undefined && credential !== null) {
    if (typeof credential.label === 'string' && credential.label !== '') return credential.label
    if (typeof credential.key === 'string' && credential.key !== '') return accountLabel(credential.key)
  }
  return ''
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

/* ------------------------------------------------------------------ */
/* Vault state                                                         */
/* ------------------------------------------------------------------ */

function emptyPool() {
  return { enabled: false, memberIds: [], preferredAccountId: null }
}

function emptyState(regionKey) {
  return {
    version: VAULT_VERSION,
    region: regionKey,
    accounts: {},
    pool: emptyPool(),
    observations: {},
    hiddenDesktopIds: [],
    // null = not chosen yet (falls back to the config `autoCheckin` flag)
    autoCheckin: null,
    autoCheckinLast: null,
  }
}

function normalizeStoredAccount(id, value) {
  if (!value || typeof value !== 'object') return undefined
  const accessToken = typeof value.accessToken === 'string' ? value.accessToken : ''
  const refreshToken = typeof value.refreshToken === 'string' ? value.refreshToken : ''
  if (accessToken === '' && refreshToken === '') return undefined
  return {
    id,
    label: id,
    accessToken,
    refreshToken,
    expiresAtMs: Number.isFinite(value.expiresAtMs) ? value.expiresAtMs : 0,
    generation: Number.isInteger(value.generation) ? value.generation : 0,
    ...(typeof value.loginEpoch === 'string' ? { loginEpoch: value.loginEpoch } : {}),
    source: value.source === 'login' ? 'login' : 'desktop',
    addedAtMs: Number.isFinite(value.addedAtMs) ? value.addedAtMs : 0,
    updatedAtMs: Number.isFinite(value.updatedAtMs) ? value.updatedAtMs : 0,
    ...(typeof value.identityHash === 'string' && value.identityHash !== '' ? { identityHash: value.identityHash } : {}),
  }
}

function normalizeState(parsed, regionKey) {
  const state = emptyState(regionKey)
  if (!parsed || typeof parsed !== 'object') return state

  if (parsed.accounts && typeof parsed.accounts === 'object') {
    for (const [key, value] of Object.entries(parsed.accounts)) {
      if (!value || typeof value !== 'object') continue
      // Version 1 keyed accounts by the raw record key; version 2 by account id.
      const id = key.includes('\0') ? accountLabel(key) : key
      const normalized = normalizeStoredAccount(id, value)
      if (normalized) state.accounts[id] = normalized
    }
  }

  if (parsed.pool && typeof parsed.pool === 'object') {
    state.pool = {
      enabled: parsed.pool.enabled === true,
      memberIds: Array.isArray(parsed.pool.memberIds)
        ? [...new Set(parsed.pool.memberIds.filter(id => typeof id === 'string' && id !== ''))]
        : [],
      preferredAccountId: typeof parsed.pool.preferredAccountId === 'string' && parsed.pool.preferredAccountId !== ''
        ? parsed.pool.preferredAccountId
        : null,
    }
  }

  if (parsed.observations && typeof parsed.observations === 'object') {
    for (const [id, observation] of Object.entries(parsed.observations)) {
      if (observation && typeof observation === 'object') state.observations[id] = { ...observation }
    }
  }

  if (Array.isArray(parsed.hiddenDesktopIds)) {
    state.hiddenDesktopIds = [...new Set(parsed.hiddenDesktopIds.filter(id => typeof id === 'string' && id !== ''))]
  }

  // Auto check-in is a per-profile setting stored in the vault so it can be
  // toggled from the settings card without editing cordis.patch.yml.
  // `null` means "never chosen here" and lets the config flag decide.
  state.autoCheckin = typeof parsed.autoCheckin === 'boolean' ? parsed.autoCheckin : null
  if (parsed.autoCheckinLast && typeof parsed.autoCheckinLast === 'object') {
    const last = parsed.autoCheckinLast
    state.autoCheckinLast = {
      atMs: Number.isFinite(last.atMs) ? last.atMs : 0,
      day: typeof last.day === 'string' ? last.day : '',
      claimed: Number.isFinite(last.claimed) ? last.claimed : 0,
      accounts: Number.isFinite(last.accounts) ? last.accounts : 0,
      failed: Number.isFinite(last.failed) ? last.failed : 0,
      ...(typeof last.error === 'string' && last.error !== '' ? { error: last.error } : {}),
    }
  }
  return state
}

function pickFresher(live, vaulted) {
  if (!vaulted) return live
  if (!live) return vaulted
  // The copy with the later expiry is the one most recently refreshed, no
  // matter which process refreshed it.
  return vaulted.expiresAtMs > live.expiresAtMs ? vaulted : live
}

/* ------------------------------------------------------------------ */
/* Pool ordering                                                       */
/* ------------------------------------------------------------------ */

/**
 * Whether an account is outside any failure window right now.
 * `exhausted` (credits) and `invalid` (rejected grant) stay out until a later
 * credit read or a fresh sign-in clears them.
 * @param {{ id: string }} account
 * @param {Record<string, any>} observations
 * @param {number} now
 */
export function isAccountAvailable(account, observations, now = Date.now()) {
  const observation = observations?.[account.id]
  if (observation === undefined) return true
  if (observation.state === 'invalid' || observation.state === 'exhausted') return false
  if (observation.state === 'cooling' || observation.state === 'error') {
    return !(Number.isFinite(observation.untilMs) && observation.untilMs > now)
  }
  return true
}

/**
 * Deterministic pool order:
 *   1. available accounts before failed ones;
 *   2. credits expiring within 3 days first (soonest expiry first);
 *   3. higher remaining credits first (fresh reading only);
 *   4. later credential expiry first;
 *   5. account id, so the order is total and stable.
 * @param {Array<{ id: string, expiresAtMs: number }>} accounts
 * @param {Record<string, any>} observations
 * @param {number} [now]
 */
export function orderAccounts(accounts, observations, now = Date.now()) {
  const score = (account) => {
    const observation = observations?.[account.id]
    const credits = observation?.credits
    const fresh = credits !== undefined && Number.isFinite(credits.fetchedAtMs) && now - credits.fetchedAtMs <= CREDIT_FRESH_MS
    const expiring = fresh
      && Number.isFinite(credits.nextExpireAtMs)
      && credits.nextExpireAtMs > now
      && credits.nextExpireAtMs <= now + EXPIRING_SOON_MS
    return {
      available: isAccountAvailable(account, observations, now) ? 0 : 1,
      expiring: expiring ? 0 : 1,
      nextExpireAtMs: expiring ? credits.nextExpireAtMs : Number.POSITIVE_INFINITY,
      totalRemaining: fresh && Number.isFinite(credits.totalRemaining) ? credits.totalRemaining : Number.NEGATIVE_INFINITY,
      expiresAtMs: Number.isFinite(account.expiresAtMs) ? account.expiresAtMs : 0,
      id: account.id,
    }
  }
  return [...accounts].sort((a, b) => {
    const left = score(a)
    const right = score(b)
    return left.available - right.available
      || left.expiring - right.expiring
      || left.nextExpireAtMs - right.nextExpireAtMs
      || right.totalRemaining - left.totalRemaining
      || right.expiresAtMs - left.expiresAtMs
      || left.id.localeCompare(right.id)
  })
}

/**
 * Which accounts may serve a request, in order.
 * - pool enabled with members: the members, available ones first; if every
 *   member is in a failure window, the ordered members still stand as a last
 *   resort (never an empty candidate list);
 * - pool disabled, or enabled without members: one account — the preferred
 *   one, otherwise the freshest credential (longest remaining validity). No
 *   automatic rotation: with the pool off the plugin never picks for you.
 * @param {Array<any>} accounts
 * @param {{ enabled?: boolean, memberIds?: string[], preferredAccountId?: string | null }} settings
 * @param {Record<string, any>} observations
 * @param {number} [now]
 */
export function selectPoolAccounts(accounts, settings, observations, now = Date.now()) {
  const byId = new Map(accounts.map(account => [account.id, account]))
  const preferred = typeof settings?.preferredAccountId === 'string'
    ? byId.get(settings.preferredAccountId)
    : undefined
  const members = (Array.isArray(settings?.memberIds) ? settings.memberIds : [])
    .map(id => byId.get(id))
    .filter(account => account !== undefined)

  if (settings?.enabled === true && members.length > 0) {
    const ordered = orderAccounts(members, observations, now)
    const available = ordered.filter(account => isAccountAvailable(account, observations, now))
    return available.length > 0 ? available : ordered
  }

  const chosen = preferred
    ?? [...accounts].sort((a, b) => (b.expiresAtMs ?? 0) - (a.expiresAtMs ?? 0) || a.id.localeCompare(b.id))[0]
  return chosen === undefined ? [] : [chosen]
}

/* ------------------------------------------------------------------ */
/* Credential store                                                    */
/* ------------------------------------------------------------------ */

/**
 * Credential store for one MiniMax Code region, including its account pool.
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
   * @param {boolean} [options.autoCheckinDefault] - what the vault switch means before the user sets it (config `autoCheckin`).
   */
  constructor({ region, authFile, vaultFile, fetchImpl = fetch, now = () => Date.now(), warn = () => {}, autoCheckinDefault = false }) {
    this.region = region
    this.authFile = authFile
    this.vaultFile = vaultFile
    this.fetchImpl = fetchImpl
    this.now = now
    this.warn = warn
    this.autoCheckinDefault = autoCheckinDefault === true
    this.refreshSkewMs = 120_000
    /** @type {Map<string, Promise<object>>} */
    this.inflight = new Map()
    this.writeChain = Promise.resolve()
  }

  /**
   * The desktop app's credential record key for this region:
   * `com.minimax.mcode.oauth.<env>.<region>\0<account>`, where `<account>` is
   * base64url(sha256(<authHome>\0mcode-public)) over the native auth-home path.
   * The desktop record's account id is `accountLabel(recordKey)`.
   * @returns {string}
   */
  recordKey() {
    const authHome = dirname(dirname(dirname(dirname(this.authFile))))
    const account = createHash('sha256').update(`${authHome}\0${CLIENT_ID}`).digest('base64url')
    return `com.minimax.mcode.oauth.prod.${this.region.key}\0${account}`
  }

  async readVaultState() {
    try {
      const raw = await readFile(this.vaultFile, 'utf8')
      return normalizeState(JSON.parse(raw), this.region.key)
    } catch {
      return emptyState(this.region.key)
    }
  }

  async writeVaultState(state) {
    await mkdir(dirname(this.vaultFile), { recursive: true, mode: 0o700 })
    const temporary = `${this.vaultFile}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, this.vaultFile)
  }

  /**
   * Serialized read-modify-write of the vault file. `mutator` receives the
   * normalized state and may change it in place; its return value is passed
   * through.
   * @template T
   * @param {(state: ReturnType<typeof emptyState>) => T | Promise<T>} mutator
   * @returns {Promise<T>}
   */
  mutateState(mutator) {
    const task = this.writeChain.then(async () => {
      const state = await this.readVaultState()
      const result = await mutator(state)
      await this.writeVaultState(state)
      return result
    })
    this.writeChain = task.catch(() => {})
    return task
  }

  /**
   * Merge the desktop file (read-only) with the plugin vault.
   * Hidden desktop ids are skipped; a desktop record's tokens win over the
   * vault copy only when they expire later.
   */
  async snapshotAccounts() {
    let live = []
    let error
    try {
      live = readDesktopAccounts(this.authFile)
    } catch (failed) {
      error = failed?.message ?? String(failed)
    }
    const state = await this.readVaultState()
    const hidden = new Set(state.hiddenDesktopIds)
    const merged = new Map()

    for (const account of live) {
      const id = accountLabel(account.key)
      if (hidden.has(id)) continue
      const stored = state.accounts[id]
      const desktop = {
        id,
        label: id,
        source: 'desktop',
        addedAtMs: stored?.addedAtMs ?? 0,
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
        expiresAtMs: account.expiresAtMs,
        generation: account.generation,
        ...(account.loginEpoch === undefined ? {} : { loginEpoch: account.loginEpoch }),
        ...(stored?.identityHash === undefined ? {} : { identityHash: stored.identityHash }),
      }
      merged.set(id, pickFresher(desktop, stored ? { ...stored, label: id } : undefined))
    }

    for (const [id, stored] of Object.entries(state.accounts)) {
      if (merged.has(id) || hidden.has(id)) continue
      merged.set(id, { ...stored, label: id })
    }

    return { accounts: [...merged.values()], state, error }
  }

  /**
   * Token-free metadata for every visible account, freshest expiry first.
   * @returns {Promise<Array<{ id: string, label: string, source: 'desktop' | 'login', expiresAtMs: number, expired: boolean, updatedAtMs: number, addedAtMs: number, hasRefreshToken: boolean, identityKnown: boolean }>>}
   */
  async listAccounts() {
    const { accounts } = await this.snapshotAccounts()
    const now = this.now()
    return accounts
      .map(account => ({
        id: account.id,
        label: account.label,
        source: account.source === 'login' ? 'login' : 'desktop',
        expiresAtMs: account.expiresAtMs,
        expired: account.accessToken === '' || account.expiresAtMs <= now,
        updatedAtMs: account.updatedAtMs ?? 0,
        addedAtMs: account.addedAtMs ?? 0,
        hasRefreshToken: typeof account.refreshToken === 'string' && account.refreshToken !== '',
        identityKnown: typeof account.identityHash === 'string' && account.identityHash !== '',
      }))
      .sort((a, b) => b.expiresAtMs - a.expiresAtMs || a.id.localeCompare(b.id))
  }

  /**
   * Token-free account summary for the settings card: merged desktop + vault
   * grants, newest expiry first.
   * @returns {Promise<{ accounts: Array<{ id: string, label: string, source: string, expiresAtMs: number, expired: boolean }>, authFile: string, error?: string }>}
   */
  async summarize() {
    const { accounts, error } = await this.snapshotAccounts()
    const now = this.now()
    return {
      accounts: [...accounts]
        .sort((a, b) => b.expiresAtMs - a.expiresAtMs || a.id.localeCompare(b.id))
        .map(account => ({
          id: account.id,
          label: account.label,
          source: account.source === 'login' ? 'login' : 'desktop',
          expiresAtMs: account.expiresAtMs,
          expired: account.accessToken === '' || account.expiresAtMs <= now,
        })),
      authFile: this.authFile,
      ...(error === undefined ? {} : { error }),
    }
  }

  /**
   * Whether any stored account exists, without refreshing or doing network I/O.
   * @returns {Promise<boolean>}
   */
  async hasAccounts() {
    const { accounts } = await this.snapshotAccounts()
    return accounts.length > 0
  }

  /** Number of desktop accounts hidden by "remove". */
  async hiddenCount() {
    return (await this.readVaultState()).hiddenDesktopIds.length
  }

  /**
   * Add (or update) a grant obtained from the device login. When the upstream
   * user id is known (`identityHash`), an existing account with the same
   * identity is updated instead of duplicated — including a hidden desktop
   * account, which is revived by the fresh sign-in.
   * @param {{ accessToken: string, refreshToken: string, expiresAtMs: number, loginEpoch?: string, generation?: number, identityHash?: string }} grant
   * @returns {Promise<{ id: string, label: string, accessToken: string, refreshToken: string, expiresAtMs: number, generation: number, loginEpoch?: string, source: string }>}
   */
  async addAccount({ accessToken, refreshToken, expiresAtMs, loginEpoch, generation = 0, identityHash }) {
    const snapshot = await this.snapshotAccounts()
    const state = snapshot.state
    let existing
    if (typeof identityHash === 'string' && identityHash !== '') {
      const all = new Map()
      for (const [id, stored] of Object.entries(state.accounts)) all.set(id, stored)
      for (const account of snapshot.accounts) {
        if (!all.has(account.id)) all.set(account.id, account)
      }
      try {
        for (const account of readDesktopAccounts(this.authFile)) {
          const id = accountLabel(account.key)
          if (!all.has(id)) all.set(id, { ...account, id, label: id, source: 'desktop', addedAtMs: 0 })
        }
      } catch { /* unreadable desktop file: still allow a fresh account */ }
      for (const [id, candidate] of all) {
        if (candidate.identityHash === identityHash) {
          existing = { id, source: candidate.source === 'desktop' ? 'desktop' : 'login', addedAtMs: candidate.addedAtMs ?? 0 }
          break
        }
      }
    }

    const id = existing?.id ?? accountLabel(`login\0${identityHash ?? randomUUID()}`)
    const now = this.now()
    await this.mutateState((draft) => {
      const previous = draft.accounts[id]
      draft.accounts[id] = {
        accessToken,
        refreshToken,
        expiresAtMs,
        generation,
        ...(typeof loginEpoch === 'string' ? { loginEpoch } : {}),
        ...(typeof identityHash === 'string' && identityHash !== ''
          ? { identityHash }
          : previous?.identityHash === undefined ? {} : { identityHash: previous.identityHash }),
        source: previous?.source ?? existing?.source ?? 'login',
        addedAtMs: previous?.addedAtMs ?? existing?.addedAtMs ?? now,
        updatedAtMs: now,
      }
      draft.hiddenDesktopIds = draft.hiddenDesktopIds.filter(hiddenId => hiddenId !== id)
    })

    return {
      id,
      label: id,
      accessToken,
      refreshToken,
      expiresAtMs,
      generation,
      ...(typeof loginEpoch === 'string' ? { loginEpoch } : {}),
      ...(typeof identityHash === 'string' && identityHash !== '' ? { identityHash } : {}),
      source: existing?.source ?? 'login',
    }
  }

  /**
   * Record the hashed upstream identity for one account. If another account
   * already carries the same identity, the two are merged: the desktop slot
   * (when one of them is the desktop account) is kept, the fresher grant wins,
   * and pool membership / observations move with it.
   * @param {{ id: string, accessToken: string, refreshToken: string, expiresAtMs: number, generation?: number, loginEpoch?: string, source?: string, addedAtMs?: number }} credential
   * @param {string} identityHash
   * @returns {Promise<string>} the surviving account id.
   */
  async attachIdentity(credential, identityHash) {
    if (typeof identityHash !== 'string' || identityHash === '') return credential.id
    const snapshot = await this.snapshotAccounts()
    const all = new Map()
    for (const [id, stored] of Object.entries(snapshot.state.accounts)) all.set(id, { ...stored, id, label: id })
    for (const account of snapshot.accounts) {
      if (!all.has(account.id)) all.set(account.id, account)
    }
    const current = all.get(credential.id) ?? credential

    let keeper = current
    const dropped = []
    for (const candidate of all.values()) {
      if (candidate.identityHash !== identityHash || candidate.id === current.id) continue
      if (candidate.source === 'desktop' && keeper.source !== 'desktop') {
        dropped.push(keeper.id)
        keeper = candidate
      } else {
        dropped.push(candidate.id)
      }
    }

    let fresher = current
    for (const candidate of [credential, ...dropped.map(id => all.get(id))]) {
      if (candidate === undefined || candidate === null) continue
      if (typeof candidate.accessToken !== 'string' || candidate.accessToken === '') continue
      if (!Number.isFinite(fresher.expiresAtMs) || candidate.expiresAtMs > fresher.expiresAtMs) fresher = candidate
    }
    if (typeof fresher.accessToken !== 'string' || fresher.accessToken === '') {
      // Nothing carries a usable grant: keep whatever is already stored.
      fresher = current
    }
    if (typeof fresher.accessToken !== 'string' || fresher.accessToken === '') {
      await this.mutateState((draft) => {
        const keeperState = draft.accounts[keeper.id]
        if (keeperState !== undefined) {
          keeperState.identityHash = identityHash
          keeperState.updatedAtMs = this.now()
        }
      })
      return keeper.id
    }

    const keeperId = keeper.id
    const now = this.now()
    await this.mutateState((draft) => {
      const keeperState = draft.accounts[keeperId]
      for (const id of dropped) delete draft.accounts[id]
      draft.hiddenDesktopIds = draft.hiddenDesktopIds.filter(hiddenId => hiddenId !== keeperId)
      draft.accounts[keeperId] = {
        accessToken: fresher.accessToken,
        refreshToken: fresher.refreshToken,
        expiresAtMs: fresher.expiresAtMs,
        generation: Number.isInteger(fresher.generation) ? fresher.generation : 0,
        ...(typeof fresher.loginEpoch === 'string' ? { loginEpoch: fresher.loginEpoch } : {}),
        identityHash,
        source: keeper.source === 'desktop' ? 'desktop' : (keeperState?.source ?? keeper.source ?? 'login'),
        addedAtMs: keeperState?.addedAtMs ?? keeper.addedAtMs ?? now,
        updatedAtMs: now,
      }
      if (dropped.length > 0) {
        draft.pool.memberIds = [...new Set(draft.pool.memberIds.map(id => dropped.includes(id) ? keeperId : id))]
        if (dropped.includes(draft.pool.preferredAccountId)) draft.pool.preferredAccountId = keeperId
        for (const id of dropped) {
          if (draft.observations[id] !== undefined && draft.observations[keeperId] === undefined) {
            draft.observations[keeperId] = draft.observations[id]
          }
          delete draft.observations[id]
        }
      }
    })
    return keeperId
  }

  /**
   * Remove an account from the plugin's pool. A desktop account is additionally
   * hidden until "restore" (the desktop app's own file is never touched); its
   * vault record is kept so the hashed identity and a fresher grant survive and
   * a later sign-in of the same account revives the same slot.
   * @param {string} id
   */
  async removeAccount(id) {
    const desktopIds = new Set()
    try {
      for (const account of readDesktopAccounts(this.authFile)) desktopIds.add(accountLabel(account.key))
    } catch { /* ignore */ }
    const isDesktop = desktopIds.has(id)
    await this.mutateState((state) => {
      if (!isDesktop) delete state.accounts[id]
      delete state.observations[id]
      state.pool.memberIds = state.pool.memberIds.filter(member => member !== id)
      if (state.pool.preferredAccountId === id) state.pool.preferredAccountId = null
      if (isDesktop && !state.hiddenDesktopIds.includes(id)) state.hiddenDesktopIds.push(id)
    })
    return { ok: true, hidden: isDesktop }
  }

  /** Un-hide desktop accounts removed earlier ("重新检测账号"). */
  async restoreHidden() {
    const restored = await this.mutateState((state) => {
      const count = state.hiddenDesktopIds.length
      state.hiddenDesktopIds = []
      return count
    })
    return { ok: true, restored }
  }

  /** @returns {Promise<{ enabled: boolean, memberIds: string[], preferredAccountId: string | null }>} */
  async poolSettings() {
    const state = await this.readVaultState()
    return { ...state.pool, memberIds: [...state.pool.memberIds] }
  }

  /**
   * Update pool settings. Unknown account ids are ignored; `preferredAccountId:
   * null` clears the manual selection.
   * @param {{ enabled?: boolean, memberIds?: string[], preferredAccountId?: string | null }} patch
   */
  async setPoolSettings(patch = {}) {
    const snapshot = await this.snapshotAccounts()
    const known = new Set(snapshot.accounts.map(account => account.id))
    return this.mutateState((state) => {
      const next = { ...state.pool }
      if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
      if (Array.isArray(patch.memberIds)) {
        next.memberIds = [...new Set(patch.memberIds.filter(id => typeof id === 'string' && known.has(id)))]
      } else {
        next.memberIds = next.memberIds.filter(id => known.has(id))
      }
      if (patch.preferredAccountId === null) {
        next.preferredAccountId = null
      } else if (typeof patch.preferredAccountId === 'string') {
        next.preferredAccountId = known.has(patch.preferredAccountId) ? patch.preferredAccountId : null
      } else if (next.preferredAccountId !== null && !known.has(next.preferredAccountId)) {
        next.preferredAccountId = null
      }
      state.pool = next
      return { ...next, memberIds: [...next.memberIds] }
    })
  }

  /** @returns {Promise<Record<string, any>>} */
  async observations() {
    return { ...(await this.readVaultState()).observations }
  }

  /**
   * Record the last check-in outcome for one account (shown in the pool panel
   * and used by the daily check-in panel).
   * @param {string} id
   * @param {{ claimed?: boolean, dayNo?: number, points?: number, atMs?: number }} patch
   */
  async recordCheckin(id, patch) {
    await this.mutateState((state) => {
      const previous = state.observations[id] ?? {}
      state.observations[id] = {
        ...previous,
        checkin: {
          ...(previous.checkin ?? {}),
          ...patch,
          atMs: Number.isFinite(patch.atMs) ? patch.atMs : this.now(),
        },
        updatedAtMs: this.now(),
      }
    })
  }

  /**
   * Auto check-in toggle and the last background run summary.
   * @returns {Promise<{ enabled: boolean, last: { atMs: number, day: string, claimed: number, accounts: number, failed: number, error?: string } | null }>}
   */
  async autoCheckinSettings() {
    const state = await this.readVaultState()
    return {
      enabled: state.autoCheckin === null ? this.autoCheckinDefault : state.autoCheckin === true,
      last: state.autoCheckinLast === null ? null : { ...state.autoCheckinLast },
    }
  }

  /**
   * Enable or disable the background daily check-in. Stored in the vault so
   * the settings card can flip it without editing the profile patch.
   * @param {boolean} enabled
   */
  async setAutoCheckin(enabled) {
    return this.mutateState((state) => {
      state.autoCheckin = enabled === true
      return state.autoCheckin
    })
  }

  /**
   * Persist the summary of one background check-in run.
   * @param {{ atMs: number, day: string, claimed: number, accounts: number, failed: number, error?: string }} summary
   */
  async recordAutoCheckinRun(summary) {
    await this.mutateState((state) => {
      state.autoCheckinLast = {
        atMs: Number.isFinite(summary.atMs) ? summary.atMs : this.now(),
        day: typeof summary.day === 'string' ? summary.day : '',
        claimed: Number.isFinite(summary.claimed) ? summary.claimed : 0,
        accounts: Number.isFinite(summary.accounts) ? summary.accounts : 0,
        failed: Number.isFinite(summary.failed) ? summary.failed : 0,
        ...(typeof summary.error === 'string' && summary.error !== '' ? { error: summary.error } : {}),
      }
    })
  }

  /**
   * Merge a patch into one account's observation record. Keys whose value is
   * `undefined` are removed.
   * @param {string} id
   * @param {Record<string, any>} patch
   */
  async setObservation(id, patch) {
    await this.mutateState((state) => {
      const previous = state.observations[id] ?? {}
      const next = { ...previous, ...patch, updatedAtMs: this.now() }
      for (const key of Object.keys(patch)) {
        if (patch[key] === undefined) delete next[key]
      }
      state.observations[id] = next
    })
  }

  /**
   * Store a credit snapshot for one account. A positive balance also clears an
   * earlier `exhausted` mark (the account has credits again).
   * @param {string} id
   * @param {{ totalRemaining: number, freeRemaining: number, purchasedRemaining: number, nextExpireAtMs?: number }} credits
   */
  async recordCredits(id, credits) {
    const now = this.now()
    await this.mutateState((state) => {
      const previous = state.observations[id] ?? {}
      const next = { ...previous, credits: { ...credits, fetchedAtMs: now }, updatedAtMs: now }
      if (previous.state === 'exhausted' && credits.totalRemaining > 0) {
        next.state = 'ok'
        next.untilMs = 0
        delete next.reason
        delete next.code
      }
      state.observations[id] = next
    })
  }

  /**
   * Record an account-scoped failure so the next request can start elsewhere.
   * @param {string} id
   * @param {any} error - LlmError (or anything with a message/code).
   */
  async recordFailure(id, error) {
    const code = typeof error?.code === 'string' ? error.code : undefined
    const now = this.now()
    let state = 'error'
    let untilMs = now + TRANSIENT_FALLBACK_MS
    if (code === 'AUTH') {
      state = 'invalid'
      untilMs = 0
    } else if (code === 'QUOTA') {
      state = 'exhausted'
      untilMs = 0
    } else if (code === 'RATE_LIMIT') {
      state = 'cooling'
      const retryAfter = Number(error?.failure?.providerRetryAfterMs)
      untilMs = now + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : RATE_LIMIT_FALLBACK_MS)
    }
    const reason = error instanceof Error ? error.message : String(error)
    await this.setObservation(id, { state, untilMs, reason, ...(code === undefined ? {} : { code }) })
  }

  /** A successful request clears the account's failure window. */
  async recordSuccess(id) {
    await this.setObservation(id, { state: 'ok', untilMs: 0, reason: undefined, code: undefined })
  }

  /**
   * Resolve one account by id, refreshing its grant when it is near expiry.
   * @param {string} id
   * @param {AbortSignal} [signal]
   */
  async credentialFor(id, signal) {
    const { accounts } = await this.snapshotAccounts()
    const account = accounts.find(item => item.id === id)
    if (account === undefined) {
      throw new LlmError(`dsh-connect-minimax: 账号 ${id} 不存在`, 'MISSING_CREDENTIAL')
    }
    return this.resolveCredential(account, signal)
  }

  async resolveCredential(account, signal) {
    const now = this.now()
    if (account.accessToken !== '' && account.expiresAtMs - now > this.refreshSkewMs) return account
    if (typeof account.refreshToken !== 'string' || account.refreshToken === '') {
      if (account.accessToken !== '') return account
      throw new LlmError(
        `dsh-connect-minimax: 账号 ${account.label ?? account.id} 凭据已过期且没有可用的 refresh token；请重新登录`,
        'AUTH',
      )
    }
    return this.refresh(account, signal)
  }

  /**
   * Ordered, usable grants for the next request.
   *
   * With the pool enabled, the ordered members are tried in turn (available
   * accounts first); with the pool disabled only the selected account is
   * returned. Expired grants are refreshed here; a refresh that fails for one
   * account does not hide the other accounts.
   * @param {AbortSignal} [signal]
   */
  async candidates(signal) {
    const { accounts } = await this.snapshotAccounts()
    if (accounts.length === 0) {
      throw new LlmError(
        `dsh-connect-minimax: 未找到 MiniMax 账号。请先在 MiniMax Code 桌面端登录（凭据文件：${this.authFile}）`,
        'MISSING_CREDENTIAL',
      )
    }
    const state = await this.readVaultState()
    const selected = selectPoolAccounts(accounts, state.pool, state.observations, this.now())
    const credentials = []
    let failure
    for (const account of selected) {
      try {
        credentials.push(await this.resolveCredential(account, signal))
      } catch (error) {
        failure ??= error
        this.warn(`dsh-connect-minimax: 账号 ${account.label} 续期失败`, error)
        await this.recordFailure(account.id, error).catch(() => {})
      }
    }
    if (credentials.length === 0) {
      throw failure ?? new LlmError(
        `dsh-connect-minimax: MiniMax 账号凭据已过期且没有可用的 refresh token；请重新登录 MiniMax Code 桌面端（${this.authFile}）`,
        'AUTH',
      )
    }
    return credentials
  }

  /**
   * Refresh one grant, deduplicating concurrent refreshes of the same account.
   * @param {any} account
   * @param {AbortSignal} [signal]
   */
  refresh(account, signal) {
    const id = account.id ?? accountLabel(account.key ?? '')
    const existing = this.inflight.get(id)
    if (existing) return existing
    const task = this.refreshOnce({ ...account, id }, signal).finally(() => {
      this.inflight.delete(id)
    })
    this.inflight.set(id, task)
    return task
  }

  async refreshOnce(account, signal) {
    if (!account.refreshToken) {
      throw new LlmError(`dsh-connect-minimax: 账号 ${account.label ?? account.id} 缺少 refresh token，无法续期`, 'AUTH')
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
      id: account.id,
      label: account.label ?? account.id,
      source: account.source === 'login' ? 'login' : 'desktop',
      addedAtMs: account.addedAtMs ?? 0,
      ...(typeof account.identityHash === 'string' ? { identityHash: account.identityHash } : {}),
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' && body.refresh_token !== ''
        ? body.refresh_token
        : account.refreshToken,
      expiresAtMs: this.now() + expiresIn * 1000,
      generation: (Number.isInteger(account.generation) ? account.generation : 0) + 1,
      ...(typeof account.loginEpoch === 'string' ? { loginEpoch: account.loginEpoch } : {}),
    }
    try {
      await this.persistAccount(next)
    } catch (error) {
      this.warn('dsh-connect-minimax: 写入续期凭据库失败，本次请求继续使用新 token', error)
    }
    return next
  }

  /**
   * Persist one account's grant, preserving its pool metadata.
   * @param {any} account
   */
  persistAccount(account) {
    return this.mutateState((state) => {
      const previous = state.accounts[account.id]
      const now = this.now()
      state.accounts[account.id] = {
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
        expiresAtMs: account.expiresAtMs,
        generation: Number.isInteger(account.generation) ? account.generation : 0,
        ...(typeof account.loginEpoch === 'string' ? { loginEpoch: account.loginEpoch } : {}),
        ...(typeof account.identityHash === 'string' && account.identityHash !== ''
          ? { identityHash: account.identityHash }
          : previous?.identityHash === undefined ? {} : { identityHash: previous.identityHash }),
        source: previous?.source ?? (account.source === 'login' ? 'login' : 'desktop'),
        addedAtMs: previous?.addedAtMs ?? (Number.isFinite(account.addedAtMs) && account.addedAtMs > 0 ? account.addedAtMs : now),
        updatedAtMs: now,
      }
    })
  }
}
