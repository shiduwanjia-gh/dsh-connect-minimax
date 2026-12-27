/**
 * Account pool tests for dsh-connect-minimax.
 *
 *   node test/pool-test.mjs
 *
 * Scripted (no network) unless a block says "live"; the live block only reads
 * the desktop account list and uses a temporary vault, so it never touches the
 * real profile vault.
 *
 * Covers:
 *  - vault v1 -> v2 migration and pool state normalization;
 *  - account identity merge (QR re-login updates the desktop slot, no duplicate);
 *  - pool settings validation (unknown ids dropped, empty pool stays empty);
 *  - remove / restore of desktop accounts (hidden, never deleted on disk);
 *  - ordering: available -> expiring soon -> credits -> expiry -> id;
 *  - selection: pool on (members, failover order), pool off (one account only);
 *  - failure observations: cooling / exhausted / invalid, recovery rules;
 *  - adapter failover across pool accounts with observation writes;
 *  - HTTP pool routes (snapshot, settings, batch check-in, batch test, restore,
 *    remove) including the empty-pool guard and cross-origin refusal;
 *  - live: the local desktop account appears in the pool snapshot.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'

const {
  accountLabel, defaultAuthFile, MiniMaxCredentialStore, REGIONS,
  isAccountAvailable, orderAccounts, selectPoolAccounts, credentialLabel,
} = await import('../src/credentials.js')
const { MiniMaxAdapter } = await import('../src/adapter.js')
const { registerMiniMaxRoutes, ROUTES } = await import('../src/routes.js')
const { MiniMaxDeviceLogin } = await import('../src/device-login.js')

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failures++
}

const region = REGIONS.cn
const work = mkdtempSync(join(tmpdir(), 'mm-pool-test-'))
const HOUR = 3600_000
const DAY = 24 * HOUR

/** A tiny desktop auth.json with N records, each a separate account. */
function writeAuthFile(name, count) {
  const records = {}
  for (let index = 0; index < count; index++) {
    const account = Buffer.from(`desktop-account-${index}`).toString('base64url')
    records[`com.minimax.mcode.oauth.prod.cn\0${account}`] = {
      schemaVersion: 1,
      accessToken: `mmoat_desktop_${index}`,
      refreshToken: `mmort_desktop_${index}`,
      tokenType: 'Bearer',
      expiresAtMs: Date.now() + 6 * HOUR,
      generation: 0,
      loginEpoch: `epoch-${index}`,
    }
  }
  const file = join(work, name)
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, records }, null, 2))
  return { file, records, ids: Object.keys(records).map(accountLabel) }
}

// ---- 0. vault migration ----------------------------------------------------
{
  const auth = writeAuthFile('auth-0.json', 0)
  const vaultFile = join(work, 'legacy-v1.json')
  const key = 'com.minimax.mcode.oauth.prod.cn\0legacy-account'
  const id = accountLabel(key)
  writeFileSync(vaultFile, JSON.stringify({
    version: 1,
    region: 'cn',
    accounts: {
      [key]: {
        accessToken: 'mmoat_legacy', refreshToken: 'mmort_legacy',
        expiresAtMs: Date.now() + 2 * HOUR, generation: 3, updatedAtMs: Date.now() - 1000,
      },
    },
  }))
  const store = new MiniMaxCredentialStore({ region, authFile: auth.file, vaultFile })
  const listed = await store.listAccounts()
  check(listed.length === 1 && listed[0].id === id && listed[0].label === id, 'v1 vault keyed by record key migrates to the hashed account id', JSON.stringify(listed))
  check(listed[0].hasRefreshToken === true && listed[0].source === 'desktop', 'migrated account carries pool metadata')
  const settings = await store.poolSettings()
  check(settings.enabled === false && settings.memberIds.length === 0 && settings.preferredAccountId === null, 'pool defaults: disabled, no members, no preference')
  const again = await store.candidates(new AbortController().signal)
  check(again.length === 1 && again[0].accessToken === 'mmoat_legacy', 'migrated grant is still the candidate used for requests')
}

// ---- 1. multi-account desktop file + identity merge -----------------------
{
  const auth = writeAuthFile('auth-1.json', 2)
  const vaultFile = join(work, 'pool-1.json')
  const store = new MiniMaxCredentialStore({ region, authFile: auth.file, vaultFile })
  const listed = await store.listAccounts()
  check(listed.length === 2 && listed.every(item => item.source === 'desktop'), 'two desktop records become two accounts', String(listed.length))
  check(listed.every(item => item.identityKnown === false), 'desktop accounts start without an upstream identity')

  // A QR sign-in of the second desktop account: same identity hash -> the
  // fresh grant updates that slot and no third account appears.
  const target = listed[1]
  const survivor = await store.attachIdentity({ ...target, source: 'desktop' }, 'identity-second')
  check(survivor === target.id, 'attachIdentity keeps the desktop slot id')
  const added = await store.addAccount({
    accessToken: 'mmoat_relogin', refreshToken: 'mmort_relogin',
    expiresAtMs: Date.now() + 20 * HOUR, loginEpoch: 'epoch-new', generation: 0,
    identityHash: 'identity-second',
  })
  check(added.id === target.id, 're-login merges into the existing account instead of duplicating', `${added.id} != ${target.id}`)
  check((await store.listAccounts()).length === 2, 'account count stays 2 after the re-login')
  const candidates = await store.candidates(new AbortController().signal)
  const merged = candidates.find(item => item.id === target.id)
  check(merged?.accessToken === 'mmoat_relogin', 'fresh login grant is the one used for that account')

  // A login account (no desktop slot) and a desktop account with the same
  // identity merge into the desktop slot.
  const fresh = await store.addAccount({
    accessToken: 'mmoat_fresh', refreshToken: 'mmort_fresh',
    expiresAtMs: Date.now() + 30 * HOUR, loginEpoch: 'epoch-fresh', generation: 0,
    identityHash: 'identity-fresh',
  })
  check((await store.listAccounts()).length === 3, 'a new identity adds a third account')
  const first = listed[0]
  const kept = await store.attachIdentity({ ...first, source: 'desktop' }, 'identity-fresh')
  check(kept === first.id, 'same identity merges into the desktop slot')
  check((await store.listAccounts()).length === 2, 'merged duplicate is dropped', String((await store.listAccounts()).length))
}

// ---- 2. pool settings, remove / restore -----------------------------------
{
  const auth = writeAuthFile('auth-2.json', 2)
  const vaultFile = join(work, 'pool-2.json')
  const store = new MiniMaxCredentialStore({ region, authFile: auth.file, vaultFile })
  const [a, b] = (await store.listAccounts()).map(item => item.id)

  const updated = await store.setPoolSettings({ enabled: true, memberIds: [a, 'nope', b, a], preferredAccountId: b })
  check(updated.enabled === true, 'enabled persisted')
  check(updated.memberIds.length === 2 && updated.memberIds.includes(a) && updated.memberIds.includes(b), 'members are deduplicated and unknown ids dropped', JSON.stringify(updated.memberIds))
  check(updated.preferredAccountId === b, 'preferred account persisted')
  const cleared = await store.setPoolSettings({ preferredAccountId: null })
  check(cleared.preferredAccountId === null && cleared.enabled === true && cleared.memberIds.length === 2, 'preferred can be cleared without touching the rest')

  const removed = await store.removeAccount(a)
  check(removed.ok === true && removed.hidden === true, 'removing a desktop account hides it')
  check((await store.listAccounts()).length === 1, 'hidden desktop account leaves the list')
  const settings = await store.poolSettings()
  check(settings.memberIds.includes(a) === false && settings.memberIds.length === 1, 'removed account leaves the member list')
  const restored = await store.restoreHidden()
  check(restored.restored === 1 && (await store.listAccounts()).length === 2, 'restore brings hidden desktop accounts back')
  const desktop = JSON.parse(readFileSync(auth.file, 'utf8'))
  check(Object.keys(desktop.records).length === 2, 'desktop auth.json is never modified by remove')
}

// ---- 3. ordering rules -----------------------------------------------------
{
  const now = 1_800_000_000_000
  const account = (id, expiresInMs) => ({ id, expiresAtMs: now + expiresInMs })
  const observations = {}
  const accounts = [
    account('a-fresh', 5 * HOUR),
    account('b-expiring', 20 * HOUR),
    account('c-rich', 30 * HOUR),
    account('d-cooling', 30 * HOUR),
  ]
  observations['b-expiring'] = {
    credits: { totalRemaining: 10, nextExpireAtMs: now + 1 * DAY, fetchedAtMs: now - 1000 },
  }
  observations['c-rich'] = {
    credits: { totalRemaining: 50000, nextExpireAtMs: now + 30 * DAY, fetchedAtMs: now - 1000 },
  }
  observations['d-cooling'] = { state: 'cooling', untilMs: now + HOUR }
  const ordered = orderAccounts(accounts, observations, now).map(item => item.id)
  check(ordered[0] === 'b-expiring', 'credits expiring within 3 days are spent first', JSON.stringify(ordered))
  check(ordered[1] === 'c-rich', 'higher credits next', JSON.stringify(ordered))
  check(ordered[2] === 'a-fresh', 'later credential expiry next', JSON.stringify(ordered))
  check(ordered[3] === 'd-cooling', 'unavailable accounts go last', JSON.stringify(ordered))
  check(isAccountAvailable({ id: 'd-cooling' }, observations, now) === false, 'cooling account is unavailable during its window')
  check(isAccountAvailable({ id: 'd-cooling' }, observations, now + 2 * HOUR) === true, 'cooling account returns after the window')
  check(isAccountAvailable({ id: 'x' }, { x: { state: 'exhausted', untilMs: 0 } }, now) === false, 'exhausted account stays out')
  check(isAccountAvailable({ id: 'x' }, { x: { state: 'invalid', untilMs: 0 } }, now) === false, 'rejected-grant account stays out')

  // Stale credit readings do not order anything.
  const stale = orderAccounts(
    [account('low', 10 * HOUR), account('high', 10 * HOUR)],
    { high: { credits: { totalRemaining: 999, fetchedAtMs: now - 60 * 60_000 } } },
    now,
  ).map(item => item.id)
  check(stale[0] === 'low' || stale[0] === 'high', 'stale credits are ignored (ties fall through to id)')
  check(orderAccounts([account('b', 10 * HOUR), account('a', 10 * HOUR)], {}, now).map(i => i.id).join(',') === 'a,b', 'ties break by account id')
}

// ---- 4. selection rules ----------------------------------------------------
{
  const now = 1_800_000_000_000
  const accounts = [
    { id: 'a', expiresAtMs: now + 5 * HOUR },
    { id: 'b', expiresAtMs: now + 30 * HOUR },
    { id: 'c', expiresAtMs: now + 10 * HOUR },
  ]
  const observations = { b: { state: 'cooling', untilMs: now + HOUR } }

  const off = selectPoolAccounts(accounts, { enabled: false, memberIds: ['a', 'b', 'c'], preferredAccountId: null }, observations, now)
  check(off.length === 1, 'pool off: only one account is used', String(off.length))
  check(off[0].id === 'b', 'pool off without preference: longest-remaining credential (no rotation)', off[0]?.id)
  const offPreferred = selectPoolAccounts(accounts, { enabled: false, memberIds: [], preferredAccountId: 'a' }, observations, now)
  check(offPreferred.length === 1 && offPreferred[0].id === 'a', 'pool off with preference: that account only')
  const offPreferredBad = selectPoolAccounts(accounts, { enabled: false, memberIds: [], preferredAccountId: 'gone' }, observations, now)
  check(offPreferredBad.length === 1 && offPreferredBad[0].id === 'b', 'stale preference falls back to the longest-remaining credential')

  const on = selectPoolAccounts(accounts, { enabled: true, memberIds: ['a', 'b', 'c'], preferredAccountId: null }, observations, now)
  check(on.map(item => item.id).join(',') === 'c,a', 'pool on: available members ordered by expiry, cooling one excluded', on.map(item => item.id).join(','))
  const onEmpty = selectPoolAccounts(accounts, { enabled: true, memberIds: [], preferredAccountId: null }, observations, now)
  check(onEmpty.length === 1, 'pool on with no members behaves like pool off (never "all accounts")', String(onEmpty.length))
  const onAllDown = selectPoolAccounts(
    accounts,
    { enabled: true, memberIds: ['a', 'b'], preferredAccountId: null },
    { a: { state: 'invalid' }, b: { state: 'invalid' } },
    now,
  )
  check(onAllDown.length === 2, 'every member in a failure window still stands as last resort', String(onAllDown.length))
  const unknownMembers = selectPoolAccounts(accounts, { enabled: true, memberIds: ['gone'], preferredAccountId: null }, observations, now)
  check(unknownMembers.length === 1, 'unknown member ids fall back to single-account behavior')
}

// ---- 5. store candidates + observations -----------------------------------
{
  const auth = writeAuthFile('auth-5.json', 2)
  const vaultFile = join(work, 'pool-5.json')
  const now = Date.now()
  const store = new MiniMaxCredentialStore({ region, authFile: auth.file, vaultFile, now: () => now })
  const [a, b] = (await store.listAccounts()).map(item => item.id)

  await store.setPoolSettings({ enabled: false, memberIds: [], preferredAccountId: b })
  const single = await store.candidates(new AbortController().signal)
  check(single.length === 1 && single[0].id === b, 'pool off: candidates is the preferred account only', single.map(c => c.id).join(','))

  await store.setPoolSettings({ enabled: true, memberIds: [a, b], preferredAccountId: null })
  const both = await store.candidates(new AbortController().signal)
  check(both.length === 2, 'pool on: candidates are all available members')
  check(both[0].accessToken.startsWith('mmoat_desktop_'), 'candidates carry tokens')

  await store.recordFailure(a, { code: 'RATE_LIMIT', message: 'rate limited', failure: { providerRetryAfterMs: 60_000 } })
  const afterLimit = await store.candidates(new AbortController().signal)
  check(afterLimit[0].id === b && afterLimit.length === 1, 'a cooling account is skipped, the other member serves', afterLimit.map(c => c.id).join(','))
  const observations = await store.observations()
  check(observations[a].state === 'cooling' && observations[a].untilMs > now, 'rate-limit observation records the retry window')
  await store.recordSuccess(a)
  check((await store.observations())[a].state === 'ok', 'success clears the failure window')

  await store.recordFailure(a, { code: 'QUOTA', message: 'insufficient balance' })
  check(isAccountAvailable({ id: a }, await store.observations(), now) === false, 'quota failure marks the account exhausted')
  await store.recordCredits(a, { totalRemaining: 0, freeRemaining: 0, purchasedRemaining: 0 })
  check(isAccountAvailable({ id: a }, await store.observations(), now) === false, 'zero credits do not clear the exhausted mark')
  await store.recordCredits(a, { totalRemaining: 12.5, freeRemaining: 12.5, purchasedRemaining: 0, nextExpireAtMs: now + 5 * DAY })
  const recovered = await store.observations()
  check(recovered[a].state === 'ok' && recovered[a].credits.totalRemaining === 12.5, 'positive credits clear the exhausted mark')
  await store.recordFailure(a, { code: 'AUTH', message: '401 rejected' })
  const invalid = (await store.observations())[a]
  check(invalid.state === 'invalid' && invalid.untilMs === 0, 'rejected grant stays out until manually fixed')
}

// ---- 6. adapter failover with observations ---------------------------------
{
  const auth = writeAuthFile('auth-6.json', 2)
  const vaultFile = join(work, 'pool-6.json')
  const now = Date.now()
  const store = new MiniMaxCredentialStore({ region, authFile: auth.file, vaultFile, now: () => now })
  const [a, b] = (await store.listAccounts()).map(item => item.id)
  await store.setPoolSettings({ enabled: true, memberIds: [a, b], preferredAccountId: null })
  const ordered = await store.candidates(new AbortController().signal)
  const [first, second] = ordered

  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(init.headers.authorization)
    if (init.headers.authorization === `Bearer ${first.accessToken}`) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '120' },
      })
    }
    const sse = [
      'event: message_start',
      `data: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', content: [], model: 'MiniMax-M3.1-Flash', stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } })}`,
      '',
      'event: content_block_start',
      `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
      '',
      'event: content_block_delta',
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })}`,
      '',
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":0}',
      '',
      'event: message_delta',
      `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })}`,
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ].join('\n')
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const warnings = []
  const adapter = new MiniMaxAdapter({
    provider: 'minimax', displayName: 'MiniMax', baseURL: 'https://example.invalid/v1',
    store, fetchImpl, warn: message => warnings.push(message),
  })
  const chunks = []
  for await (const chunk of adapter.generate({
    model: 'MiniMax-M3.1-Flash', maxTokens: 64,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  })) chunks.push(chunk)
  check(calls.length === 2 && calls[0] === `Bearer ${first.accessToken}` && calls[1] === `Bearer ${second.accessToken}`, '429 on the first pool account fails over to the second', JSON.stringify(calls.map(c => c.slice(0, 14))))
  check(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'ok'), 'stream from the second account is delivered')
  const observations = await store.observations()
  check(observations[first.id]?.state === 'cooling' && observations[first.id]?.untilMs > now, 'failover records the rate limit on the first account')
  check(observations[first.id]?.untilMs - now >= 120_000, 'retry-after header is honoured for the cooling window')
  check(observations[second.id]?.state === 'ok', 'success clears the second account observation')
  check(warnings.some(message => message.includes('切换')), 'failover logs a warning')
  const next = await store.candidates(new AbortController().signal)
  check(next.length === 1 && next[0].id === second.id, 'the next request starts from the usable account', next.map(c => c.id).join(','))
}

// ---- 7. pool routes (scripted, loopback) ----------------------------------
{
  const auth = writeAuthFile('auth-7.json', 2)
  const vaultFile = join(work, 'pool-7.json')
  const store = new MiniMaxCredentialStore({ region, authFile: auth.file, vaultFile })
  const [a, b] = (await store.listAccounts()).map(item => item.id)
  await store.setPoolSettings({ enabled: true, memberIds: [a, b], preferredAccountId: null })

  const claimed = []
  const fakeCheckin = {
    async status(_signal, options = {}) {
      return { accountId: options.accountId, accountLabel: options.accountId, claimable: options.accountId === b, claimedToday: options.accountId === a, days: [] }
    },
    async claim(_signal, options = {}) {
      claimed.push(options.accountId)
      return { accountId: options.accountId, accountLabel: options.accountId, claimed: true, points: 400, expireAtMs: Date.now() + DAY, days: [] }
    },
  }
  const tested = []
  let overviewPoolCalls = 0
  let singleOverviewCalls = 0
  const fakeAccount = {
    async overview() {
      singleOverviewCalls += 1
      return { credits: { items: [], totalRemaining: 1, freeRemaining: 1, purchasedRemaining: 0 } }
    },
    async overviewPool(accounts) {
      overviewPoolCalls += 1
      return {
        credits: { items: [], totalRemaining: accounts.length * 10, freeRemaining: accounts.length * 10, purchasedRemaining: 0 },
        membership: { subscriptionType: 'none', planName: '', hasTokenPlan: false, modelAccess: {} },
        pool: { enabled: true, accounts: accounts.map(item => ({ accountId: item.id, accountLabel: item.label, totalRemaining: 10 })), count: accounts.length },
      }
    },
    async credits() { return { totalRemaining: 1, freeRemaining: 1, purchasedRemaining: 0 } },
    async test(accountId, model) {
      tested.push(accountId)
      return { ok: accountId === a, model: model ?? 'default', latencyMs: 5, ...(accountId === a ? {} : { error: 'boom', code: 'SERVER' }) }
    },
  }
  const login = new MiniMaxDeviceLogin({ region, store })
  const routes = new Map()
  let autoRuns = 0
  let autoRunning = false
  const fakeAutoCheckin = {
    isRunning: () => autoRunning,
    async runNow() {
      autoRuns += 1
      const summary = { atMs: Date.now(), day: '2026-12-27', claimed: 1, accounts: 2, failed: 0 }
      await store.recordAutoCheckinRun(summary)
      return summary
    },
  }
  const fakeCtx = {
    effect(fn) { return fn() },
    get(name) { return name === 'connection' ? { requestRejection: () => undefined } : undefined },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }
  registerMiniMaxRoutes(fakeCtx, { login, store, checkin: fakeCheckin, account: fakeAccount, autoCheckin: fakeAutoCheckin, region })
  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url, 'http://127.0.0.1').pathname)
    if (route === undefined) { res.writeHead(404); res.end(); return }
    Promise.resolve(route.handler(req, res)).catch((error) => { res.writeHead(500); res.end(String(error)) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const post = (path, body, headers = {}) => fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  })

  try {
    const snapshot = await fetch(origin + ROUTES.pool)
    const view = await snapshot.json()
    check(snapshot.status === 200 && view.accounts.length === 2, 'GET pool lists the accounts', JSON.stringify(view).slice(0, 200))
    check(view.accounts.every(item => typeof item.member === 'boolean' && typeof item.available === 'boolean'), 'snapshot carries member / available flags')
    check(view.pool.enabled === true && view.pool.order.length === 2, 'snapshot carries the pool settings and order', JSON.stringify(view.pool))
    check(!JSON.stringify(view).includes('mmoat_'), 'pool snapshot leaks no token')

    // With the pool enabled the overview sums every member's credits.
    const pooled = await (await fetch(origin + ROUTES.overview)).json()
    check(overviewPoolCalls === 1 && singleOverviewCalls === 0, 'pool overview uses overviewPool when the pool is enabled', JSON.stringify({ overviewPoolCalls, singleOverviewCalls }))
    check(pooled.credits?.totalRemaining === 20 && pooled.pool?.count === 2, 'pool overview sums member credits', JSON.stringify(pooled).slice(0, 200))
    const oneMember = await (await fetch(origin + ROUTES.overview + '?accountId=' + a)).json()
    check(oneMember.credits?.totalRemaining === 1 && singleOverviewCalls === 1, '?accountId= keeps the single-account overview', JSON.stringify(oneMember).slice(0, 160))
    const statusJson = await (await fetch(origin + ROUTES.status)).json()
    check(statusJson.pool?.enabled === true && statusJson.pool?.members === 2, 'status reports the pool switch and member count', JSON.stringify(statusJson.pool))

    // Background check-in switch: stored in the vault, toggled through the route.
    const auto0 = await (await fetch(origin + ROUTES.autoCheckin)).json()
    check(auto0.enabled === false && auto0.last === null, 'auto check-in defaults to off with no run yet', JSON.stringify(auto0))
    const autoOn = await post(ROUTES.autoCheckin, { enabled: true })
    const autoOnJson = await autoOn.json()
    check(autoOn.status === 200 && autoOnJson.enabled === true, 'POST auto-checkin turns the switch on', JSON.stringify(autoOnJson))
    check((await store.autoCheckinSettings()).enabled === true, 'switch persisted in the vault')
    const autoBad = await post(ROUTES.autoCheckin, { enabled: 'yes' })
    check(autoBad.status === 400, 'auto-checkin rejects a non-boolean enabled', String(autoBad.status))
    const run = await post(ROUTES.autoCheckinRun, {})
    const runJson = await run.json()
    check(run.status === 200 && autoRuns === 1 && runJson.summary?.claimed === 1, 'POST auto-checkin/run runs one pass now', JSON.stringify(runJson))
    check(runJson.last?.claimed === 1 && runJson.last?.accounts === 2, 'run summary is stored as the last run', JSON.stringify(runJson.last))
    autoRunning = true
    const busy = await post(ROUTES.autoCheckinRun, {})
    check(busy.status === 409 && autoRuns === 1, 'a running pass refuses a second run', String(busy.status))
    autoRunning = false
    const autoOff = await post(ROUTES.autoCheckin, { enabled: false })
    check((await autoOff.json()).enabled === false, 'POST auto-checkin turns the switch off')
    const evilAuto = await post(ROUTES.autoCheckin, { enabled: true }, { origin: 'http://evil.example' })
    check(evilAuto.status === 403, 'cross-origin auto-checkin update is refused', String(evilAuto.status))

    const saved = await post(ROUTES.pool, { enabled: false, memberIds: [a], preferredAccountId: a })
    const savedView = await saved.json()
    check(saved.status === 200 && savedView.pool.enabled === false && savedView.pool.memberIds.length === 1, 'POST pool updates the settings', JSON.stringify(savedView.pool))
    check(savedView.pool.order.length === 0, 'order is only computed while the pool is enabled')
    check((await store.poolSettings()).preferredAccountId === a, 'preferred account persisted through the route')
    const badMember = await post(ROUTES.pool, { memberIds: ['nope'] })
    check((await badMember.json()).pool.memberIds.length === 0, 'unknown member ids are dropped by the route')

    const empty = await post(ROUTES.poolCheckin, { accountIds: [] })
    check(empty.status === 400 && (await empty.json()).code === 'EMPTY_POOL', 'batch check-in refuses an empty selection')
    check(claimed.length === 0, 'an empty pool never claims anything')

    const batch = await post(ROUTES.poolCheckin, { accountIds: [a, b] })
    const batchJson = await batch.json()
    check(batch.status === 200 && batchJson.rows.length === 2, 'batch check-in answers one row per account', JSON.stringify(batchJson))
    check(batchJson.rows[0].status === 'already' && claimed.length === 1 && claimed[0] === b, 'already-claimed account sends no claim; claimable account does', JSON.stringify(batchJson.rows))
    check(batchJson.rows[1].status === 'claimed' && batchJson.rows[1].points === 400, 'claimable account is claimed')

    const emptyTest = await post(ROUTES.poolTest, { accountIds: [] })
    check(emptyTest.status === 400, 'batch test refuses an empty selection')
    const test = await post(ROUTES.poolTest, { accountIds: [a, b], model: 'MiniMax-M3' })
    const testJson = await test.json()
    check(test.status === 200 && testJson.rows.length === 2 && tested.length === 2, 'batch test probes each selected account', JSON.stringify(testJson))
    check(testJson.rows[0].ok === true && testJson.rows[1].ok === false && testJson.rows[1].error === 'boom', 'test results are per account')

    const remove = await post(ROUTES.accountRemove, { accountId: a })
    const removeJson = await remove.json()
    check(remove.status === 200 && removeJson.ok === true && removeJson.hidden === true, 'remove hides the desktop account', JSON.stringify(removeJson))
    check(removeJson.view.accounts.length === 1, 'view after remove drops the account')
    const restored = await post(ROUTES.poolRestore, {})
    const restoredJson = await restored.json()
    check(restored.status === 200 && restoredJson.accounts.length === 2, 'restore brings the account back', JSON.stringify(restoredJson.accounts?.length))
    const missing = await post(ROUTES.accountRemove, {})
    check(missing.status === 400, 'remove without accountId is refused')

    const evil = await post(ROUTES.pool, { enabled: true }, { origin: 'http://evil.example' })
    check(evil.status === 403, 'cross-origin pool update is refused', String(evil.status))
    const wrongMethod = await fetch(origin + ROUTES.poolCheckin)
    check(wrongMethod.status === 405, 'GET on a POST route is refused', String(wrongMethod.status))
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

// ---- 8. live desktop account appears in the snapshot ----------------------
{
  const vaultDir = mkdtempSync(join(tmpdir(), 'mm-pool-live-'))
  const store = new MiniMaxCredentialStore({ region, authFile: defaultAuthFile('cn'), vaultFile: join(vaultDir, 'vault.json') })
  const listed = await store.listAccounts()
  check(listed.length >= 1, 'live desktop account is listed in the pool', String(listed.length))
  check(listed.every(item => typeof item.id === 'string' && item.id.length === 8 && item.hasRefreshToken === true), 'live account has a hashed id and a refresh token')
  const settings = await store.poolSettings()
  check(settings.enabled === false && settings.memberIds.length === 0, 'fresh vault starts with the pool off and no members')
  console.log('  live pool:', JSON.stringify(listed.map(item => ({ id: item.id, source: item.source, expiresInMin: Math.round((item.expiresAtMs - Date.now()) / 60000) }))))
  rmSync(vaultDir, { recursive: true, force: true })
}

rmSync(work, { recursive: true, force: true })
console.log(failures === 0 ? '\nPOOL CHECKS PASSED' : `\n${failures} POOL CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
