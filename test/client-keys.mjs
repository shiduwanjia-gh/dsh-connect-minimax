globalThis.window = { __ModuleLoader__: { load(entry) { globalThis.__entry = entry } } }
await import('../client.js')
const react = { createElement: () => null, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: () => ({ current: undefined }), useCallback: fn => fn, Fragment: 'fragment' }
const mod = globalThis.__entry.factory(name => { if (name !== 'react') throw new Error(name); return react })
const dicts = []
const ctx = { effect: fn => fn(), locale: { register: (ns, d) => { dicts.push(d); return () => {} }, bind: () => k => k }, slots: { inject: (n, f) => f(), register: () => () => {} } }
mod.apply(ctx)
const [d] = dicts
const zh = Object.keys(d.zh), en = Object.keys(d.en)
const missingEn = zh.filter(k => !en.includes(k)); const missingZh = en.filter(k => !zh.includes(k))
console.log('zh keys', zh.length, 'en keys', en.length, 'missingEn', missingEn, 'missingZh', missingZh)
console.log('overview keys:', zh.filter(k => k.startsWith('overview.')).length)

