// Shared by the Node runner and the browser page. Exercise real imports,
// exported functions, and a result that depends on every generated module.
export function fixture() {
  const files = {}
  const imports = [], calls = []
  let expected = 0
  for (let i = 1; i <= 64; i++) {
    const name = 'mix' + i
    const body = []
    let value = i
    for (let j = 1; j <= 16; j++) {
      const salt = i * 257 + j
      body.push('  x = Math.imul(x ^ ' + salt + ', 16777619) >>> 0')
      value = Math.imul(value ^ salt, 16777619) >>> 0
    }
    files[name + '.js'] = ['export function ' + name + '(x) {', ...body, '  return x', '}', ''].join('\n')
    imports.push('import { ' + name + ' } from "./' + name + '.js"')
    calls.push(name + '(' + i + ')')
    expected += value
  }
  files['entry.js'] = imports.join('\n') + '\nglobalThis.bundleResult = ' + calls.join(' + ') + '\n'
  return { files, expected }
}

export const options = {
  entryPoints: ['./entry.js'], bundle: true, write: false, format: 'iife',
  platform: 'browser', target: 'es2022', minify: false, logLevel: 'silent',
}

export async function measure(setup, expected) {
  const start = performance.now()
  const build = await setup()
  const warm = []
  let cold, code
  for (let i = 0; i < 8; i++) {
    const before = performance.now()
    code = await build()
    const end = performance.now()
    if (i === 0) cold = end - start
    if (i >= 3) warm.push(end - before)
    // Only execute our generated, local fixture. Check every build outside
    // the timed section, including the two discarded warm-up runs.
    delete globalThis.bundleResult
    Function(code)()
    if (globalThis.bundleResult !== expected) throw new Error('Incorrect bundle result')
    delete globalThis.bundleResult
  }
  return { cold, warm, code }
}

export async function inBrowser(engine) {
  const { files, expected } = fixture()
  const plugins = [{
    name: 'memory',
    setup(api) {
      api.onResolve({ filter: /^\.\// }, ({path}) => ({ path: '/' + path.slice(2), namespace: 'memory' }))
      api.onLoad({ filter: /.*/, namespace: 'memory' }, ({path}) => ({ contents: files[path.slice(1)], loader: 'js' }))
    },
  }]
  return measure(async () => {
    const api = await import('/' + engine + '.mjs')
    await api.initialize({ wasmURL: '/' + engine + '.wasm', worker: false })
    return async () => (await api.build({ ...options, plugins })).outputFiles[0].text
  }, expected)
}
