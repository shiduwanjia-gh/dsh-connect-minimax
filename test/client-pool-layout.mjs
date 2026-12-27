/**
 * Settings-card layout test for dsh-connect-minimax.
 *
 *   node test/client-pool-layout.mjs
 *
 * Renders the MiniMax settings section with a tiny hook-capable React stub and
 * a stubbed same-origin fetch, then checks the layout rules:
 *  - account pool enabled: the single-account daily check-in panel is hidden,
 *    the auto check-in card is shown, and the overview renders the summed
 *    pool balance with per-account lines;
 *  - account pool disabled: the daily check-in panel is shown and the overview
 *    keeps the single-account label.
 */
globalThis.window = { __ModuleLoader__: { load(entry) { globalThis.__entry = entry } } }
globalThis.document = { baseURI: 'http://127.0.0.1:4684/', visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }

// ---- tiny hook runtime -----------------------------------------------------
let dirty = false
let current = null
let hookIndex = 0
const instances = new Map()

function instanceFor(path, type) {
  let inst = instances.get(path)
  if (inst === undefined) {
    inst = { type, hooks: [], effects: [], cleanups: [] }
    instances.set(path, inst)
  }
  return inst
}

const React = {
  Fragment: 'fragment',
  createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
  useState(initial) {
    const inst = current
    const i = hookIndex++
    if (!(i in inst.hooks)) inst.hooks[i] = typeof initial === 'function' ? initial() : initial
    const set = (next) => {
      const value = typeof next === 'function' ? next(inst.hooks[i]) : next
      if (!Object.is(value, inst.hooks[i])) { inst.hooks[i] = value; dirty = true }
    }
    return [inst.hooks[i], set]
  },
  useRef(initial) {
    const inst = current
    const i = hookIndex++
    if (!(i in inst.hooks)) inst.hooks[i] = { current: initial }
    return inst.hooks[i]
  },
  useCallback(fn, deps) {
    const inst = current
    const i = hookIndex++
    const prev = inst.hooks[i]
    if (prev !== undefined && Array.isArray(deps) && prev.deps.length === deps.length && prev.deps.every((value, k) => Object.is(value, deps[k]))) return prev.fn
    inst.hooks[i] = { fn, deps: deps ?? [] }
    return fn
  },
  useEffect(effect, deps) {
    const inst = current
    const i = hookIndex++
    inst.effects[i] = { effect, deps }
  },
}

// ---- stubbed same-origin API ------------------------------------------------
let poolEnabled = true
const accounts = [
  { id: 'aaaaaaaa', label: 'aaaaaaaa', source: 'desktop', expiresAtMs: Date.now() + 3600_000, expired: false },
  { id: 'bbbbbbbb', label: 'bbbbbbbb', source: 'login', expiresAtMs: Date.now() + 7200_000, expired: false },
]
const panel = { scene: 2, days: [{ day_no: 1, points: 400, status: 2, is_today: true, bonus_points: 0 }], claimable: true, claimedToday: false, streak: 0 }
const routes = {
  'plugins/dsh-connect-minimax/status': () => ({
    hasAccounts: true, accounts, pool: { enabled: poolEnabled, members: poolEnabled ? 2 : 0 },
  }),
  'plugins/dsh-connect-minimax/pool': () => ({
    accounts: accounts.map(item => ({ ...item, member: poolEnabled, preferred: false, position: 0, available: true })),
    pool: { enabled: poolEnabled, memberIds: poolEnabled ? accounts.map(item => item.id) : [], preferredAccountId: null, order: [] },
    hidden: 0,
  }),
  'plugins/dsh-connect-minimax/overview': () => (poolEnabled
    ? {
      credits: { items: [], totalRemaining: 200, freeRemaining: 200, purchasedRemaining: 0 },
      membership: { subscriptionType: 'none', planName: '', hasTokenPlan: false, modelAccess: {} },
      pool: { enabled: true, count: 2, accounts: accounts.map(item => ({ accountId: item.id, accountLabel: item.label, totalRemaining: 100 })) },
    }
    : { credits: { items: [], totalRemaining: 100, freeRemaining: 100, purchasedRemaining: 0 }, membership: { subscriptionType: 'none', planName: '', hasTokenPlan: false, modelAccess: {} } }),
  'plugins/dsh-connect-minimax/checkin/status': () => ({ ...panel, accountId: accounts[0].id, accountLabel: accounts[0].label }),
  'plugins/dsh-connect-minimax/auto-checkin': () => ({ enabled: poolEnabled, last: null }),
}
globalThis.fetch = async (url, init) => {
  const path = String(url).replace(/^\/+/u, '').split('?')[0]
  const body = routes[path]?.()
  if (body === undefined) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

// ---- module + section --------------------------------------------------------
await import('../client.js')
const mod = globalThis.__entry.factory(name => { if (name !== 'react') throw new Error(name); return React })
const registered = []
const ctx = { effect: fn => fn(), locale: { register: () => () => {}, bind: () => k => k }, slots: { inject: (n, f) => f(), register: (opts, comp) => { registered.push({ opts, comp }); return () => {} } } }
mod.apply(ctx)
const section = registered.find(entry => entry.opts.name === 'settings.section')

// ---- renderer ---------------------------------------------------------------
function expand(node, path, out) {
  if (node === null || node === undefined || node === false || node === true) return
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return }
  if (Array.isArray(node)) { node.forEach((child, i) => expand(child, `${path}.${i}`, out)); return }
  const type = node.type
  if (typeof type === 'function') {
    const inst = instanceFor(path, type)
    const previous = current
    current = inst
    hookIndex = 0
    let result
    try {
      result = type(node.props ?? {})
    } finally {
      current = previous
    }
    expand(result, `${path}>`, out)
    return
  }
  if (node.props?.disabled !== undefined && node.props.disabled !== false) out.push(`[disabled]`)
  for (const [key, value] of Object.entries(node.props ?? {})) {
    if (key === 'children') continue
    if (key === 'aria-label' || key === 'placeholder') out.push(`{${key}=${String(value)}}`)
  }
  const children = node.children ?? node.props?.children
  if (children !== undefined) {
    const list = Array.isArray(children) ? children : [children]
    list.forEach((child, i) => expand(child, `${path}.${i}`, out))
  }
}

async function renderAll(t, limit = 12) {
  let text = ''
  for (let pass = 0; pass < limit; pass++) {
    dirty = false
    const out = []
    expand(React.createElement(section.comp, { t }), 'root', out)
    text = out.join(' | ')
    // Run effects whose dependencies changed, then let their promises settle.
    for (const inst of instances.values()) {
      inst.effects.forEach((entry, i) => {
        if (entry === undefined) return
        const previous = inst.effectDeps?.[i]
        const changed = previous === undefined || entry.deps.length !== previous.length || entry.deps.some((value, k) => !Object.is(value, previous[k]))
        if (!changed) return
        inst.cleanups[i]?.()
        inst.cleanups[i] = entry.effect()
      })
      inst.effectDeps = inst.effects.map(entry => entry?.deps)
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    if (!dirty) break
  }
  return text
}

const t = (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`)
let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failures++
}

// ---- pool enabled -------------------------------------------------------------
{
  poolEnabled = true
  instances.clear()
  const text = await renderAll(t)
  check(text.includes('auto.title'), 'pool enabled: the auto check-in card is rendered', text.slice(0, 400))
  check(!text.includes('checkin.title'), 'pool enabled: the single-account daily check-in panel is hidden', text.slice(0, 400))
  check(text.includes('pool.overviewSum'), 'pool enabled: overview uses the summed balance label', text.slice(0, 600))
  check(text.includes('"totalRemaining":200') || text.includes('200'), 'pool enabled: overview renders the summed credits')
  check(text.includes('aaaaaaaa') && text.includes('bbbbbbbb'), 'pool enabled: overview lists per-account balances')
}

// ---- pool disabled -------------------------------------------------------------
{
  poolEnabled = false
  instances.clear()
  const text = await renderAll(t)
  check(text.includes('checkin.title'), 'pool disabled: the daily check-in panel is rendered', text.slice(0, 400))
  check(text.includes('auto.title'), 'pool disabled: the auto check-in card is still available', text.slice(0, 400))
  check(text.includes('overview.total'), 'pool disabled: overview keeps the single-account label', text.slice(0, 600))
  check(!text.includes('pool.overviewSum'), 'pool disabled: the summed label is not used')
}

console.log(failures === 0 ? '\nLAYOUT CHECKS PASSED' : `\n${failures} LAYOUT CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
