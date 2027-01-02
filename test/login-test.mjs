/**
 * Host-side sign-in tests for dsh-connect-minimax.
 *
 *   node test/login-test.mjs
 *
 * The first block needs a local MiniMax Code sign-in and the rest is scripted.
 *
 * Covers:
 *  - the desktop-compatible credential record key and vault merge;
 *  - device authorization start against the live MiniMax endpoint;
 *  - HTTP route guards (loopback Host/Origin, method, bad JSON);
 *  - the poll state machine (pending / slow_down / denied / expired / success)
 *    with a scripted OAuth server, including vault persistence.
 */
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { accountLabel, defaultAuthFile, MiniMaxCredentialStore, REGIONS } = await import('../src/credentials.js')
const { MiniMaxDeviceLogin } = await import('../src/device-login.js')
const { registerMiniMaxRoutes, ROUTES } = await import('../src/routes.js')

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failures++
}

const region = REGIONS.cn
const authFile = defaultAuthFile('cn')
const work = mkdtempSync(join(tmpdir(), 'mm-login-test-'))
const vaultFile = join(work, 'cn.json')

// ---- 1. record key + vault merge ------------------------------------------
{
  const desktop = JSON.parse(readFileSync(authFile, 'utf8'))
  const desktopKey = Object.keys(desktop.records)[0]
  const desktopId = accountLabel(desktopKey)
  const store = new MiniMaxCredentialStore({ region, authFile, vaultFile })
  check(store.recordKey() === desktopKey, 'record key matches the desktop auth.json key', store.recordKey())

  // The desktop record starts without an upstream identity; attaching the
  // hashed identity is what lets a later QR sign-in of the same account merge
  // into the desktop slot instead of creating a duplicate.
  const [desktopAccount] = (await store.snapshotAccounts()).accounts
  check(desktopAccount.id === desktopId && desktopAccount.source === 'desktop', 'desktop account is exposed under its hashed id')
  const surviving = await store.attachIdentity(desktopAccount, 'identity-hash-desktop')
  check(surviving === desktopId, 'attachIdentity keeps the desktop slot')
  check((await store.listAccounts())[0].identityKnown === true, 'identity hash recorded')

  // A vault grant that outlives the desktop one must win the merge, whatever
  // the live desktop token's remaining lifetime happens to be. A desktop grant
  // that has already expired (the desktop app was not used for a day) must not
  // make the test's vault grant expired too, or the merge check would instead
  // exercise the refresh path.
  const desktopRecord = Object.values(desktop.records)[0]
  const desktopExpiry = Number.isFinite(desktopRecord?.expiresAtMs) ? desktopRecord.expiresAtMs : Date.now()
  const recent = Math.max(desktopExpiry, Date.now()) + 3600 * 1000
  const added = await store.addAccount({
    accessToken: 'mmoat_test_vault_token',
    refreshToken: 'mmort_test_vault_refresh',
    expiresAtMs: recent,
    loginEpoch: 'test-epoch',
    generation: 0,
    identityHash: 'identity-hash-desktop',
  })
  check(added.id === desktopId && added.label === desktopId, 'addAccount with the desktop identity updates the desktop account slot', `${added.id} != ${desktopId}`)
  const saved = JSON.parse(readFileSync(vaultFile, 'utf8'))
  check(saved.version === 2 && saved.accounts[desktopId]?.accessToken === 'mmoat_test_vault_token', 'grant persisted to the vault under the account id')
  const candidates = await store.candidates(new AbortController().signal)
  check(candidates.length === 1, 'desktop + vault merge into one account', `count=${candidates.length}`)
  check(candidates[0].accessToken === 'mmoat_test_vault_token', 'fresher vault grant wins the merge')
  const summary = await store.summarize()
  check(summary.accounts.length === 1 && summary.accounts[0].id === desktopId && typeof summary.accounts[0].label === 'string', 'summarize is token free')
  check(!JSON.stringify(summary).includes('mmoat_test'), 'summary leaks no token')
  const listed = await store.listAccounts()
  check(listed.length === 1 && listed[0].identityKnown === true && listed[0].source === 'desktop', 'listAccounts exposes pool metadata without tokens')
}

// ---- 2. routes end to end against the live device-code endpoint -----------
{
  const store = new MiniMaxCredentialStore({ region, authFile, vaultFile })
  const login = new MiniMaxDeviceLogin({ region, store })
  const routes = new Map()
  const effects = []
  const fakeCtx = {
    effect(fn) { const dispose = fn(); effects.push(dispose); return dispose },
    // Stand-in for the DSH connection service: the host-auth gate is tested
    // separately below and by the always-reject variant.
    get(name) {
      if (name === 'connection') return { requestRejection: () => undefined }
      return undefined
    },
    webServer: {
      register(route) {
        check(!routes.has(route.path), `route registered once: ${route.path}`, route.path)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
  const fakeCheckin = {
    async status() {
      return { accountLabel: 'stub', scene: 2, days: [], claimable: false, claimedToday: true, streak: 1 }
    },
    async claim() {
      return { accountLabel: 'stub', claimed: true, result: 'claimed', points: 400, dayNo: 1, expireAtMs: Date.now() + 1, scene: 2, days: [], claimable: false, claimedToday: true, streak: 1 }
    },
  }
  const fakeAccount = {
    async overview() {
      return {
        credits: { items: [], totalRemaining: 140.73, purchasedRemaining: 0, freeRemaining: 140.73 },
        membership: { subscriptionType: 'none', planName: '', hasTokenPlan: false, modelAccess: { 'MiniMax-M3': 'available' } },
      }
    },
  }
  registerMiniMaxRoutes(fakeCtx, { login, store, checkin: fakeCheckin, account: fakeAccount, region })
  check(routes.size === 14, 'fourteen routes registered', String(routes.size))

  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    const route = routes.get(pathname)
    if (route === undefined) { res.writeHead(404); res.end(); return }
    Promise.resolve(route.handler(req, res)).catch((error) => { res.writeHead(500); res.end(String(error)) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const post = (path, body, headers = {}) => fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
  })

  try {
    const status = await fetch(origin + ROUTES.status)
    const statusJson = await status.json()
    check(status.status === 200, 'GET status answers 200')
    check(statusJson.hasAccounts === true && statusJson.accounts.length >= 1, 'status reports accounts', JSON.stringify(statusJson))
    check(!JSON.stringify(statusJson).includes('mmoat_'), 'status leaks no token')

    const start = await post(ROUTES.loginStart, {})
    const startJson = await start.json()
    check(start.status === 200, 'POST login/start answers 200', JSON.stringify(startJson).slice(0, 200))
    check(typeof startJson.loginId === 'string' && startJson.loginId.length > 10, 'loginId returned')
    check(/^[A-Z0-9-]{4,}$/i.test(startJson.userCode ?? ''), 'user_code returned', String(startJson.userCode))
    check(String(startJson.verificationUriComplete).includes('user_code=' + startJson.userCode), 'verification link carries the code')
    check(String(startJson.qrDataUrl).startsWith('data:image/svg+xml;base64,'), 'QR data URL returned')
    check(startJson.expiresInSec > 0 && startJson.intervalMs >= 1000, 'expiry and interval returned')
    const serialized = JSON.stringify(startJson)
    check(!serialized.includes('device_code') && !serialized.includes('deviceCode') && !serialized.includes('code_verifier'), 'device code / verifier stay on the Host')

    const poll1 = await post(ROUTES.loginPoll, { loginId: startJson.loginId })
    const poll1Json = await poll1.json()
    check(poll1.status === 200 && poll1Json.status === 'pending', 'unapproved poll reports pending', JSON.stringify(poll1Json))
    const quick = Date.now()
    const poll2 = await post(ROUTES.loginPoll, { loginId: startJson.loginId })
    const poll2Json = await poll2.json()
    check(poll2Json.status === 'pending' && Date.now() - quick < 1500, 'immediate re-poll is throttled to pending')

    const evil = await post(ROUTES.loginStart, {}, { origin: 'http://evil.example' })
    check(evil.status === 403, 'cross-origin start is refused', String(evil.status))
    const badHostStatus = await new Promise((resolve, reject) => {
      const port = server.address().port
      // fetch() drops a forbidden Host header, so send the request with raw http.
      import('node:http').then(({ get }) => {
        const request = get({ host: '127.0.0.1', port, path: ROUTES.status, headers: { host: 'evil.example' } }, (response) => {
          response.resume()
          resolve(response.statusCode)
        })
        request.on('error', reject)
      }, reject)
    })
    check(badHostStatus === 403, 'non-loopback Host is refused', String(badHostStatus))
    const badJson = await post(ROUTES.loginPoll, '{not json')
    check(badJson.status === 400, 'malformed JSON is refused', String(badJson.status))
    const wrongMethod = await fetch(origin + ROUTES.loginStart)
    check(wrongMethod.status === 405, 'GET on a POST route is refused', String(wrongMethod.status))

    const cancelled = await post(ROUTES.loginCancel, { loginId: startJson.loginId })
    check(cancelled.status === 200, 'cancel answers 200')
    const gone = await post(ROUTES.loginPoll, { loginId: startJson.loginId })
    check(gone.status === 404, 'poll after cancel reports unknown', String(gone.status))

    const checkin = await fetch(origin + ROUTES.checkinStatus)
    const checkinJson = await checkin.json()
    check(checkin.status === 200 && checkinJson.claimedToday === true, 'GET checkin/status answers 200 with a status', JSON.stringify(checkinJson))
    const claimed = await post(ROUTES.checkinClaim, {})
    const claimedJson = await claimed.json()
    check(claimed.status === 200 && claimedJson.claimed === true && claimedJson.points === 400, 'POST checkin/claim answers 200 with the result', JSON.stringify(claimedJson))
    const evilClaim = await post(ROUTES.checkinClaim, {}, { origin: 'http://evil.example' })
    check(evilClaim.status === 403, 'cross-origin claim is refused', String(evilClaim.status))

    const overview = await fetch(origin + ROUTES.overview)
    const overviewJson = await overview.json()
    check(overview.status === 200 && overviewJson.credits?.totalRemaining === 140.73, 'GET overview answers 200 with credits', JSON.stringify(overviewJson))
    check(overviewJson.membership?.modelAccess?.['MiniMax-M3'] === 'available', 'overview carries model access')
    const evilOverview = await fetch(origin + ROUTES.overview, { headers: { origin: 'http://evil.example' } })
    check(evilOverview.status === 403, 'cross-origin overview is refused', String(evilOverview.status))
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

// ---- 2b. host-auth gate (DSH connection.requestRejection) ------------------
{
  const store = new MiniMaxCredentialStore({ region, authFile, vaultFile })
  const login = new MiniMaxDeviceLogin({ region, store })
  const fakeCheckin = { async status() { return {} }, async claim() { return {} } }
  const probe = async (getResult) => {
    const routes = new Map()
    const fakeCtx = {
      effect(fn) { return fn() },
      get(name) { return name === 'connection' ? getResult() : undefined },
      webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
    }
    registerMiniMaxRoutes(fakeCtx, { login, store, checkin: fakeCheckin, region })
    const server = createServer((req, res) => {
      const route = routes.get(new URL(req.url, 'http://127.0.0.1').pathname)
      if (route === undefined) { res.writeHead(404); res.end(); return }
      Promise.resolve(route.handler(req, res)).catch((error) => { res.writeHead(500); res.end(String(error)) })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${ROUTES.status}`)
      await response.arrayBuffer()
      return response.status
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  }
  check(await probe(() => undefined) === 403, 'missing connection service refuses with 403')
  check(await probe(() => { throw new Error('boom') }) === 403, 'throwing get(connection) refuses with 403')
  check(await probe(() => ({ requestRejection: () => 401 })) === 401, 'connection rejection status is honoured (401)')
  check(await probe(() => ({ requestRejection: () => { throw new Error('boom') } })) === 403, 'throwing requestRejection refuses with 403')
}

// ---- 3. poll state machine with a scripted OAuth server -------------------
function scriptedFetch(script) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? '') })
    const next = script.shift()
    if (next === undefined) throw new Error('script exhausted')
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  impl.calls = calls
  return impl
}

{
  const deviceAnswer = {
    device_code: 'device-abc', user_code: 'TEST-CODE', verification_uri: 'https://account.minimax.cn/oauth-authorize',
    verification_uri_complete: 'https://account.minimax.cn/oauth-authorize?user_code=TEST-CODE', expires_in: 300, interval: 3,
  }
  const script = [
    { body: deviceAnswer },
    { status: 400, body: { error: 'authorization_pending' } },
    { status: 400, body: { error: 'slow_down' } },
    { status: 400, body: { error: 'access_denied' } },
  ]
  let clock = 1_000_000_000
  const fetchImpl = scriptedFetch(script)
  const tempVault = join(work, 'scripted.json')
  const store = new MiniMaxCredentialStore({ region, authFile, vaultFile: tempVault, now: () => clock })
  const login = new MiniMaxDeviceLogin({ region, store, fetchImpl, now: () => clock })
  const started = await login.start()
  check(fetchImpl.calls[0].url === `${region.accountOrigin}/oauth2/device/code`, 'start calls the device endpoint')
  const form = new URLSearchParams(fetchImpl.calls[0].body)
  check(form.get('client_id') === 'mcode-public' && form.get('code_challenge_method') === 'S256' && form.get('audience') === 'agent-backend', 'device request carries client, PKCE and audience')
  check(form.get('code_challenge') !== null && form.get('code_challenge') !== '', 'PKCE challenge present')

  const pending = await login.poll(started.loginId)
  check(pending.status === 'pending', 'authorization_pending maps to pending', JSON.stringify(pending))
  check(fetchImpl.calls[1].body.includes('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code') && fetchImpl.calls[1].body.includes('device_code=device-abc') && fetchImpl.calls[1].body.includes('code_verifier='), 'token poll carries device grant + verifier')
  clock += 5000
  const slow = await login.poll(started.loginId)
  check(slow.status === 'pending', 'slow_down keeps pending', JSON.stringify(slow))
  clock += 15000
  const denied = await login.poll(started.loginId)
  check(denied.status === 'denied', 'access_denied maps to denied', JSON.stringify(denied))
}

{
  const deviceAnswer = {
    device_code: 'device-ok', user_code: 'OK-CODE', verification_uri: 'https://account.minimax.cn/oauth-authorize',
    verification_uri_complete: 'https://account.minimax.cn/oauth-authorize?user_code=OK-CODE', expires_in: 300, interval: 3,
  }
  const tokenAnswer = {
    access_token: 'mmoat_scripted_token', refresh_token: 'mmort_scripted_refresh', token_type: 'Bearer', expires_in: 3600, scope: 'agent.default',
  }
  const fetchImpl = scriptedFetch([{ body: deviceAnswer }, { body: tokenAnswer }])
  const tempVault = join(work, 'success.json')
  const store = new MiniMaxCredentialStore({ region, authFile: join(work, 'no-desktop-auth.json'), vaultFile: tempVault })
  const login = new MiniMaxDeviceLogin({ region, store, fetchImpl })
  const started = await login.start()
  const done = await login.poll(started.loginId)
  check(done.status === 'done' && done.provider === 'minimax', 'successful grant reports done', JSON.stringify(done))
  check(typeof done.accountId === 'string' && done.accountId.length === 8 && done.accountId === done.accountLabel, 'done carries the account id / 8-char label')
  const vault = JSON.parse(readFileSync(tempVault, 'utf8'))
  const saved = vault.accounts[done.accountId]
  check(saved?.accessToken === 'mmoat_scripted_token' && saved?.refreshToken === 'mmort_scripted_refresh', 'grant persisted under the account id')
  check(saved?.expiresAtMs > Date.now() && saved?.generation === 0 && typeof saved?.loginEpoch === 'string', 'grant expiry/generation/epoch persisted')
  check(saved?.source === 'login' && typeof saved?.addedAtMs === 'number', 'grant records its source and add time')
  const again = await login.poll(started.loginId)
  check(again.status === 'done' && fetchImpl.calls.length === 2, 'a done session does not poll upstream again')
  const candidates = await store.candidates(new AbortController().signal)
  check(candidates.some(account => account.accessToken === 'mmoat_scripted_token'), 'new grant becomes a request candidate')
}

{
  const deviceAnswer = {
    device_code: 'device-late', user_code: 'LATE-CODE', verification_uri: 'https://account.minimax.cn/oauth-authorize',
    verification_uri_complete: 'https://account.minimax.cn/oauth-authorize?user_code=LATE-CODE', expires_in: 300, interval: 3,
  }
  let clock = 1_000_000_000
  const fetchImpl = scriptedFetch([{ body: deviceAnswer }])
  const store = new MiniMaxCredentialStore({ region, authFile, vaultFile: join(work, 'late.json'), now: () => clock })
  const login = new MiniMaxDeviceLogin({ region, store, fetchImpl, now: () => clock })
  const started = await login.start()
  clock += (started.expiresInSec + 1) * 1000
  const expired = await login.poll(started.loginId)
  check(expired.status === 'expired', 'expired session reports expired', JSON.stringify(expired))
  check(fetchImpl.calls.length === 1, 'expired session makes no token request')
  const unknown = await login.poll('no-such-login')
  check(unknown.status === 'unknown', 'unknown loginId reports unknown')
}

// ---- 4. client module wiring (stubbed browser globals) ---------------------
{
  let loaded
  globalThis.window = { __ModuleLoader__: { load(entry) { loaded = entry } } }
  await import(`../client.js?test=${Date.now()}`)
  check(loaded?.id === 'dsh-connect-minimax', 'client module registers its id')
  const reactStub = {
    createElement: (...args) => ({ args }),
    useState: () => [undefined, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: undefined }),
    useCallback: fn => fn,
  }
  const mod = loaded.factory(name => {
    if (name !== 'react') throw new Error(`unexpected require ${name}`)
    return reactStub
  })
  check(Array.isArray(mod.inject) && mod.inject.includes('slots') && mod.inject.includes('locale'), 'client injects slots + locale')
  check(typeof mod.apply === 'function', 'client exports apply')
  const registered = []
  const localeDicts = []
  const fakeCtx = {
    effect(fn) { fn() },
    locale: {
      register(ns, dicts) { localeDicts.push([ns, dicts]); return () => {} },
      bind: () => key => key,
    },
    slots: {
      inject(name, fn) { return fn() },
      register(options, component) { registered.push({ options, component }); return () => {} },
    },
  }
  mod.apply(fakeCtx)
  check(localeDicts.length === 1 && localeDicts[0][1].zh && localeDicts[0][1].en, 'zh/en dictionaries registered')
  const section = registered.find(entry => entry.options.name === 'settings.section')
  check(section !== undefined && section.options.id === 'dsh-connect-minimax' && typeof section.component === 'function', 'settings.section registered')
  check(section?.options.label() === 'nav.title', 'settings.section label resolves through locale')
  check(typeof section?.options.inject === 'function' && typeof section.options.inject().t === 'function', 'settings.section receives t')
  check(registered.some(entry => entry.options.name === 'settings.section.icon'), 'settings.section.icon registered')
}

rmSync(work, { recursive: true, force: true })
console.log(failures === 0 ? '\nLOGIN CHECKS PASSED' : `\n${failures} LOGIN CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
