export const version = '0.3.0-dev.6'
const encoder = new TextEncoder()
const maxInput = 256 * 1024
let pending, cached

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
  if (cached) return cached
  if (!pending) {
    const task = load().then(module => {
      if (pending === task) cached = module
      return module
    }).finally(() => { if (pending === task) pending = undefined })
    pending = task
  }
  return pending
}

function compileSync() {
  if (cached) return cached
  const url = new URL('./dist/rattlebuild.wasm', import.meta.url)
  const fs = url.protocol === 'file:' && typeof process !== 'undefined' && process.getBuiltinModule?.('fs')
  if (!fs) throw new Error('Initialize with an async call before using the synchronous API')
  return cached = new WebAssembly.Module(fs.readFileSync(url))
}

export function stop() {
  pending = cached = undefined
}

function logPolicy(options, scope) {
  const {logOverride:levels} = options
  if (levels === undefined) return
  if (!levels || typeof levels !== 'object' || Array.isArray(levels)) fail(scope,'Invalid logOverride')
  const overrides = new Map(Object.entries(levels))
  for (const [id,value] of overrides) {
    if (!['bigint','css-syntax-error','unsupported-css-property','invalid-@layer','unsupported-@namespace','tsconfig.json'].includes(id) ||
        !['silent','verbose','debug','info','warning','error'].includes(value)) fail(scope,'Invalid logOverride for ' + id)
  }
  return {scope,overrides}
}

function readDiagnostics(text, input, file, warnings, partialCode, policy) {
  const bytes = input.subarray(input.sourceOffset)
  const errors = [], diagnostics = []
  const css = (input[input.flagIndex] & 56) === 48
  const starts = [0]
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i+1] === 10) i++
    if (!css && bytes[i] === 226 && bytes[i+1] === 128 && (bytes[i+2] === 168 || bytes[i+2] === 169)) {
      starts.push(i+3)
      i += 2
      continue
    }
    if (bytes[i] === 10 || bytes[i] === 13 || (css && bytes[i] === 12)) starts.push(i+1)
  }
  const lines = new Map()
  function location(offset, length, suggestion = '') {
    if (offset < 0) return null
    let lo = 0, hi = starts.length
    while (lo+1 < hi) {
      const mid = (lo+hi) >>> 1
      if (starts[mid] > offset) hi = mid
      else lo = mid
    }
    if (!lines.has(lo)) {
      const line = bytes.subarray(starts[lo], starts[hi] ?? bytes.length)
      lines.set(lo, new TextDecoder('utf-8',{ignoreBOM:true}).decode(line).replace(css ? /(?:\r\n?|\f|\n)$/ : /(?:\r\n?|\n|\u2028|\u2029)$/,''))
    }
    return {file, namespace:'file', line:lo+1, column:offset-starts[lo], length,
      lineText:lines.get(lo), suggestion}
  }
  for (const record of text.split('\n')) {
    if (!record) continue
    const [offset,length,message,prev,size,note,suggestion,level = 'warning',code] = JSON.parse(record)
    const id = code ?? (level === 'error' ? '' : suggestion ? 'unsupported-css-property' : 'css-syntax-error')
    const severity = level === 'error' ? level : policy?.overrides.get(id) ?? level
    if (severity !== 'warning' && severity !== 'error') continue
    const item = {id,pluginName:'',text:message,location:location(offset,length,suggestion),
      notes:note ? [{text:note,location:location(prev,size)}] : [],detail:undefined}
    diagnostics.push(item)
    if (severity === 'error') errors.push(item)
    else warnings.push(item)
  }
  if (errors.length) {
    let message = errors[0].text
    if (policy && errors.some(e=>e.id && policy.overrides.get(e.id) === 'error')) {
      message = policy.scope + ' failed with ' + errors.length + (errors.length === 1 ? ' error:' : ' errors:')
      for (const {location:at,text} of errors) {
        message += '\n' + (at ? at.file + ':' + at.line + ':' + at.column + ': ' : '') + 'ERROR: ' + text
      }
    }
    const error = new SyntaxError(message)
    Object.assign(error,{errors,warnings,diagnostics,partialCode})
    throw error
  }
}

// Each call owns its memory, input cursor, and output. Only compiled code is shared.
function run(module, input, warnings, sourcefile, policy) {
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
  if (status && text.startsWith('[')) readDiagnostics(text,input,sourcefile,warnings ?? [],'',policy)
  if (status) throw new SyntaxError(text || 'Invalid source')
  if (warnings && stderr.length) {
    const log = stderr.map(chunk => decoder.decode(chunk,{stream:true})).join('') + decoder.decode()
    readDiagnostics(log,input,sourcefile,warnings,text,policy)
  }
  return text
}

const dataLoaders = ['json', 'text', 'css']

const jsxKeys = ['jsx','jsxFactory','jsxFragment','jsxSideEffects','jsxDev','jsxImportSource','jsxRuntimeImports']

function jsxHeader(options, scope) {
  const {jsx='transform',jsxFactory='React.createElement',jsxFragment='React.Fragment',jsxSideEffects=false} = options
  const {jsxDev=false,jsxImportSource='react',jsxRuntimeImports=true} = options
  if (typeof jsxDev !== 'boolean') fail(scope,'"jsxDev" must be a boolean')
  if (typeof jsxRuntimeImports !== 'boolean') fail(scope,'"jsxRuntimeImports" must be a boolean')
  if (typeof jsxImportSource !== 'string' || !jsxImportSource || /[\r\n\0]/.test(jsxImportSource) || jsxImportSource.length > 1024) {
    fail(scope,'Invalid "jsxImportSource"')
  }
  if (jsx !== 'transform' && jsx !== 'preserve' && jsx !== 'automatic') fail(scope,'Unsupported "jsx" mode')
  if (typeof jsxSideEffects !== 'boolean') fail(scope,'"jsxSideEffects" must be a boolean')
  for (const [key,value] of Object.entries({jsxFactory,jsxFragment})) {
    if (typeof value !== 'string') fail(scope,'"' + key + '" must be a string')
    if (value.length > 256 || !/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(value)) {
      fail(scope,'Invalid "' + key + '" member expression')
    }
  }
  const settings = Number(jsx === 'preserve') + 2 * Number(jsxSideEffects) + 4 * Number(options.charset === 'ascii') +
    8 * Number(jsx === 'automatic') + 16 * Number(jsxDev) + 32 * Number(!jsxRuntimeImports)
  return String.fromCharCode(48 + settings) + jsxFactory + '\n' + jsxFragment + '\n' + jsxImportSource + '\n'
}

function minification(options) {
  const {minify = false, minifyWhitespace = minify, minifySyntax = minify} = options
  for (const [name, value] of Object.entries({minify,minifyWhitespace,minifySyntax})) {
    if (typeof value !== 'boolean') throw new TypeError('Expected a boolean ' + name + ' option')
  }
  return {compact:minifyWhitespace, syntax:minifySyntax}
}

function inputFor(source, loader, minify, bundle, treeShaking = false, roots = '', header = '', file = '<stdin>', syntax = false, parserOnly = false, ascii = false, features = 0) {
  if (typeof source !== 'string') throw new TypeError('Expected a source string')
  const data = dataLoaders.indexOf(loader)
  if (data < 0 && !['js', 'ts', 'jsx', 'tsx'].includes(loader)) throw new TypeError('Unsupported loader')
  if (typeof treeShaking !== 'boolean') throw new TypeError('Expected boolean treeShaking')
  const mode = data >= 0 ? 32 + 8 * data
    : Number(loader.startsWith('ts')) + 8 * Number(loader.endsWith('x')) + 16 * Number(treeShaking)
  if (loader !== 'jsx' && loader !== 'tsx') header = ''
  if (header) {
    if (/[\r\n\0]/.test(file) || file.length > 4096) throw new TypeError('Invalid JSX sourcefile')
    header += file + '\n'
  }
  const flags = mode + 64 * Number(!!header) + 2 * Number(minify) + 4 * Number(bundle)
  if (source.length > maxInput) throw new RangeError('Input exceeds 256 KiB')
  // The optional prefix leaves all eight legacy JS flags available.
  const extended = (syntax || ascii) && data < 0
  const prefix = features && (data < 0 || (data < 2 && (features & 3145728))) ? 5 : 0
  const input = encoder.encode(' '.repeat(prefix + (extended ? 2 : 1)) + header + roots + source)
  if (prefix) {
    input[0] = 120
    new DataView(input.buffer).setUint32(1, features, true)
  }
  input.flagIndex = prefix + (extended ? 1 : 0)
  input.sourceOffset = input.flagIndex + 1 + encoder.encode(header + roots).length
  if (extended) input[prefix] = (syntax ? parserOnly ? 59 : 60 : 58) + (ascii ? 3 : 0)
  input[input.flagIndex] = flags | (syntax && loader === 'css' ? 64 : 0)
  if (input.length > maxInput + input.sourceOffset) throw new RangeError('Input exceeds 256 KiB')
  return input
}

function fail(scope, text) {
  const error = new Error(scope + ' failed with 1 error:\nerror: ' + text)
  error.errors = [{id:'', pluginName:'', text, location:null, notes:[], detail:undefined}]
  error.warnings = []
  throw error
}

function inlineBase64(text) {
  const bytes = encoder.encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

// The target mask is the union of unavailable features. Keep thresholds
// as major and minor components, so e.g. Node 16.10 follows 16.9.
// The rows follow esbuild v0.28.2 internal/compat/js_table.go. The class
// and async passes handle related features as a group.
const engines = ['es','chrome','edge','firefox','ios','node','safari','deno','opera']
const baseTarget = [2015,51,18,53,11,6,11,1,38]
const featureTargets = [
  // feature, mask, ES, Chrome, Edge, Firefox, iOS, Node, Safari, Deno, Opera
  ['function-name-configurable',0,2015,43,12,38,10,4,10,1,30],
  ['class-field',1,2022,73,79,69,14,12,14,1,60],
  ['class-static-field',1,2022,73,79,75,14.5,12,14.1,1,60],
  ['class-private-field',2,2022,84,84,90,14.5,14.6,14.1,1,70],
  ['class-private-method',2,2022,84,84,90,15,14.6,15,1,70],
  ['class-private-brand-check',2,2022,91,91,90,15,16.9,15,1.9,77],
  ['class-static-blocks',4,2022,91,94,93,16.4,16.11,16.4,1.14,80],
  ['exponent-operator',8,2016,52,14,52,10.3,7,10.1,1,39],
  ['nullish-coalescing',16,2020,80,80,72,13.4,14,13.1,1,67],
  ['logical-assignment',32,2021,85,85,79,14,15,14,1.2,71],
  ['optional-chain',64,2020,91,91,74,13.4,16.9,13.1,1.9,77],
  ['async-await',128,2017,55,15,52,11,7.6,11,1,42],
  ['async-generator',256,2018,63,79,57,12,10,12,1,50],
  ['for-await',256,2018,63,79,57,12,10,12,1,50],
  ['object-rest-spread',512,2018,60,79,55,11.3,8.3,11.1,1,47],
  ['optional-catch-binding',1024,2019,66,79,58,11.3,10,11.1,1,53],
  [null,2048,2017,58,14,52,10,8,10,1,45], // trailing commas in calls and parameters
  ['bigint',4096,2020,67,79,68,14,10.4,14,1,54],
  ['top-level-await',8192,2022,89,89,89,15,14.8,15,1,75],
  ['arbitrary-module-namespace-names',16384,2022,90,Infinity,87,14.5,16,14.1,Infinity,Infinity],
  ['import-meta',131072,2020,64,79,62,12,10.4,11.1,1,51],
  [null,262144,2018,62,79,53,11,'8.10',11,1,49], // revised tagged template escapes
  ['using',32768,Infinity,141,141,141,Infinity,25,Infinity,Infinity,Infinity],
]
for (const kind of ['accessor','static-accessor','static-field','static-method']) {
  const from = kind === 'static-field' ? 'field' : 'method'
  const [, ...row] = featureTargets.find(([name]) => name === 'class-private-' + from)
  featureTargets.push(['class-private-' + kind,...row])
}

// Inline configuration has no file system or module resolution. Only
// strip comments outside strings, and retain whitespace between tokens.
function jsonConfig(text, scope) {
  if (text.length > maxInput) fail(scope,'tsconfigRaw exceeds 256 KiB')
  const chars = text.split('')
  if (chars[0] === '\uFEFF') chars[0] = ' '
  let last = -1
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '"') {
      for (i++; i < chars.length && chars[i] !== '"'; i++) if (chars[i] === '\\') i++
    } else if (ch === '/' && (chars[i+1] === '/' || chars[i+1] === '*')) {
      const line = chars[i+1] === '/'
      chars[i++] = ' '
      chars[i++] = ' '
      if (line) {
        while (i < chars.length && !/[\n\r]/.test(chars[i])) chars[i++] = ' '
        i--
      } else {
        while (i < chars.length && !(chars[i] === '*' && chars[i+1] === '/')) chars[i++] = ' '
        if (i === chars.length) fail(scope,'Unterminated comment in tsconfigRaw')
        chars[i++] = ' '
        chars[i] = ' '
      }
      continue
    } else if (/[ \n\r\t]/.test(ch)) continue
    else if ((ch === '}' || ch === ']') && chars[last] === ',') {
      let prev = last-1
      while (prev >= 0 && /[ \n\r\t]/.test(chars[prev])) prev--
      if (prev >= 0 && !'[,{'.includes(chars[prev])) chars[last] = ' '
    }
    last = i
  }
  try { return JSON.parse(chars.join('')) }
  catch { fail(scope,'Invalid JSON in tsconfigRaw') }
}

function rawConfig(value, scope) {
  if (value === undefined) return {}
  const obj = typeof value === 'string' ? jsonConfig(value,scope) : value
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(scope,'Invalid tsconfigRaw')
  const c = Object.hasOwn(obj,'compilerOptions') ? obj.compilerOptions : undefined
  if (c === undefined) return {}
  if (!c || typeof c !== 'object' || Array.isArray(c)) fail(scope,'Invalid tsconfigRaw.compilerOptions')
  return {...c}
}

function jsxConfig(options, c) {
  const {jsx,jsxFactory,jsxFragmentFactory,jsxImportSource} = c
  const mode = typeof jsx === 'string' ? jsx.toLowerCase() : ''
  const automatic = mode === 'react-jsx' || mode === 'react-jsxdev'
  return {...options,
    jsx:options.jsx ?? (automatic ? 'automatic' : undefined),
    jsxDev:options.jsxDev ?? (mode === 'react-jsxdev'),
    jsxFactory:options.jsxFactory ?? jsxFactory,
    jsxFragment:options.jsxFragment ?? jsxFragmentFactory,
    jsxImportSource:options.jsxImportSource ?? jsxImportSource}
}

function compilerFeatures({target, supported, keepNames = false}, scope, config) {
  if (typeof keepNames !== 'boolean') fail(scope,'Expected a boolean "keepNames" option')
  if (keepNames) {
    const targets = Array.isArray(target) ? target : [target]
    const override = supported && Object.hasOwn(supported,'function-name-configurable')
    const minimum = featureTargets[0]
    const incompatible = targets.some(name=>{
      const match = typeof name === 'string' && /^([a-z]+)([0-9]+)/.exec(name)
      const index = match ? engines.indexOf(match[1]) : -1
      return index >= 0 && name !== 'es6' && +match[2] < minimum[index+2]
    })
    if (override ? supported['function-name-configurable'] === false : incompatible) {
      const count = Object.keys(supported ?? {}).length
      const label = targets.map(name=>JSON.stringify(name ?? 'esnext')).join(', ')
      const extra = count ? ' + ' + count + (count === 1 ? ' override' : ' overrides') : ''
      fail(scope,'The "keep names" setting cannot be used with the configured target environment (' + label + extra + ')')
    }
  }
  let mask = targetFeatures({target,supported}) | (keepNames ? 524288 : 0)
  if (config.verbatimModuleSyntax === true || ['preserve','error'].includes(config.importsNotUsedAsValues)) mask |= 4194304
  if (config.verbatimModuleSyntax === true || config.preserveValueImports === true) mask |= 8388608
  // The TS target determines the default field policy, independently
  // of the requested JS output target.
  const oldFields = typeof config.target === 'string' && /^es(3|5|6|201[5-9]|202[01])$/i.test(config.target)
  if ((config.useDefineForClassFields ?? !oldFields) === false) mask |= 16777216
  if ((config.alwaysStrict ?? config.strict) === true) mask |= 33554432
  return mask
}

function globalPrefix(module, name, format, features, compact, charset) {
  if (name === undefined) return ''
  if (typeof name !== 'string' || format !== 'iife') throw new TypeError('Expected a global identifier for iife')
  const input = inputFor(name,'js',false,false,false,'','','',false,false,false,
    (features & 32) | Number(charset !== 'utf8') | (compact ? 2 : 0))
  input[input.flagIndex] = 121
  try { return run(module,input) }
  catch (error) { throw new SyntaxError('Invalid global identifier: ' + error.message) }
}

function targetFeatures({target, supported}) {
  if (target === undefined && supported === undefined) return 0
  const versions = new Map()
  for (const value of target === undefined ? [] : Array.isArray(target) ? target : [target]) {
    if (typeof value !== 'string') throw new TypeError('Expected target to be a string or array of strings')
    if (/^es(next|5|6|201[5-9]|202[0-5])$/i.test(value)) {
      versions.set(0,[/^esnext$/i.test(value) ? Infinity : /^es6$/i.test(value) ? 2015 : Number(value.slice(2)),0])
      continue
    }
    const match = /^([a-z]+)(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(value)
    const engine = match && engines.indexOf(match[1])
    if (!match || engine <= 0 || match.slice(2).some(n => n && !Number.isSafeInteger(+n))) throw new Error('Invalid target ' + value)
    versions.set(engine,[Number(match[2]),Number(match[3] || 0)])
  }
  if (supported !== undefined) {
    if (!supported || typeof supported !== 'object' || Array.isArray(supported)) throw new TypeError('Expected supported to be an object')
    for (const [name,value] of Object.entries(supported)) {
      if (!featureTargets.some(row => row[0] === name)) throw new Error('Unknown supported feature ' + name)
      if (typeof value !== 'boolean') throw new TypeError('Expected boolean for supported feature ' + name)
    }
  }
  let mask = 0
  for (const [engine,[major,minor]] of versions) {
    if (major < baseTarget[engine]) throw new Error('Unsupported target ' + engines[engine] + major + ' requires ES5 lowering')
    if (major === Infinity) continue
    for (const row of featureTargets) {
      if (row[0] && supported && Object.hasOwn(supported,row[0])) continue
      const [first,second=0] = String(row[engine + 2]).split('.').map(Number)
      if (major < first || major === first && minor < second) mask |= row[1]
    }
  }
  for (const [name,bit] of featureTargets) {
    if (name && supported && Object.hasOwn(supported,name) && !supported[name]) mask |= bit
  }
  return mask
}

function snapshotOptions(options) {
  const copy = {...options}
  if (copy.logOverride && typeof copy.logOverride === 'object' && !Array.isArray(copy.logOverride)) copy.logOverride = {...copy.logOverride}
  if (copy.tsconfigRaw && typeof copy.tsconfigRaw === 'object' && !Array.isArray(copy.tsconfigRaw)) {
    const {compilerOptions} = {...copy.tsconfigRaw}
    copy.tsconfigRaw = {compilerOptions: compilerOptions && typeof compilerOptions === 'object' && !Array.isArray(compilerOptions)
      ? {...compilerOptions} : compilerOptions}
  }
  if (Array.isArray(copy.target)) copy.target = [...copy.target]
  if (copy.supported && typeof copy.supported === 'object' && !Array.isArray(copy.supported)) copy.supported = {...copy.supported}
  return copy
}

// Quote raw values using the same string printer used for CSS declarations.
export async function quoteCSSString(value) {
  const input = inputFor(value, 'css', false, false)
  input[0] = 56
  return run(await compile(),input)
}

// Stop after the first lexical token, without running the statement parser.
export async function scanFirst(source) {
  const input = inputFor(source,'js',false,false)
  input[0] = 58
  const warnings = []
  const [kind,value] = run(await compile(),input,warnings,'<stdin>').split('\n')
  return {kind,value:kind === 'number' ? Number(value) : kind === 'string' ? JSON.parse(value) : value,warnings}
}

// Internal parser tests use a normal printer even when parsing with MinifySyntax.
export async function printParsed(source, options = {}) {
  const copy = snapshotOptions(options)
  return transformWith(await compile(), source, copy, true)
}

function transformWith(module, source, options, parserOnly = false, scope = 'Transform') {
  const policy = logPolicy(options,scope)
  const {compact,syntax} = minification(options)
  const config = rawConfig(options.tsconfigRaw,'Transform')
  let features = compilerFeatures(options,'Transform',config)
  const {format,globalName} = options
  if (format !== undefined && !['cjs','esm','iife'].includes(format)) fail('Transform','Invalid format')
  const prefix = globalPrefix(module,globalName,format,features,compact,options.charset)
  if (format === 'cjs') features |= 1048576
  if (format === 'iife') features |= 2097152
  const { loader = 'js', treeShaking = format === 'iife', preserveFormatting = false,
    sourcemap = false, sourcefile = '<stdin>', sourcesContent = true, sourceRoot } = options
  if (source instanceof Uint8Array) source = new TextDecoder('utf-8', {fatal:true}).decode(source)
  if (typeof source !== 'string') fail('Transform','The input to "transform" must be a string or a Uint8Array')
  for (const name of Object.keys(options)) {
    if (options[name] === undefined) continue
    if (![...jsxKeys,'tsconfigRaw','logOverride','loader','charset','target','supported','keepNames','format','globalName','minify','minifyWhitespace','minifySyntax','treeShaking','sourcemap','sourcefile','sourcesContent','sourceRoot','preserveFormatting'].includes(name)) {
      throw new TypeError('Unknown option ' + name)
    }
  }
  if (sourcemap === 'linked') fail('Transform','Cannot transform with linked source maps')
  if (![true,false,'external','inline','both'].includes(sourcemap)) throw new TypeError('Invalid sourcemap option')
  if (sourcemap && !['js','ts'].includes(loader)) throw new Error('This loader has no source map support')
  if (typeof sourcefile !== 'string' || typeof sourcesContent !== 'boolean' || typeof preserveFormatting !== 'boolean' ||
      (sourceRoot !== undefined && typeof sourceRoot !== 'string')) throw new TypeError('Invalid transform options')
  const ascii = options.charset === 'ascii' && (loader === 'js' || loader === 'ts')
  const input = inputFor(source, loader, compact, false, treeShaking, '', jsxHeader(jsxConfig(options,config),'Transform'), sourcefile, syntax, parserOnly, ascii, features)
  if (!ascii && options.charset !== undefined && options.charset !== 'utf8') {
    if (options.charset === 'ascii' && loader === 'css') input[input.flagIndex] |= 1
    else if (!(options.charset === 'ascii' && options.jsx === 'preserve' && (loader === 'jsx' || loader === 'tsx'))) throw new TypeError('Unsupported charset for ' + loader)
  }
  if (sourcemap) input[input.flagIndex] |= 64
  if (preserveFormatting) input[input.flagIndex] |= 128
  const warnings = []
  let result = run(module, input, warnings, sourcefile, policy)
  if (prefix && loader !== 'css') {
    const offset = result.startsWith('#!') ? result.indexOf('\n') + 1 : 0
    result = result.slice(0,offset) + prefix + result.slice(offset)
  }
  if (!sourcemap) return {code:result, warnings}
  const boundary = result.indexOf('\n')
  if (boundary < 0) throw new Error('Missing source map')
  let code = result.slice(boundary + 1)
  const fields = {
    version:3, sourceRoot, sources:[sourcefile], sourcesContent:sourcesContent ? [source] : undefined,
    mappings:result.slice(0,boundary), names:[],
  }
  const map = '{\n' + Object.entries(fields).filter(([,v]) => v !== undefined)
    .map(([k,v]) => '  "' + k + '": ' + JSON.stringify(v)).join(',\n') + '\n}\n'
  if (sourcemap === 'inline' || sourcemap === 'both') {
    if (!code.endsWith('\n')) code += '\n'
    code += '//# sourceMappingURL=data:application/json;base64,' + inlineBase64(map) + '\n'
  }
  return {code, map:sourcemap === 'inline' ? '' : map, warnings}
}

function snapshot(input) {
  return input instanceof Uint8Array ? new Uint8Array(input) : input
}

export async function transform(source, options = {}) {
  const bytes = snapshot(source)
  const copy = snapshotOptions(options)
  return transformWith(await compile(), bytes, copy)
}

export function transformSync(source, options = {}) {
  return transformWith(compileSync(), source, options)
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

const extensions = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.mts', '.json', '.txt', '.css']

function resolve(files, path) {
  if (files.has(path)) return path
  for (const stem of [path, path + '/index']) {
    for (const ext of extensions) if (files.has(stem + ext)) return stem + ext
  }
  throw new Error('Missing module ' + path)
}

function requireExport(dep, key) {
  if (dep.css) throw new Error('CSS supports side-effect imports only')
  if (key === '*') return
  if (!dep.exports.has(key)) throw new Error('Missing export ' + key + ' in ' + dep.path)
  if (dep.exports.get(key) === null) throw new Error('Ambiguous export ' + key + ' in ' + dep.path)
}

function reference({dep, key}) {
  return key === '*' ? dep.id : dep.id + '.' + key
}

function retain({dep, key}) {
  if (key === '*') {
    for (const [name, binding] of dep.exports) if (binding) dep.needed.add(name)
  } else dep.needed.add(key)
}

function origin(binding) {
  while (binding?.dep && binding.key !== '*') binding = binding.dep.exports.get(binding.key)
  return binding
}

// The Rattle parser emits import and export records separately from the code.
// Link the acyclic graph in dependency order and resolve stars after explicit
// exports so an explicit alias always wins, independent of source order.
function link(module, sources, entry, minify, treeShaking, format, globalName, warnings, jsx, syntax, features, policy) {
  const done = new Map()
  const visiting = new Set()
  const styles = new Map()
  function visit(path) {
    if (done.has(path)) return done.get(path)
    if (visiting.has(path)) throw new Error('Circular import at ' + path)
    if (visiting.size >= 64) throw new Error('Module depth limit exceeded')
    const ext = path.slice(path.lastIndexOf('.'))
    if (!extensions.includes(ext)) throw new Error('Unknown loader for ' + path)
    const loader = ext === '.txt' ? 'text' : ext.replace(/^\.m?/, '')
    const source = sources.get(path)
    if (loader === 'css') {
      if (!styles.has(path)) styles.set(path, run(module, inputFor(source, loader, minify, false, false, '', '', path, syntax),warnings,path,policy))
      return {css:true}
    }
    const result = run(module, inputFor(source, loader, minify, true, false, '', jsx, path, syntax, false, false, features),warnings,path,policy)
    const boundary = result.indexOf('\n\n')
    if (boundary < 0) throw new Error('Missing module header')
    visiting.add(path)
    const exports = new Map()
    const imports = new Map()
    const locals = new Map()
    const stars = []
    let dep
    for (const line of result.slice(0, boundary).split('\n')) {
      if (!line) continue
      const [kind, key, alias] = line.split(' ')
      if (kind === 'I') {
        if (!key.startsWith('./') && !key.startsWith('../')) throw new Error('Expected relative import ' + key)
        dep = visit(resolve(sources, normalize(path.slice(0, path.lastIndexOf('/') + 1) + key)))
      } else if (kind === 'B') {
        requireExport(dep, key)
        if (imports.has(alias)) throw new Error('Duplicate binding ' + alias)
        imports.set(alias, {dep, key})
      } else if (kind === 'A') {
        requireExport(dep, '*')
        stars.push(dep)
      } else if (kind === 'E' || kind === 'X') {
        if (exports.has(alias)) throw new Error('Duplicate export ' + alias)
        if (kind === 'X') {
          requireExport(dep, key)
          exports.set(alias, {dep, key})
        } else {
          if (!locals.has(key)) locals.set(key, {local:key})
          exports.set(alias, locals.get(key))
        }
      } else throw new Error('Invalid module record')
    }
    // A local export may refer to an import declared later. Link its
    // origin directly so namespace getters keep observing later writes.
    for (const [name,binding] of exports) {
      if (imports.has(binding.local)) exports.set(name,imports.get(binding.local))
    }
    const explicit = new Set(exports.keys())
    for (const dep of stars) {
      for (const [key, binding] of dep.exports) {
        if (key === 'default' || explicit.has(key)) continue
        if (!binding || (exports.has(key) && origin(exports.get(key)) !== origin(binding))) {
          exports.set(key, null)
        } else exports.set(key, {dep, key})
      }
    }
    visiting.delete(path)
    const node = { path, source, loader, exports, imports, esm: boundary > 0,
      needed: new Set(), code: result.slice(boundary + 2) }
    done.set(path, node)
    return node
  }

  const root = visit(resolve(sources, entry))
  const css = styles.size ? [...styles.values()].join(minify ? '' : '\n') : undefined
  if (root.css) return {css}
  const graph = [...done.values()]
  const taken = new Set()
  for (const {source} of graph) {
    for (const m of source.matchAll(/__rb[0-9]+_/g)) taken.add(m[0])
  }
  let serial = 0
  while (taken.has('__rb' + serial + '_')) serial++
  const prefix = '__rb' + serial + '_'
  graph.forEach((node,i) => { node.id = prefix + i })
  // Walk backwards so shared modules see the union of all their users.
  for (let i = graph.length - 1; i >= 0; i--) {
    const node = graph[i]
    if (node === root || !treeShaking) retain({dep:node, key:'*'})
    const keep = new Set()
    for (const name of node.needed) {
      const binding = node.exports.get(name)
      if (binding.dep) retain(binding)
      else keep.add(binding.local)
    }
    if (treeShaking && !dataLoaders.includes(node.loader)) {
      const roots = [...keep].join(' ') + '\n' + [...node.imports.keys()].join(' ') + '\n'
      const result = run(module, inputFor(node.source, node.loader, minify, true, true, roots, jsx, node.path, syntax, false, false, features))
      const boundary = result.indexOf('\n\n')
      if (boundary < 0) throw new Error('Missing module header')
      const used = new Set()
      for (const line of result.slice(0, boundary).split('\n')) {
        if (line.startsWith('U ')) used.add(line.slice(2))
      }
      for (const local of node.imports.keys()) if (!used.has(local)) node.imports.delete(local)
      node.code = result.slice(boundary + 2)
    }
    for (const binding of node.imports.values()) retain(binding)
  }

  const nl = minify ? '' : '\n'
  const chunks = []
  for (const node of graph) {
    const args = [...node.imports.keys()].join(',')
    const values = [...node.imports.values()].map(reference).join(',')
    const props = [...node.needed].sort().map(key => {
      const binding = node.exports.get(key)
      return 'get [' + JSON.stringify(key) + '](){return ' + (binding.local ?? reference(binding)) + '}'
    })
    // Invoke a strict function for ESM so the host's receiver never
    // becomes top-level this. The module may shadow Object locally.
    const head = node.esm ? 'function(' + args + '){"use strict";' : '(' + args + ')=>{'
    chunks.push('const ' + node.id + '=Object.freeze((' + head + nl + node.code +
      nl + ';return {__proto__:null' + (props.length ? ',' + props.join(',') : '') + '}})(' + values + '));')
  }
  if (format === 'esm') {
    const exports = [...root.needed].map((name, i) => {
      const local = prefix + 'e' + i
      chunks.push('const ' + local + '=' + root.id + '.' + name + ';')
      return local + ' as ' + name
    })
    chunks.push('export{' + exports.join(',') + '};')
  } else if (format === 'cjs') {
    chunks.unshift('"use strict";')
    chunks.push('module.exports=' + root.id + ';')
  } else {
    chunks.unshift(globalName + '(()=>{"use strict";')
    chunks.push('return ' + root.id + ';})();')
  }
  return {js:chunks.join(nl), css}
}

function buildWith(module, options) {
  const policy = logPolicy(options,'Build')
  const config = rawConfig(options.tsconfigRaw,'Build')
  const features = compilerFeatures(options,'Build',config)
  if (options.stdin !== undefined) {
    const {stdin, write = false, bundle = false, outfile, ...rest} = options
    if (write !== false) throw new Error('Expected write: false')
    if (!stdin || typeof stdin !== 'object') fail('Build','"stdin" must be an object')
    const {contents, loader = 'js', sourcefile = '<stdin>'} = stdin
    if (bundle) {
      const name = 'stdin.' + (loader === 'text' ? 'txt' : loader)
      if (Object.hasOwn(rest.files ?? {},name)) throw new Error('Duplicate stdin module')
      return buildWith(module,{format:'iife',...rest,files:{...rest.files,[name]:contents},entryPoints:[name],outfile,bundle:true})
    }
    const {code,map,warnings} = transformWith(module,contents,{...rest,loader,sourcefile},false,'Build')
    const path = outfile === undefined ? '<stdout>' : normalize(outfile)
    const outputFiles = [{path,text:code,contents:encoder.encode(code)}]
    if (map) outputFiles.unshift({path:path + '.map',text:map,contents:encoder.encode(map)})
    return {outputFiles,warnings,errors:[]}
  }
  if (typeof options.entryPoints === 'string') fail('Build','"entryPoints" must be an array or an object')
  const {compact,syntax} = minification(options)
  const { files, entryPoints, write = false, bundle = true,
    treeShaking = true, format = 'esm', globalName, outfile, outdir } = options
  for (const key of Object.keys(options)) {
    if (![...jsxKeys, 'tsconfigRaw', 'logOverride', 'files', 'readFile', 'entryPoints', 'target', 'supported', 'keepNames', 'minify', 'minifyWhitespace', 'minifySyntax', 'write', 'bundle', 'treeShaking', 'format', 'globalName', 'outfile', 'outdir'].includes(key)) {
      throw new TypeError('Unknown option ' + key)
    }
  }
  if (write !== false || bundle !== true) throw new Error('Expected write: false and bundle: true')
  if (!Array.isArray(entryPoints) || !entryPoints.length || entryPoints.some(x => typeof x !== 'string')) {
    throw new TypeError('Expected at least one virtual entry point')
  }
  if (typeof treeShaking !== 'boolean') throw new TypeError('Expected boolean treeShaking')
  if (!['esm','cjs','iife'].includes(format)) throw new Error('Unsupported format')
  const prefix = globalPrefix(module,globalName,format,features,compact,options.charset)
  if (outfile !== undefined && (entryPoints.length !== 1 || outdir !== undefined)) throw new Error('Expected one outfile or an outdir')
  if (!files || typeof files !== 'object') throw new TypeError('Expected a virtual file map')
  const cache = new Map()
  for (const [path, source] of Object.entries(files)) {
    const key = normalize(path)
    if (cache.has(key)) throw new Error('Duplicate module ' + key)
    if (typeof source !== 'string') throw new TypeError('Expected text for ' + key)
    cache.set(key, source)
  }
  const sources = {
    get: path => cache.get(path),
    has(path) {
      if (cache.has(path)) return true
      if (options.readFile === undefined) return false
      const value = options.readFile(path)
      if (value === undefined) return false
      if (typeof value !== 'string') throw new TypeError('readFile must return text or undefined')
      cache.set(path,value)
      return true
    },
  }
  const paths = new Set()
  const entries = entryPoints.map(name => {
    const entry = normalize(name)
    const path = normalize(outfile ?? (outdir === undefined && entryPoints.length === 1
      ? 'bundle.js' : (outdir ?? '') + '/' + entry.split('/').pop().replace(/\.[^.]+$/, '') + '.js'))
    if (!path || paths.has(path)) throw new Error('Invalid or duplicate output path ' + path)
    paths.add(path)
    return {entry, path}
  })
  const outputFiles = []
  const warnings = []
  const emitted = new Set()
  function emit(path, text) {
    if (emitted.has(path)) throw new Error('Duplicate output path ' + path)
    emitted.add(path)
    outputFiles.push({path, text, contents:encoder.encode(text)})
  }
  const jsx = jsxHeader(jsxConfig(options,config),'Build')
  for (const {entry, path} of entries) {
    const {js, css} = link(module, sources, entry, compact, treeShaking, format, prefix, warnings, jsx, syntax, features, policy)
    if (js !== undefined) emit(path, js)
    if (css !== undefined) {
      const stylePath = js === undefined && outfile !== undefined ? path
        : path.replace(/(\.[^./]*)?$/, '.css')
      emit(stylePath, css)
    }
  }
  return { outputFiles, warnings }
}

export async function build(options = {}) {
  const copy = snapshotOptions(options)
  if (options.files) copy.files = {...options.files}
  if (Array.isArray(options.entryPoints)) copy.entryPoints = [...options.entryPoints]
  if (options.stdin) copy.stdin = {...options.stdin,contents:snapshot(options.stdin.contents)}
  return buildWith(await compile(), copy)
}

export function buildSync(options = {}) {
  return buildWith(compileSync(),options)
}
