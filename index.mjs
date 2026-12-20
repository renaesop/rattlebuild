const encoder = new TextEncoder()
const maxInput = 256 * 1024
let pending

async function load() {
  const url = new URL('./dist/rattlebuild.wasm', import.meta.url)
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const { readFile } = await import('node:fs/promises')
    return WebAssembly.compile(await readFile(url))
  }
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not load rattlebuild.wasm (' + response.status + ')')
  return WebAssembly.compile(await response.arrayBuffer())
}

function compile() {
  return pending ??= load().catch(error => {
    pending = undefined
    throw error
  })
}

// Each call owns its memory, input cursor, and output. Only compiled code is shared.
function run(module, input) {
  let cursor = 0
  const stdout = []
  const stderr = []
  const bytes = (ptr, len) => new Uint8Array(instance.exports.memory.buffer,
    Number(ptr) >>> 0, Number(len))
  function write(fd, ptr, len) {
    const output = Number(fd) === 1 ? stdout : stderr
    output.push(bytes(ptr, len).slice())
    return len
  }
  const instance = new WebAssembly.Instance(module, {
    rattle: {
      abort(kind) { throw new Error('Rattle abort ' + kind) },
      trap(ptr, len) { throw new Error(new TextDecoder().decode(bytes(ptr, len))) },
      remainder(a, b) { return a % b },
    },
    sys: {
      read(fd, ptr, len) {
        if (Number(fd) !== 0) return -9n
        const chunk = input.subarray(cursor, cursor + Number(len))
        bytes(ptr, chunk.length).set(chunk)
        cursor += chunk.length
        return BigInt(chunk.length)
      },
      write,
      report(ptr, len) { return write(2, ptr, len) },
    },
  })
  const status = instance.exports._start()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const text = (status ? stderr : stdout)
    .map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
  if (status) throw new SyntaxError(text || 'Invalid source')
  return text
}

function inputFor(source, loader, minify, bundle) {
  if (typeof source !== 'string') throw new TypeError('Expected a source string')
  if (loader !== 'ts' && loader !== 'js') throw new TypeError('Expected js or ts loader')
  if (typeof minify !== 'boolean') throw new TypeError('Expected a boolean minify option')
  const flags = Number(loader === 'ts') + 2 * Number(minify) + 4 * Number(bundle)
  if (source.length > maxInput) throw new RangeError('Input exceeds 256 KiB')
  const input = encoder.encode(flags + source)
  if (input.length > maxInput + 1) throw new RangeError('Input exceeds 256 KiB')
  return input
}

export async function transform(source, options = {}) {
  const { loader = 'js', minify = false } = options
  for (const name of Object.keys(options)) {
    if (name !== 'loader' && name !== 'minify') throw new TypeError('Unknown option ' + name)
  }
  const input = inputFor(source, loader, minify, false)
  return { code: run(await compile(), input), warnings: [] }
}


// Paths are keys in a virtual file map. Never resolve them on the host.
function normalize(path) {
  const result = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!result.length) throw new Error('Path escapes virtual root')
      result.pop()
    } else result.push(part)
  }
  return result.join('/')
}

export async function build(options) {
  const { files, entryPoints, minify = false, write = false, bundle = true } = options
  for (const key of Object.keys(options)) {
    if (!['files', 'entryPoints', 'minify', 'write', 'bundle'].includes(key)) {
      throw new TypeError('Unknown option ' + key)
    }
  }
  if (write !== false || bundle !== true) throw new Error('Expected write: false and bundle: true')
  if (!Array.isArray(entryPoints) || entryPoints.length !== 1 || typeof entryPoints[0] !== 'string') {
    throw new TypeError('Expected one virtual entry point')
  }
  if (!files || typeof files !== 'object') throw new TypeError('Expected a virtual file map')
  const sources = new Map()
  const taken = new Set()
  for (const [path, source] of Object.entries(files)) {
    const key = normalize(path)
    if (sources.has(key)) throw new Error('Duplicate module ' + key)
    if (typeof source !== 'string') throw new TypeError('Expected text for ' + key)
    sources.set(key, source)
    // Keep generated top-level names out of every original scope.
    for (const m of source.matchAll(/__rb[0-9]+_/g)) taken.add(m[0])
  }

  let serial = 0
  while (taken.has('__rb' + serial + '_')) serial++
  const prefix = '__rb' + serial + '_'
  const entry = normalize(entryPoints[0])
  const module = await compile()
  const done = new Map()
  const visiting = new Set()
  const chunks = []
  const nl = minify ? '' : '\n'

  function visit(path) {
    if (done.has(path)) return done.get(path)
    if (visiting.has(path)) throw new Error('Circular import at ' + path)
    if (visiting.size >= 64) throw new Error('Module depth limit exceeded')
    if (!sources.has(path)) throw new Error('Missing module ' + path)
    if (!/\.[jt]s$/.test(path)) throw new Error('Expected .js or .ts in ' + path)
    visiting.add(path)
    const input = inputFor(sources.get(path), path.endsWith('.ts') ? 'ts' : 'js', minify, true)
    const result = run(module, input)
    const boundary = result.indexOf('\n\n')
    if (boundary < 0) throw new Error('Missing module header')
    const header = result.slice(0, boundary)
    const names = []
    const args = []
    const values = []
    let dependency
    // Each record is emitted by the Rattle parser, never parsed from JS text.
    for (const line of header ? header.split('\n') : []) {
      const [kind, key, local] = line.split(' ')
      if (kind === 'I') {
        if (!key.startsWith('./') && !key.startsWith('../')) throw new Error('Expected relative import ' + key)
        dependency = visit(normalize(path.slice(0, path.lastIndexOf('/') + 1) + key))
      } else if (kind === 'B') {
        const index = dependency.names.indexOf(key)
        if (index < 0) throw new Error('Missing export ' + key)
        if (args.includes(local)) throw new Error('Duplicate binding ' + local)
        args.push(local)
        values.push(dependency.id + '[' + index + ']')
      } else if (kind === 'E') {
        if (names.includes(key)) throw new Error('Duplicate export ' + key)
        names.push(key)
      } else throw new Error('Invalid module record')
    }
    const id = prefix + done.size
    const code = result.slice(boundary + 2)
    chunks.push('const ' + id + '=((' + args.join(',') + ')=>{' + nl + code +
      (minify ? '' : '\n') + ';return [' + names.join(',') + ']})(' + values.join(',') + ');')
    visiting.delete(path)
    done.set(path, { id, names })
    return done.get(path)
  }

  const root = visit(entry)
  const exports = root.names.map((name, i) => {
    const local = prefix + 'e' + i
    chunks.push('const ' + local + '=' + root.id + '[' + i + '];')
    return local + ' as ' + name
  })
  chunks.push('export{' + exports.join(',') + '};')
  const text = chunks.join(nl)
  return { outputFiles: [{ path: 'bundle.js', text, contents: encoder.encode(text) }], warnings: [] }
}
