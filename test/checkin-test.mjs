/**
 * Daily check-in tests for dsh-connect-minimax.
 *
 *   node test/checkin-test.mjs
 *
 * The live status/claim block needs a local MiniMax Code sign-in.
 *
 * Covers panel validation / streak rules, the request shape the MiniMax cloud
 * API expects (timezone_offset + desktop params + bearer token), the claim
 * response parser, the live status/claim endpoints with the local account, and
 * the opt-in auto check-in scheduler (scripted, no network).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const md5 = text => createHash('md5').update(text, 'utf8').digest('hex')

const { defaultAuthFile, MiniMaxCredentialStore, REGIONS, normalizeConfig } = await import('../src/credentials.js')
const {
  MiniMaxCheckin, validatePanel, panelView, streakOf, startAutoCheckin, createAutoCheckinRunner,
} = await import('../src/checkin.js')

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failures++
}

const region = REGIONS.cn

// ---- 0. config ------------------------------------------------------------
{
  const defaults = normalizeConfig({ region: 'cn' })
  check(defaults.cloudOrigin === 'https://code.minimax.cn' && defaults.autoCheckin === false, 'config defaults: cloud origin + autoCheckin off', JSON.stringify({ cloudOrigin: defaults.cloudOrigin, autoCheckin: defaults.autoCheckin }))
  const en = normalizeConfig({ region: 'en' })
  check(en.cloudOrigin === 'https://code.minimax.io' && en.region.provider === 'minimax-global', 'en region cloud origin', String(en.cloudOrigin))
  check(normalizeConfig({ autoCheckin: true }).autoCheckin === true, 'autoCheckin: true enables the scheduler')
  check(normalizeConfig({ autoCheckin: 'true' }).autoCheckin === true, 'autoCheckin: "true" enables the scheduler')
  let rejected = false
  try { normalizeConfig({ cloudOrigin: 'http://example.com' }) } catch { rejected = true }
  check(rejected, 'non-https cloudOrigin is rejected')
  let foreignRejected = false
  try { normalizeConfig({ baseURL: 'https://evil.example/v1' }) } catch { foreignRejected = true }
  check(foreignRejected, 'non-MiniMax baseURL is rejected by default')
  let foreignCloudRejected = false
  try { normalizeConfig({ cloudOrigin: 'https://evil.example' }) } catch { foreignCloudRejected = true }
  check(foreignCloudRejected, 'non-MiniMax cloudOrigin is rejected by default')
  const custom = normalizeConfig({ baseURL: 'https://gateway.lan.example/v1', cloudOrigin: 'https://gateway.lan.example', allowCustomEndpoint: true })
  check(custom.allowCustomEndpoint === true && custom.baseURL === 'https://gateway.lan.example/v1', 'allowCustomEndpoint opts into a self-hosted proxy')
}

// ---- 1. panel validation + streak + view ----------------------------------
const sampleDays = [
  { day_no: 1, points: 400, status: 3, is_today: false, bonus_points: 0 },
  { day_no: 2, points: 400, status: 3, is_today: false, bonus_points: 0 },
  { day_no: 3, points: 400, status: 2, is_today: true, bonus_points: 0 },
  { day_no: 4, points: 1000, status: 1, is_today: false, bonus_points: 200 },
  { day_no: 5, points: 400, status: 1, is_today: false, bonus_points: 0 },
  { day_no: 6, points: 400, status: 1, is_today: false, bonus_points: 0 },
  { day_no: 7, points: 1000, status: 1, is_today: false, bonus_points: 0 },
]
{
  const panel = { scene: 2, days: sampleDays }
  check(validatePanel(panel) === panel, 'valid panel passes validation')
  const view = panelView(panel)
  check(view.days.length === 7 && view.days[0].day_no === 1 && view.days[6].day_no === 7, 'view days are sorted 1..7')
  check(view.claimable === true && view.claimedToday === false, 'claimable day detected')
  check(view.today?.day_no === 3, 'today selected')
  check(view.streak === 2, 'streak before claiming today counts prior claimed days', String(view.streak))
  check(streakOf([{ day_no: 1, status: 3, is_today: false }, { day_no: 2, status: 3, is_today: true }]) === 2, 'streak counts today when claimed')
  check(streakOf([{ day_no: 1, status: 1, is_today: false }, { day_no: 2, status: 3, is_today: true }]) === 1, 'streak restores only consecutive claimed days')

  const bad = (mutate, label) => {
    const copy = structuredClone(panel)
    mutate(copy)
    let threw = false
    try { validatePanel(copy) } catch { threw = true }
    check(threw, `rejects ${label}`)
  }
  bad(p => { p.days = p.days.slice(0, 6) }, 'fewer than 7 days')
  bad(p => { p.days[0].status = 9 }, 'unknown day status')
  bad(p => { p.days[1].is_today = true }, 'two today entries')
  bad(p => { p.days[3].status = 2 }, 'two claimable days')
  bad(p => { p.days[0].day_no = 2 }, 'duplicate day_no')
  bad(p => { p.scene = 9 }, 'unknown scene')
  bad(p => { delete p.days[0].points }, 'missing points')
}

// ---- 2. scripted request shape + parsers -----------------------------------
const panel = { scene: 2, days: sampleDays }
function scriptedFetch(responses) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    const next = responses.shift()
    if (next === undefined) throw new Error('script exhausted')
    return new Response(typeof next.body === 'string' ? next.body : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  impl.calls = calls
  return impl
}
const fakeCredential = { key: 'com.minimax.mcode.oauth.prod.cn\0test', accessToken: 'mmoat_test', refreshToken: 'mmort_test', expiresAtMs: Date.now() + 3600_000 }
const fakeStore = {
  candidates: async () => [fakeCredential],
  refresh: async () => { throw new Error('unexpected refresh') },
}

{
  const claimedPanel = { scene: 2, days: sampleDays.map(day => (day.day_no === 3 ? { ...day, status: 3 } : day)) }
  const fetchImpl = scriptedFetch([
    { body: { data: panel, base_resp: { status_code: 0, status_msg: 'ok' } } },
    { body: { data: { claim_id: 'claim-1', claim_result: 1, day_no: 3, points: 400, expire_at_ms: Date.now() + 86400000, panel }, base_resp: { status_code: 0, status_msg: 'ok' } } },
    { body: { data: claimedPanel, base_resp: { status_code: 0, status_msg: 'ok' } } },
  ])
  const checkin = new MiniMaxCheckin({ region, store: fakeStore, fetchImpl })
  const site = await checkin.status()
  check(site.claimable === true && site.accountLabel.length === 8, 'status returns the normalized panel view')
  const first = new URL(fetchImpl.calls[0].url)
  check(first.origin === 'https://code.minimax.cn', 'status hits the cloud origin', first.origin)
  check(first.pathname === '/minimax-cloud/api/v1/signin/status', 'status uses the signin/status path', first.pathname)
  check(first.searchParams.get('timezone_offset') === String(-new Date().getTimezoneOffset() * 60), 'timezone_offset matches the machine offset', first.searchParams.get('timezone_offset'))
  check(first.searchParams.get('client') === 'desktop' && first.searchParams.get('app_id') === '3001' && first.searchParams.get('biz_id') === '3', 'desktop common params present')
  check(first.searchParams.get('device_platform') === 'web' && first.searchParams.get('version_code') === '22201' && first.searchParams.get('is_desktop') === '1', 'device params present')
  check(fetchImpl.calls[0].init.headers.authorization === 'Bearer mmoat_test', 'bearer token attached')
  check(fetchImpl.calls[0].init.method === 'GET', 'status is a GET')
  // The cloud gateway only records a claim for requests that look like the
  // desktop app: a browser-like User-Agent (Node's default `node` gets
  // claim_result 1 without recording anything), plus Origin / Referer.
  check(/^MiniMaxAgent Mozilla\/5\.0 /.test(fetchImpl.calls[0].init.headers['user-agent'] ?? ''), 'desktop User-Agent is sent', String(fetchImpl.calls[0].init.headers['user-agent']))
  check(fetchImpl.calls[0].init.headers.origin === 'https://code.minimax.cn' && fetchImpl.calls[0].init.headers.referer === 'https://code.minimax.cn/', 'Origin / Referer point at the cloud origin')
  check(first.searchParams.get('unix').length === 13, 'unix is sent in milliseconds like the desktop app', first.searchParams.get('unix'))

  // The desktop app signs every cloud request. Without the signature headers
  // the server answers a claim with claim_result 1 but records nothing, so the
  // check-in never sticks; the plugin reproduces the same headers.
  {
    const headers = fetchImpl.calls[0].init.headers
    const second = headers['x-timestamp']
    check(/^\d{10}$/.test(second), 'status sends x-timestamp in seconds', String(second))
    check(headers['x-signature'] === md5(`${second}I*7Cf%WZ#S&%1RlZJ&C2`), 'GET x-signature is md5(second + secret)')
    check(/^[0-9a-f]{32}$/.test(headers.yy), 'GET yy is a 32-hex digest', String(headers.yy))
    check(headers.token === 'mmoat_test', 'legacy token header mirrors the bearer token')
    check(headers['x-requested-with'] === 'XMLHttpRequest', 'XHR marker header present')
  }

  const claimed = await checkin.claim()
  const second = new URL(fetchImpl.calls[1].url)
  check(fetchImpl.calls[1].init.method === 'POST' && fetchImpl.calls[1].init.body === '{}', 'claim is a POST with an empty JSON body')
  check(second.pathname === '/minimax-cloud/api/v1/signin/claim', 'claim uses the signin/claim path', second.pathname)
  check(fetchImpl.calls[1].init.headers['x-signature'] === md5(`${fetchImpl.calls[1].init.headers['x-timestamp']}I*7Cf%WZ#S&%1RlZJ&C2{}`), 'POST x-signature covers the JSON body')
  check(claimed.claimed === true && claimed.result === 'claimed' && claimed.points === 400 && claimed.dayNo === 3, 'claim_result 1 parses as claimed')
  const third = new URL(fetchImpl.calls[2].url)
  check(third.pathname === '/minimax-cloud/api/v1/signin/status', 'a claimed answer re-reads the signin status')
  check(claimed.claimedToday === true && claimed.claimable === false, 'the re-read panel wins over the claim panel', JSON.stringify({ claimedToday: claimed.claimedToday, claimable: claimed.claimable }))
}

{
  const fetchImpl = scriptedFetch([{
    body: { data: { claim_id: 'claim-2', claim_result: 2, day_no: 2, points: 400, expire_at_ms: Date.now() + 86400000, panel }, base_resp: { status_code: 0, status_msg: 'ok' } },
  }])
  const checkin = new MiniMaxCheckin({ region, store: fakeStore, fetchImpl })
  const result = await checkin.claim()
  check(result.claimed === false && result.alreadyClaimed === true && result.result === 'already-claimed', 'claim_result 2 parses as already-claimed')
}

// A "claimed" answer whose re-read status still shows today claimable means the
// server recorded nothing. The result must say so (not "claimed"), and the
// panel stays claimable so the caller can retry.
{
  const fetchImpl = scriptedFetch([
    { body: { data: { claim_id: 'claim-3', claim_result: 1, day_no: 3, points: 400, expire_at_ms: Date.now() + 86400000, panel }, base_resp: { status_code: 0, status_msg: 'ok' } } },
    { body: { data: panel, base_resp: { status_code: 0, status_msg: 'ok' } } },
  ])
  const checkin = new MiniMaxCheckin({ region, store: fakeStore, fetchImpl })
  const result = await checkin.claim()
  check(result.claimed === false && result.result === 'unconfirmed', 'unrecorded claim is reported as unconfirmed', JSON.stringify({ result: result.result, claimed: result.claimed }))
  check(result.claimable === true && result.claimedToday === false, 'unconfirmed claim keeps today claimable')
  check(fetchImpl.calls.length === 2, 'unconfirmed claim still re-reads the status once', String(fetchImpl.calls.length))
}

// Midnight rollover between the claim and the re-read: the claim names the
// earlier day, the re-read already shows the next day as today. The claim did
// land, so it must not be downgraded to unconfirmed.
{
  const nextDay = {
    scene: 2,
    days: sampleDays.map(day => ({
      ...day,
      status: day.day_no <= 3 ? 3 : day.day_no === 4 ? 2 : 1,
      is_today: day.day_no === 4,
    })),
  }
  const fetchImpl = scriptedFetch([
    { body: { data: { claim_id: 'claim-4', claim_result: 1, day_no: 3, points: 400, expire_at_ms: Date.now() + 86400000, panel }, base_resp: { status_code: 0, status_msg: 'ok' } } },
    { body: { data: nextDay, base_resp: { status_code: 0, status_msg: 'ok' } } },
  ])
  const checkin = new MiniMaxCheckin({ region, store: fakeStore, fetchImpl })
  const result = await checkin.claim()
  check(result.claimed === true && result.result === 'claimed', 'a day rollover does not turn a landed claim into unconfirmed', JSON.stringify({ result: result.result, claimed: result.claimed }))
  check(result.today?.day_no === 4 && result.claimable === true, 'the re-read panel after rollover is the one rendered')
}

{
  const fetchImpl = scriptedFetch([{
    body: { base_resp: { status_code: 1406010011, status_msg: 'invalid timezone_id' } },
  }])
  const checkin = new MiniMaxCheckin({ region, store: fakeStore, fetchImpl })
  let message = ''
  try { await checkin.status() } catch (error) { message = error.message }
  check(message.includes('1406010011') && message.includes('invalid timezone_id'), 'business error surfaces server code and message', message)
}

// ---- 3. live endpoints with the local account -----------------------------
{
  const vaultDir = mkdtempSync(join(tmpdir(), 'mm-checkin-test-'))
  const store = new MiniMaxCredentialStore({ region, authFile: defaultAuthFile('cn'), vaultFile: join(vaultDir, 'vault.json') })
  const checkin = new MiniMaxCheckin({ region, store })
  try {
    const status = await checkin.status()
    check(Array.isArray(status.days) && status.days.length === 7, 'live status returns 7 days')
    check(typeof status.claimable === 'boolean' && typeof status.claimedToday === 'boolean' && typeof status.streak === 'number', 'live status carries claim flags and streak', JSON.stringify({ claimable: status.claimable, claimedToday: status.claimedToday, streak: status.streak }))
    check(status.days.every(day => day.status >= 1 && day.status <= 4), 'live day statuses in range')
    console.log('  live panel:', status.days.map(day => `${day.day_no}:${day.status}${day.is_today ? '*' : ''}(${day.points})`).join(' '))
    const claim = await checkin.claim()
    check(claim.result === 'claimed' || claim.result === 'already-claimed', 'live claim returns claimed or already-claimed', JSON.stringify({ result: claim.result, dayNo: claim.dayNo, points: claim.points }))
    check(typeof claim.expireAtMs === 'number' && claim.expireAtMs > Date.now(), 'live claim returns a future expiry')
    const after = await checkin.status()
    check(after.claimedToday === true, 'after claiming, today is claimed')
    console.log('  live claim:', JSON.stringify({ result: claim.result, dayNo: claim.dayNo, points: claim.points, expireAt: new Date(claim.expireAtMs).toISOString() }))
  } catch (error) {
    // The desktop app's own grant may be stale (it only refreshes while the
    // desktop app runs). Skip the live block instead of failing the suite.
    if (error?.code !== 'AUTH') throw error
    console.log('  skip live check-in: 本机桌面端凭据已过期，请在 MiniMax Code 桌面端重新登录后再跑')
  } finally {
    rmSync(vaultDir, { recursive: true, force: true })
  }
}

// ---- 4. auto check-in scheduler (scripted) --------------------------------
{
  let claimable = true
  let claims = 0
  const checkin = {
    async status() { return { claimable, claimableDay: 3 } },
    async claim() {
      claims += 1
      claimable = false
      return { claimed: true, points: 400, accountLabel: 'stub' }
    },
  }
  const infos = []
  const stop = startAutoCheckin({ checkin, info: message => infos.push(message), initialDelayMs: 10, intervalMs: 20 })
  await new Promise(resolve => setTimeout(resolve, 120))
  stop()
  check(claims === 1, 'auto check-in claims only when the panel is claimable, once', String(claims))
  check(infos.length === 1 && infos[0].includes('自动签到成功'), 'auto check-in logs success once', JSON.stringify(infos))
}
{
  let claims = 0
  const checkin = {
    async status() { return { claimable: false } },
    async claim() { claims += 1; return { claimed: true, points: 0, accountLabel: 'stub' } },
  }
  const stop = startAutoCheckin({ checkin, initialDelayMs: 10, intervalMs: 15 })
  await new Promise(resolve => setTimeout(resolve, 80))
  stop()
  check(claims === 0, 'auto check-in never claims when nothing is claimable', String(claims))
}

// Auto check-in with a pool: every checked member is processed; already
// claimed members get a status read only; a member's failure does not stop
// the batch; with no members only the route's current account is handled.
{
  const statusCalls = []
  const claimCalls = []
  const checkin = {
    async status(_signal, options = {}) {
      statusCalls.push(options.accountId ?? 'current')
      return { claimable: options.accountId === 'b', claimedToday: options.accountId === 'a' }
    },
    async claim(_signal, options = {}) {
      claimCalls.push(options.accountId ?? 'current')
      return { claimed: true, points: 400, accountLabel: options.accountId ?? 'current' }
    },
  }
  const store = {
    async listAccounts() { return [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
    async poolSettings() { return { enabled: true, memberIds: ['a', 'b', 'c', 'gone'], preferredAccountId: null } },
  }
  const infos = []
  const warnings = []
  const stop = startAutoCheckin({
    checkin, store, initialDelayMs: 10, intervalMs: 60_000,
    info: message => infos.push(message),
    warn: (message, error) => warnings.push(`${message}:${error?.message ?? error}`),
  })
  await new Promise(resolve => setTimeout(resolve, 100))
  stop()
  check(claimCalls.length === 1 && claimCalls[0] === 'b', 'pool auto check-in claims only claimable members', JSON.stringify(claimCalls))
  check(statusCalls.length === 3 && !statusCalls.includes('gone'), 'unknown member ids are skipped; every known member gets a status read', JSON.stringify(statusCalls))
  check(infos.length === 1 && infos[0].includes('+400'), 'pool auto check-in logs the claimed account', JSON.stringify(infos))
}
{
  let claims = 0
  const checkin = {
    async status(_signal, options = {}) {
      if (options.accountId === 'boom') throw new Error('upstream down')
      return { claimable: options.accountId === 'b' }
    },
    async claim(_signal, options = {}) { claims += 1; return { claimed: true, points: 400, accountLabel: options.accountId } },
  }
  const store = {
    async listAccounts() { return [{ id: 'boom' }, { id: 'b' }] },
    async poolSettings() { return { enabled: true, memberIds: ['boom', 'b'], preferredAccountId: null } },
  }
  const warnings = []
  const stop = startAutoCheckin({ checkin, store, initialDelayMs: 10, intervalMs: 60_000, warn: (message, error) => warnings.push(`${message}:${error?.message ?? error}`) })
  await new Promise(resolve => setTimeout(resolve, 100))
  stop()
  check(claims === 1 && warnings.length >= 1, 'a failing member does not stop the rest of the batch', JSON.stringify({ claims, warnings }))
}
{
  let claims = 0
  const checkin = {
    async status(_signal, options = {}) { return { claimable: options.accountId === undefined, claimedToday: false } },
    async claim(_signal, options = {}) { claims += 1; return { claimed: true, points: 400, accountLabel: 'current' } },
  }
  const store = {
    async listAccounts() { return [{ id: 'a' }] },
    async poolSettings() { return { enabled: false, memberIds: [], preferredAccountId: null } },
  }
  const stop = startAutoCheckin({ checkin, store, initialDelayMs: 10, intervalMs: 60_000 })
  await new Promise(resolve => setTimeout(resolve, 80))
  stop()
  check(claims === 1, 'with no pool members the route current account is checked', String(claims))
}

// Auto check-in runner: vault switch gates the scheduled pass, a manual run
// ignores the switch, runs record per-account observations and a summary.
{
  let claimable = true
  const statusCalls = []
  const claimCalls = []
  const checkin = {
    async status(_signal, options = {}) {
      statusCalls.push(options.accountId ?? 'current')
      return { accountId: options.accountId, claimable: options.accountId === 'b', claimedToday: options.accountId === 'a', today: { day_no: 2, status: options.accountId === 'b' ? 2 : 3 } }
    },
    async claim(_signal, options = {}) {
      claimCalls.push(options.accountId)
      return { claimed: claimable, points: 400, accountLabel: options.accountId, dayNo: 2 }
    },
  }
  const recorded = []
  const runs = []
  let switchOn = false
  const store = {
    async listAccounts() { return [{ id: 'a' }, { id: 'b' }] },
    async poolSettings() { return { enabled: true, memberIds: ['a', 'b'], preferredAccountId: null } },
    async autoCheckinSettings() { return { enabled: switchOn, last: runs.length === 0 ? null : runs[runs.length - 1] } },
    async recordCheckin(id, patch) { recorded.push({ id, ...patch }) },
    async recordAutoCheckinRun(summary) { runs.push(summary) },
  }
  const runner = createAutoCheckinRunner({ checkin, store, initialDelayMs: 5, intervalMs: 60_000 })
  const before = await runner.tick()
  check(before === undefined && statusCalls.length === 0, 'scheduled pass is inert while the switch is off', JSON.stringify({ before, statusCalls }))
  runner.start()
  await new Promise(resolve => setTimeout(resolve, 60))
  check(statusCalls.length === 0, 'started runner still does nothing while the switch is off', JSON.stringify(statusCalls))

  switchOn = true
  const manual = await runner.runNow()
  check(manual?.accounts === 2 && manual?.claimed === 1, 'manual run covers every pool member and counts claims', JSON.stringify(manual))
  check(claimCalls.length === 1 && claimCalls[0] === 'b', 'manual run claims only the claimable member', JSON.stringify(claimCalls))
  check(recorded.some(item => item.id === 'a' && item.already === true), 'already-claimed member records its check-in observation', JSON.stringify(recorded))
  check(recorded.some(item => item.id === 'b' && item.claimed === true && item.points === 400), 'claimed member records the reward', JSON.stringify(recorded))
  check(runs.length === 1 && runs[0].claimed === 1 && runs[0].failed === 0 && /^\d{4}-\d{2}-\d{2}$/.test(runs[0].day), 'run summary is stored', JSON.stringify(runs))
  check(typeof runner.isRunning() === 'boolean', 'runner exposes its running state')
  runner.stop()
}

console.log(failures === 0 ? '\nCHECK-IN CHECKS PASSED' : `\n${failures} CHECK-IN CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
