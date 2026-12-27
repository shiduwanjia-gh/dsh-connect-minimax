globalThis.window = { __ModuleLoader__: { load(entry) { globalThis.__entry = entry } } }
await import('../client.js')
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: initial => ({ current: initial }),
  useCallback: fn => fn,
  Fragment: 'fragment',
}
const mod = globalThis.__entry.factory(name => { if (name !== 'react') throw new Error(name); return react })
const registered = []
const ctx = { effect: fn => fn(), locale: { register: () => () => {}, bind: () => k => k }, slots: { inject: (n, f) => f(), register: (opts, comp) => { registered.push({ opts, comp }); return () => {} } } }
mod.apply(ctx)
const section = registered.find(e => e.opts.name === 'settings.section')
const tree = section.comp({ t: (k, p) => p ? k + JSON.stringify(p) : k })
const dump = (node, depth = 0) => {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') { console.log(' '.repeat(depth) + JSON.stringify(node)); return }
  if (Array.isArray(node)) { node.forEach(n => dump(n, depth)); return }
  console.log(' '.repeat(depth) + String(typeof node.type === 'function' ? node.type.name : node.type))
  if (node.children) node.children.forEach(c => dump(c, depth + 2))
  if (node.type && typeof node.type === 'function') { /* nested components not expanded */ }
}
dump(tree)
console.log('render ok')
