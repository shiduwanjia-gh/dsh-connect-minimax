/**
 * Plugin-owned HTTP routes for the MiniMax sign-in card.
 *
 * The DSH web shell and these routes share one origin (http://127.0.0.1:<port>),
 * so a plain same-origin fetch works without tokens. Every route still enforces:
 *   - exact method;
 *   - a loopback peer address;
 *   - a loopback Host header (DNS-rebinding guard);
 *   - a loopback or absent Origin header (cross-site guard).
 *
 * The browser receives an opaque loginId and user-facing authorization data;
 * the device_code and PKCE verifier stay in the Host process.
 */

import { LlmError } from '@deepseek-ai/dsh-llm'
import { isAccountAvailable, orderAccounts } from './credentials.js'

export const ROUTE_PREFIX = '/plugins/dsh-connect-minimax'

export const ROUTES = Object.freeze({
  status: `${ROUTE_PREFIX}/status`,
  loginStart: `${ROUTE_PREFIX}/login/start`,
  loginPoll: `${ROUTE_PREFIX}/login/poll`,
  loginCancel: `${ROUTE_PREFIX}/login/cancel`,
  checkinStatus: `${ROUTE_PREFIX}/checkin/status`,
  checkinClaim: `${ROUTE_PREFIX}/checkin/claim`,
  overview: `${ROUTE_PREFIX}/overview`,
  pool: `${ROUTE_PREFIX}/pool`,
  poolCheckin: `${ROUTE_PREFIX}/pool/checkin`,
  poolTest: `${ROUTE_PREFIX}/pool/test`,
  poolRestore: `${ROUTE_PREFIX}/pool/restore`,
  accountRemove: `${ROUTE_PREFIX}/account/remove`,
  autoCheckin: `${ROUTE_PREFIX}/auto-checkin`,
  autoCheckinRun: `${ROUTE_PREFIX}/auto-checkin/run`,
})
/** Pool account ids accepted from a request body. */
function accountIdsOf(body) {
  return Array.isArray(body?.accountIds)
    ? body.accountIds.filter(id => typeof id === 'string' && id !== '')
    : []
}

/** One account id from a request body, or undefined. */
function accountIdOf(body) {
  return typeof body?.accountId === 'string' && body.accountId !== '' ? body.accountId : undefined
}

/** One account id from a URL query, or undefined. */
function queryAccountId(req) {
  try {
    const value = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('accountId')
    return typeof value === 'string' && value !== '' ? value : undefined
  } catch {
    return undefined
  }
}

const MAX_BODY_BYTES = 16 * 1024

function isLoopbackHostname(hostname) {
  const value = String(hostname ?? '').toLowerCase()
  return value === 'localhost'
    || value === '[::1]'
    || value === '::1'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)
}

/**
 * Decide whether a request may drive the sign-in routes.
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
export function isTrustedRequest(req) {
  const rawAddress = String(req.socket?.remoteAddress ?? '')
  const address = rawAddress.startsWith('::ffff:') ? rawAddress.slice(7) : rawAddress
  if (!(address === '::1' || address.startsWith('127.'))) return false
  let hostname
  try {
    hostname = new URL(`http://${String(req.headers.host ?? '')}`).hostname
  } catch {
    return false
  }
  if (!isLoopbackHostname(hostname)) return false
  const origin = req.headers.origin
  if (origin !== undefined) {
    try {
      const parsed = new URL(String(origin))
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
      if (!isLoopbackHostname(parsed.hostname)) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * Host authentication/trust gate. The DSH connection service is the authority:
 * it applies the Host/Origin fence and requires an authenticated browser
 * session or API credential. Without the service (or when it throws) the route
 * refuses the request; the explicit loopback check in `isTrustedRequest` is
 * additional defense in depth, never a fallback.
 * @param {any} ctx - context that owns the routes.
 * @param {import('node:http').IncomingMessage} req
 * @returns {401 | 403 | undefined}
 */
function connectionRejection(ctx, req) {
  let connection
  try {
    connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
  } catch {
    connection = undefined
  }
  if (connection === undefined || connection === null || typeof connection.requestRejection !== 'function') return 403
  try {
    const rejection = connection.requestRejection(req)
    if (rejection === undefined || rejection === 401 || rejection === 403) return rejection
    return 403
  } catch {
    return 403
  }
}

function sendJson(res, status, body) {
  if (res.headersSent) {
    try { res.end() } catch { /* client already gone */ }
    return
  }
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        fail(new LlmError('dsh-connect-minimax: 请求体过大', 'INVALID_REQUEST'))
        try { req.destroy() } catch { /* already closed */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('error', fail)
    req.on('end', () => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(text)
        resolve(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {})
      } catch {
        reject(new LlmError('dsh-connect-minimax: 请求体不是合法 JSON', 'INVALID_REQUEST'))
      }
    })
  })
}

function failureAnswer(error) {
  const message = error instanceof Error && error.message !== '' ? error.message : String(error)
  const code = error instanceof LlmError ? error.code : undefined
  if (code === 'RATE_LIMIT') return { status: 429, body: { error: message, code } }
  if (code === 'INVALID_REQUEST') return { status: 400, body: { error: message, code } }
  if (code === 'MALFORMED_RESPONSE') return { status: 502, body: { error: message, code } }
  // A provider/transport failure while talking to MiniMax is an upstream error,
  // not a bug in the Host, so answer 502 with the reason.
  if (code === 'AUTH' || code === 'TRANSPORT' || code === 'MALFORMED_RESPONSE' || code === 'TIMEOUT' || code === 'SERVER') {
    return { status: 502, body: { error: message, code } }
  }
  return { status: 500, body: { error: message } }
}

/**
 * Mount the sign-in routes on a context that has `webServer`.
 * Each registration is owned by that context's effect so a plugin reload
 * removes the routes before re-registering them.
 * @param {import('@deepseek-ai/cordis').Context & { webServer: { register(route: object): () => void } }} ctx
 * @param {{
 *   login: import('./device-login.js').MiniMaxDeviceLogin,
 *   store: import('./credentials.js').MiniMaxCredentialStore,
 *   checkin: import('./checkin.js').MiniMaxCheckin,
 *   account: import('./account.js').MiniMaxAccountInfo,
 *   autoCheckin?: ReturnType<typeof import('./checkin.js').createAutoCheckinRunner>,
 *   region: typeof import('./credentials.js').REGIONS.cn,
 *   onModelsChanged?: () => void,
 * }} deps
 */
export function registerMiniMaxRoutes(ctx, { login, store, checkin, account, autoCheckin, region, onModelsChanged }) {
  // DSH's exact-path route table is keyed by pathname only, so one path can
  // own only one handler. Paths that need two verbs (GET + POST /pool) use
  // `routeMethods` and dispatch on `req.method` inside the handler.
  const routeMethods = (methods, path, handle) => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        if (!methods.includes(req.method)) {
          sendJson(res, 405, { error: 'method-not-allowed' })
          return
        }
        const rejection = connectionRejection(ctx, req)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: rejection === 401 ? 'unauthorized' : 'forbidden' })
          return
        }
        if (!isTrustedRequest(req)) {
          sendJson(res, 403, { error: 'forbidden' })
          return
        }
        try {
          await handle(req, res)
        } catch (error) {
          const answer = failureAnswer(error)
          sendJson(res, answer.status, answer.body)
        }
      },
    }), `dsh-connect-minimax: route ${methods.join('/')} ${path}`)
  }
  const route = (method, path, handle) => routeMethods([method], path, handle)

  route('GET', ROUTES.status, async (_req, res) => {
    const summary = await store.summarize()
    let pool = { enabled: false, members: 0 }
    try {
      const settings = await store.poolSettings()
      pool = { enabled: settings.enabled === true, members: settings.memberIds.length }
    } catch { /* pool metadata is best effort */ }
    sendJson(res, 200, {
      region: region.key,
      provider: region.provider,
      displayName: region.displayName,
      hasAccounts: summary.accounts.length > 0,
      accounts: summary.accounts,
      authFile: summary.authFile,
      pool,
      ...(summary.error === undefined ? {} : { error: summary.error }),
    })
  })

  route('POST', ROUTES.loginStart, async (_req, res) => {
    const view = await login.start()
    sendJson(res, 200, view)
  })

  route('POST', ROUTES.loginPoll, async (req, res) => {
    const body = await readJsonBody(req)
    const outcome = await login.poll(body.loginId)
    if (outcome.status === 'done') {
      try { onModelsChanged?.() } catch { /* catalog notification is best effort */ }
    }
    sendJson(res, outcome.status === 'unknown' ? 404 : 200, outcome)
  })

  route('POST', ROUTES.loginCancel, async (req, res) => {
    const body = await readJsonBody(req)
    sendJson(res, 200, login.cancel(body.loginId))
  })

  // Daily check-in. Status is read-only; claim asks the server to grant the
  // current day's reward. The server refuses to grant the same local day twice
  // (claim_result 2), so a double click or a racing auto-check-in is harmless.
  // `?accountId=` targets one pool member instead of the route's current one.
  route('GET', ROUTES.checkinStatus, async (req, res) => {
    const accountId = queryAccountId(req)
    const view = await checkin.status(undefined, accountId === undefined ? {} : { accountId })
    sendJson(res, 200, view)
  })

  route('POST', ROUTES.checkinClaim, async (req, res) => {
    const body = await readJsonBody(req)
    const accountId = accountIdOf(body)
    const view = await checkin.claim(undefined, accountId === undefined ? {} : { accountId })
    sendJson(res, 200, view)
  })

  // Account overview: credit balance / expiry and plan, read-only. A failing
  // endpoint is reported under `errors` while the other part still renders.
  // `?accountId=` reads one pool member. With the account pool enabled the
  // snapshot covers every account and the balance is their sum, so the card
  // shows what the whole pool can spend.
  route('GET', ROUTES.overview, async (req, res) => {
    if (account === undefined) {
      sendJson(res, 200, {})
      return
    }
    const accountId = queryAccountId(req)
    if (accountId === undefined && typeof account.overviewPool === 'function') {
      try {
        const [settings, accounts] = await Promise.all([store.poolSettings(), store.listAccounts()])
        if (settings.enabled === true && accounts.length > 0) {
          sendJson(res, 200, await account.overviewPool(accounts, undefined))
          return
        }
      } catch { /* fall back to the single-account overview */ }
    }
    const view = await account.overview(undefined, accountId)
    sendJson(res, 200, view)
  })

  // ---- account pool -------------------------------------------------------
  // One snapshot for the settings card: every visible account (token-free),
  // its pool role, the last observation (failure / credits), and the settings.
  const poolView = async () => {
    const [accounts, settings, observations] = await Promise.all([
      store.listAccounts(),
      store.poolSettings(),
      store.observations(),
    ])
    const now = Date.now()
    const ordered = (settings.enabled && settings.memberIds.length > 0
      ? orderAccounts(accounts.filter(item => settings.memberIds.includes(item.id)), observations, now)
      : []).map(item => item.id)
    const hidden = typeof store.hiddenCount === 'function' ? await store.hiddenCount() : 0
    return {
      accounts: accounts.map((item) => {
        const observation = observations[item.id]
        const credits = observation?.credits
        return {
          ...item,
          member: settings.memberIds.includes(item.id),
          preferred: settings.preferredAccountId === item.id,
          position: ordered.indexOf(item.id),
          available: isAccountAvailable(item, observations, now),
          ...(observation === undefined ? {} : {
            state: observation.state ?? 'ok',
            untilMs: Number.isFinite(observation.untilMs) ? observation.untilMs : 0,
            reason: observation.reason ?? '',
            ...(credits === undefined ? {} : { credits }),
          }),
        }
      }),
      pool: { ...settings, memberIds: [...settings.memberIds], order: ordered },
      hidden,
    }
  }

  routeMethods(['GET', 'POST'], ROUTES.pool, async (req, res) => {
    if (req.method === 'GET') {
      sendJson(res, 200, await poolView())
      return
    }
    // Pool settings are edited in one validated write. Members are explicit:
    // an empty member list is valid and means "no automatic routing" — it
    // never falls back to "every account".
    const body = await readJsonBody(req)
    const patch = {}
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
    if (Array.isArray(body.memberIds)) patch.memberIds = accountIdsOf({ accountIds: body.memberIds })
    if (body.preferredAccountId === null || typeof body.preferredAccountId === 'string') {
      patch.preferredAccountId = body.preferredAccountId
    }
    await store.setPoolSettings(patch)
    sendJson(res, 200, await poolView())
  })

  // Batch check-in for explicitly checked members. Each account is asked for
  // its status first, so an already-claimed day never sends a write request;
  // a single account's failure marks only that row and never stops the batch.
  route('POST', ROUTES.poolCheckin, async (req, res) => {
    const body = await readJsonBody(req)
    const ids = accountIdsOf(body)
    if (ids.length === 0) {
      sendJson(res, 400, { error: '请先勾选要签到的账号', code: 'EMPTY_POOL' })
      return
    }
    const rows = []
    for (const accountId of ids) {
      try {
        const status = await checkin.status(undefined, { accountId })
        if (!status.claimable) {
          rows.push({
            accountId,
            accountLabel: status.accountLabel,
            status: status.claimedToday ? 'already' : 'unavailable',
          })
          continue
        }
        const result = await checkin.claim(undefined, { accountId })
        rows.push({
          accountId,
          accountLabel: result.accountLabel,
          status: result.claimed ? 'claimed' : result.result === 'unconfirmed' ? 'unconfirmed' : 'already',
          points: result.points,
          ...(result.claimed ? { expireAtMs: result.expireAtMs } : {}),
        })
        if (result.claimed) {
          await account?.credits(undefined, accountId).catch(() => {})
        }
      } catch (error) {
        rows.push({
          accountId,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    sendJson(res, 200, { rows })
  })

  // Batch availability test for checked members: a real (small) request per
  // account against one model, so the user sees which account can serve now.
  route('POST', ROUTES.poolTest, async (req, res) => {
    if (account === undefined) {
      sendJson(res, 400, { error: '当前组合没有账户服务' })
      return
    }
    const body = await readJsonBody(req)
    const ids = accountIdsOf(body)
    if (ids.length === 0) {
      sendJson(res, 400, { error: '请先勾选要测试的账号', code: 'EMPTY_POOL' })
      return
    }
    const model = typeof body.model === 'string' && body.model !== '' ? body.model : undefined
    const rows = []
    for (const accountId of ids) {
      try {
        const result = await account.test(accountId, model)
        rows.push({ accountId, ...result })
      } catch (error) {
        rows.push({ accountId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    sendJson(res, 200, { rows })
  })

  // Bring back desktop accounts removed earlier ("重新检测账号").
  route('POST', ROUTES.poolRestore, async (_req, res) => {
    await store.restoreHidden()
    sendJson(res, 200, await poolView())
  })

  // Remove one account from the plugin's pool. The desktop app's own login
  // file is never modified: a desktop account is hidden and can be restored.
  route('POST', ROUTES.accountRemove, async (req, res) => {
    const body = await readJsonBody(req)
    const accountId = accountIdOf(body)
    if (accountId === undefined) {
      sendJson(res, 400, { error: '缺少 accountId' })
      return
    }
    const result = await store.removeAccount(accountId)
    sendJson(res, 200, { ...result, view: await poolView() })
  })

  // ---- background daily check-in ------------------------------------------
  // The switch lives in the vault so the settings card can flip it without
  // editing the profile patch. GET returns the switch plus the last run's
  // summary; POST sets the switch; POST /auto-checkin/run runs one pass now
  // (even while the switch is off) and answers the run summary.
  const autoCheckinView = async () => {
    const settings = typeof store.autoCheckinSettings === 'function'
      ? await store.autoCheckinSettings()
      : { enabled: false, last: null }
    return { enabled: settings.enabled, last: settings.last ?? null }
  }

  routeMethods(['GET', 'POST'], ROUTES.autoCheckin, async (req, res) => {
    if (req.method === 'GET') {
      sendJson(res, 200, await autoCheckinView())
      return
    }
    const body = await readJsonBody(req)
    if (typeof body.enabled !== 'boolean') {
      sendJson(res, 400, { error: '缺少 enabled（true / false）' })
      return
    }
    if (typeof store.setAutoCheckin === 'function') await store.setAutoCheckin(body.enabled)
    sendJson(res, 200, await autoCheckinView())
  })

  route('POST', ROUTES.autoCheckinRun, async (_req, res) => {
    if (autoCheckin === undefined) {
      sendJson(res, 400, { error: '当前组合没有自动签到任务' })
      return
    }
    if (autoCheckin.isRunning()) {
      sendJson(res, 409, { error: '自动签到正在进行中，请稍后再试' })
      return
    }
    const summary = await autoCheckin.runNow()
    sendJson(res, 200, { summary: summary ?? null, ...(await autoCheckinView()) })
  })
}
