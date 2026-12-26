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

export const ROUTE_PREFIX = '/plugins/dsh-connect-minimax'

export const ROUTES = Object.freeze({
  status: `${ROUTE_PREFIX}/status`,
  loginStart: `${ROUTE_PREFIX}/login/start`,
  loginPoll: `${ROUTE_PREFIX}/login/poll`,
  loginCancel: `${ROUTE_PREFIX}/login/cancel`,
  checkinStatus: `${ROUTE_PREFIX}/checkin/status`,
  checkinClaim: `${ROUTE_PREFIX}/checkin/claim`,
})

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
 *   region: typeof import('./credentials.js').REGIONS.cn,
 *   onModelsChanged?: () => void,
 * }} deps
 */
export function registerMiniMaxRoutes(ctx, { login, store, checkin, region, onModelsChanged }) {
  const route = (method, path, handle) => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        if (req.method !== method) {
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
    }), `dsh-connect-minimax: route ${method} ${path}`)
  }

  route('GET', ROUTES.status, async (_req, res) => {
    const summary = await store.summarize()
    sendJson(res, 200, {
      region: region.key,
      provider: region.provider,
      displayName: region.displayName,
      hasAccounts: summary.accounts.length > 0,
      accounts: summary.accounts,
      authFile: summary.authFile,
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
  route('GET', ROUTES.checkinStatus, async (_req, res) => {
    const view = await checkin.status()
    sendJson(res, 200, view)
  })

  route('POST', ROUTES.checkinClaim, async (_req, res) => {
    const view = await checkin.claim()
    sendJson(res, 200, view)
  })
}
