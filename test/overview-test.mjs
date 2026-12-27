/**
 * Account overview + cloud model catalog tests for dsh-connect-minimax.
 *
 *   node test/overview-test.mjs
 *
 * The last block needs a local MiniMax Code sign-in (live endpoints).
 *
 * Covers:
 *  - `parseModelConfig` on the desktop app's cloud config payload;
 *  - `MiniMaxCatalog` stale-while-revalidate, single-flight refresh, static
 *    fallback and unknown-model refresh;
 *  - `parseCreditDetails` / `parseMembership` normalization;
 *  - `MiniMaxAccountInfo` overview isolation of per-endpoint failures and the
 *    cached access snapshot;
 *  - adapter badges from the access snapshot and model resolution from the
 *    cloud table;
 *  - the live credit / membership endpoints with the local account.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { defaultAuthFile, MiniMaxCredentialStore, REGIONS } = await import('../src/credentials.js')
const {
  MiniMaxCatalog, MINIMAX_MODELS, parseModelConfig, defaultModelDefinition, modelDefinition,
} = await import('../src/catalog.js')
const { parseCreditDetails, parseMembership, MiniMaxAccountInfo } = await import('../src/account.js')
const { MiniMaxAdapter } = await import('../src/adapter.js')

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failures++
}

const region = REGIONS.cn

// ---- 0. static table -------------------------------------------------------
{
  check(MINIMAX_MODELS.length === 4, 'static catalog has 4 models')
  check(modelDefinition('MiniMax-M3')?.efforts.length === 0, 'M3 has no effort list')
  check(modelDefinition('MiniMax-M4')?.efforts.some(effort => effort.id === 'max'), 'M4 offers max effort')
  check(defaultModelDefinition('custom-model').contextWindow === 512000, 'unknown model gets default capabilities')
}

// ---- 1. parseModelConfig ---------------------------------------------------
const configJson = {
  beta: { ptc: true },
  models: [
    {
      model_id: 'MiniMax-M4', display_name: 'M4', provider_id: 'minimax',
      context_limit: 400000, context_window_options: [400000, 1000000],
      effort_options: ['default', 'low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'default',
      thinking_config: { mode: 'forced_on' }, supported_variants: ['', 'thinking'],
    },
    {
      model_id: 'DeepSeek-Flash', display_name: 'DeepSeek-Flash-1214', provider_id: 'minimax',
      context_limit: 400000, effort_options: ['default', 'low'], default_effort: 'low',
      thinking_config: { mode: 'forced_on' },
    },
    {
      model_id: 'MiniMax-M3', display_name: 'M3', provider_id: 'minimax',
      context_limit: 400000, thinking_config: { mode: 'switchable', default_value: 'true' },
    },
    {
      model_id: 'MiniMax-M3.1-Flash', display_name: 'M3.1-Flash', provider_id: 'minimax',
      context_limit: 512000, thinking_config: { mode: 'forced_on' },
    },
    { model_id: 'Other', display_name: 'Other', provider_id: 'other' },
    { model_id: 'MiniMax-M4', display_name: 'duplicate' },
  ],
}
{
  const models = parseModelConfig(configJson)
  check(models.length === 4, 'parseModelConfig keeps the 4 minimax models and drops foreign/duplicate ones', JSON.stringify(models.map(m => m.id)))
  const m4 = models.find(m => m.id === 'MiniMax-M4')
  check(m4.name === 'M4' && m4.contextWindow === 400000, 'M4 name and context limit parsed')
  check(m4.reasoning === true && m4.defaultEffort === 'default' && m4.efforts.length === 6, 'M4 efforts parsed')
  check(m4.thinkingMode === 'forced_on', 'thinking mode kept')
  const flash = models.find(m => m.id === 'DeepSeek-Flash')
  check(flash.name === 'DeepSeek-Flash-1214' && flash.defaultEffort === 'low' && flash.efforts.length === 2, 'display name / effort list / default effort parsed')
  const m3 = models.find(m => m.id === 'MiniMax-M3')
  check(m3.reasoning === false && m3.efforts.length === 0, 'switchable M3 without effort options offers no effort list')
  const m31 = models.find(m => m.id === 'MiniMax-M3.1-Flash')
  check(m31.reasoning === true && m31.efforts.length === 6 && m31.defaultEffort === 'default', 'forced_on without effort options falls back to the default effort list')
  check(m31.contextWindow === 512000, 'M3.1 context limit parsed')

  const bad = [
    [null, 'null payload'],
    [{}, 'missing models'],
    [{ models: [] }, 'empty models'],
    [{ models: [{ model_id: 'Other', provider_id: 'other' }] }, 'only foreign models'],
  ]
  for (const [input, label] of bad) {
    let threw = false
    try { parseModelConfig(input) } catch { threw = true }
    check(threw, `parseModelConfig rejects ${label}`)
  }
  const filtered = parseModelConfig({ models: [{ model_id: 'X', effort_options: ['default', 'bogus', 'low', 'low'] }] })
  check(filtered[0].efforts.map(e => e.id).join(',') === 'default,low', 'unknown / duplicate effort ids are dropped', JSON.stringify(filtered[0].efforts))
}

// ---- 2. MiniMaxCatalog -----------------------------------------------------
{
  let clock = 1_000_000
  let calls = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const changes = []
  const catalog = new MiniMaxCatalog({
    now: () => clock,
    ttlMs: 1000,
    failureTtlMs: 500,
    fetchModels: async () => {
      calls++
      if (calls === 1) await gate
      return parseModelConfig(configJson)
    },
    onChanged: source => changes.push(source),
  })
  const before = catalog.list()
  check(before === MINIMAX_MODELS, 'cold catalog serves the static table immediately')
  check(calls === 1, 'cold list starts one background refresh')
  const again = catalog.list()
  check(again === MINIMAX_MODELS && calls === 1, 'a second call while refreshing starts no extra request')
  release()
  await new Promise(resolve => setTimeout(resolve, 0))
  const cloud = catalog.list()
  check(cloud.length === 4 && cloud[0].id === 'MiniMax-M4' && cloud[0].name === 'M4', 'refreshed cloud table is served', JSON.stringify(cloud.map(m => m.id)))
  check(changes.length === 1 && changes[0] === 'cloud', 'onChanged fires once when the cloud table arrives', JSON.stringify(changes))
  check(catalog.snapshot().source === 'cloud', 'snapshot reports the cloud source')

  clock += 500
  catalog.list()
  check(calls === 1, 'fresh table does not refresh')
  clock += 1000
  catalog.list()
  await new Promise(resolve => setTimeout(resolve, 0))
  check(calls === 2, 'stale table triggers a background refresh')
  check(changes.length === 1, 'an unchanged table does not notify again', JSON.stringify(changes))

  const known = await catalog.resolve('MiniMax-M3.1-Flash')
  check(known?.contextWindow === 512000, 'resolve finds a cloud model')
  check(calls === 2, 'resolving a known model does not refresh')

  clock += 2000
  const unknown = await catalog.resolve('brand-new-model')
  check(unknown === undefined && calls === 3, 'resolving an unknown model refreshes once', `calls=${calls}`)
}

{
  let clock = 1_000_000
  let calls = 0
  const warnings = []
  const catalog = new MiniMaxCatalog({
    now: () => clock,
    ttlMs: 1000,
    failureTtlMs: 500,
    fetchModels: async () => { calls++; throw new Error('offline') },
    warn: message => warnings.push(message),
  })
  check(catalog.list() === MINIMAX_MODELS, 'failed refresh keeps the static table')
  await new Promise(resolve => setTimeout(resolve, 0))
  check(calls === 1 && warnings.length === 1, 'one warning per failed refresh', JSON.stringify(warnings))
  clock += 200
  catalog.list()
  await new Promise(resolve => setTimeout(resolve, 0))
  check(calls === 1, 'failure TTL suppresses an immediate retry')
  clock += 400
  catalog.list()
  await new Promise(resolve => setTimeout(resolve, 0))
  check(calls === 2, 'retry resumes after the failure TTL')
  check(catalog.snapshot().source === 'static' && catalog.snapshot().error === 'offline', 'snapshot exposes the failure')
}

// ---- 3. credit / membership parsers ---------------------------------------
const now = 1_800_000_000_000
const detailsJson = {
  details: [
    { credit_type: 2, granted_amount: '400.00', remaining_amount: '140.73', consumed_amount: '259.27', granted_at_ms: now - 86400000, expire_at_ms: now + 86400000 },
    { credit_type: 1, granted_amount: '1000', remaining_amount: '500.5', consumed_amount: '499.5', granted_at_ms: now - 1000, expire_at_ms: now + 3 * 86400000 },
    { credit_type: 2, granted_amount: '400.00', remaining_amount: '400.00', consumed_amount: '0', granted_at_ms: now - 90 * 86400000, expire_at_ms: now - 60 * 86400000 },
    { credit_type: 9, granted_amount: '10', remaining_amount: '10', consumed_amount: '0', granted_at_ms: now, expire_at_ms: now + 1000 },
    { credit_type: 2, granted_amount: 'oops', remaining_amount: '1', consumed_amount: '0', granted_at_ms: now, expire_at_ms: now + 1000 },
  ],
  total_count: 5,
}
{
  const parsed = parseCreditDetails(detailsJson, now)
  check(parsed.items.length === 3, 'credit parser keeps purchased + free grants with numeric amounts', String(parsed.items.length))
  check(parsed.totalRemaining === 641.23, 'total remaining sums only active grants', String(parsed.totalRemaining))
  check(parsed.purchasedRemaining === 500.5 && parsed.freeRemaining === 140.73, 'per-kind totals', JSON.stringify({ p: parsed.purchasedRemaining, f: parsed.freeRemaining }))
  check(parsed.nextExpireAtMs === now + 86400000, 'next expiry is the soonest active grant', String(parsed.nextExpireAtMs))
  check(parsed.items[0].expired === true && parsed.items[0].remaining === 400, 'expired grant flagged but kept')
  let threw = false
  try { parseCreditDetails({}, now) } catch { threw = true }
  check(threw, 'credit parser rejects a missing details array')
}

const membershipJson = {
  plan_type: 1, plan_name: '', expires_at: 0, has_token_plan: false,
  subscription_type: 'none', upgrade_action: 'Month',
  op_credit_summary: { total_remaining_amount: '140.73', purchased_remaining_amount: '0', free_remaining_amount: '140.73' },
  model_display: {
    'minimax/MiniMax-M3': { access_state: 'available' },
    'minimax/MiniMax-M4': { access_state: 'upgrade', suggest_combo_id: '320001' },
  },
  base_resp: { status_code: 0, status_msg: 'success' },
}
{
  const parsed = parseMembership(membershipJson)
  check(parsed.subscriptionType === 'none' && parsed.planName === '' && parsed.hasTokenPlan === false, 'membership plan fields parsed')
  check(parsed.totalRemaining === 140.73 && parsed.freeRemaining === 140.73, 'membership credit summary parsed')
  check(parsed.modelAccess['MiniMax-M3'] === 'available' && parsed.modelAccess['MiniMax-M4'] === 'upgrade', 'model access states parsed')
  check(parsed.expiresAtMs === undefined, 'zero expiry omitted')
  let threw = false
  try { parseMembership(null) } catch { threw = true }
  check(threw, 'membership parser rejects a non-object')
}

// ---- 4. MiniMaxAccountInfo (scripted) -------------------------------------
function scriptedFetch(script) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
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
const fakeCredential = { key: 'com.minimax.mcode.oauth.prod.cn\0test', accessToken: 'mmoat_test', refreshToken: 'mmort_test', expiresAtMs: Date.now() + 3600_000 }
const fakeStore = {
  hasAccounts: async () => true,
  candidates: async () => [fakeCredential],
  refresh: async () => { throw new Error('unexpected refresh') },
}

{
  const fetchImpl = scriptedFetch([
    { body: { details: detailsJson.details, total_count: 5, base_resp: { status_code: 0, status_msg: 'ok' } } },
    { body: membershipJson },
    { body: { details: detailsJson.details, total_count: 5 } },
    { body: membershipJson },
  ])
  let changed = 0
  const account = new MiniMaxAccountInfo({ region, store: fakeStore, fetchImpl, now: () => now, onAccessChanged: () => { changed++ } })
  const overview = await account.overview()
  const creditCall = new URL(fetchImpl.calls[0].url)
  check(creditCall.origin === 'https://code.minimax.cn' && creditCall.pathname === '/minimax-cloud/api/v1/credit/details', 'credits hit the cloud credit endpoint', creditCall.pathname)
  check(creditCall.searchParams.get('client') === 'desktop' && creditCall.searchParams.get('timezone_offset') !== null, 'credits carry desktop params')
  const membershipCall = new URL(fetchImpl.calls[1].url)
  check(fetchImpl.calls[1].init.method === 'POST' && fetchImpl.calls[1].init.body === '{}', 'membership is a POST with an empty JSON object')
  check(membershipCall.pathname === '/matrix/api/v1/commerce/get_membership_info', 'membership hits the commerce endpoint', membershipCall.pathname)
  check(overview.credits?.totalRemaining === 641.23 && overview.membership?.modelAccess['MiniMax-M4'] === 'upgrade', 'overview merges credits and membership')
  check(overview.errors === undefined, 'no errors on success')
  check(!JSON.stringify(overview).includes('mmoat_'), 'overview leaks no token')

  const snapshot = account.accessSnapshot()
  check(snapshot?.['MiniMax-M3'] === 'available', 'access snapshot returns cached states')
  check(changed === 1, 'onAccessChanged fires when states arrive', String(changed))
  account.accessSnapshot()
  check(changed === 1, 'unchanged cached states do not notify again')
  const refreshed = await account.overview()
  check(refreshed.credits?.totalRemaining === 641.23, 'second overview still parses')
}

{
  const fetchImpl = scriptedFetch([
    { status: 500, body: { error: 'boom' } },
    { body: membershipJson },
  ])
  const account = new MiniMaxAccountInfo({ region, store: fakeStore, fetchImpl, now: () => now })
  const overview = await account.overview()
  check(overview.credits === undefined && overview.membership !== undefined, 'a failing credits call still yields membership')
  check(typeof overview.errors?.credits === 'string' && overview.errors.membership === undefined, 'credits failure isolated under errors', JSON.stringify(overview.errors))
}

// ---- 5. adapter badges + cloud resolution ---------------------------------
{
  const catalog = new MiniMaxCatalog({ fetchModels: async () => parseModelConfig(configJson) })
  await catalog.refresh()
  const adapter = new MiniMaxAdapter({
    provider: 'minimax', displayName: 'MiniMax', baseURL: 'https://example.invalid/v1',
    store: fakeStore, catalog,
    modelAccess: () => ({ 'MiniMax-M4': 'upgrade', 'MiniMax-M3': 'available' }),
  })
  const models = await adapter.listModels('minimax')
  check(models.length === 4 && models[0].id === 'MiniMax-M4', 'adapter lists the cloud table')
  check(models[0].badge?.tone === 'warning' && models[0].badge.text.zh === '需升级', 'upgrade model carries a badge', JSON.stringify(models[0].badge))
  check(models.find(m => m.id === 'MiniMax-M3')?.badge === undefined, 'available model has no badge')
  check(models.find(m => m.id === 'DeepSeek-Flash')?.name === 'DeepSeek-Flash-1214', 'cloud display name advertised')

  const info = await adapter.resolveModel('minimax', 'MiniMax-M3')
  check(info.context.contextWindow === 400000 && info.reasoning === undefined, 'resolveModel uses the cloud entry (M3: no reasoning)', JSON.stringify(info))
  const flash = await adapter.resolveModel('minimax', 'DeepSeek-Flash')
  check(flash.reasoning?.defaultEffort === 'low' && flash.reasoning.efforts.length === 2, 'resolveModel reflects cloud efforts', JSON.stringify(flash.reasoning))
  const unknown = await adapter.resolveModel('minimax', 'made-up')
  check(unknown.id === 'made-up' && unknown.context.contextWindow === 512000, 'unknown model falls back to defaults')
}

// ---- 6. live endpoints with the local account -----------------------------
{
  const vaultDir = mkdtempSync(join(tmpdir(), 'mm-overview-test-'))
  const store = new MiniMaxCredentialStore({ region, authFile: defaultAuthFile('cn'), vaultFile: join(vaultDir, 'vault.json') })
  const account = new MiniMaxAccountInfo({ region, store })
  try {
    const overview = await account.overview()
    if (overview.credits === undefined && /token 续期失败|凭据已过期/u.test(String(overview.errors?.credits ?? ''))) {
      // The desktop app's own grant may be stale; skip instead of failing.
      console.log('  skip live overview: 本机桌面端凭据已过期，请在 MiniMax Code 桌面端重新登录后再跑')
    } else {
      check(overview.credits !== undefined && typeof overview.credits.totalRemaining === 'number', 'live credits parsed', JSON.stringify(overview.credits?.items?.length))
      check(overview.credits.items.every(item => item.granted >= item.remaining), 'live grants have granted >= remaining')
      check(overview.membership !== undefined && typeof overview.membership.subscriptionType === 'string', 'live membership parsed', overview.membership?.subscriptionType)
      check(Object.keys(overview.membership.modelAccess).length > 0, 'live model access states present', JSON.stringify(overview.membership.modelAccess))
      check(!JSON.stringify(overview).includes('mmoat_'), 'live overview leaks no token')
      console.log('  live overview:', JSON.stringify({
        total: overview.credits.totalRemaining,
        free: overview.credits.freeRemaining,
        purchased: overview.credits.purchasedRemaining,
        grants: overview.credits.items.length,
        plan: overview.membership.subscriptionType,
        access: overview.membership.modelAccess,
      }))
    }
  } finally {
    rmSync(vaultDir, { recursive: true, force: true })
  }
}

console.log(failures === 0 ? '\nOVERVIEW CHECKS PASSED' : `\n${failures} OVERVIEW CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
