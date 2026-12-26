const version = '0.28.2'
const rattlebuildVersion = '0.3.0-dev.84'
const encoder = new TextEncoder()
const maxInput = 256 * 1024
// Each compiler owns its pending request and compiled module. Instances
// and their linear memories remain isolated per call.
function compilerFor(moduleURL) {
  let pending, cached, initializing

  async function load(url) {
    if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
      const { readFile } = await import('node:fs/promises')
      return WebAssembly.compile(await readFile(url))
    }
    const response = await fetch(url)
    if (!response.ok) throw new Error('Could not load ' + url.pathname.split('/').pop() + ' (' + response.status + ')')
    return WebAssembly.compile(await response.arrayBuffer())
  }

  function compile(url, module) {
    if (cached) return cached
    if (!pending) {
      const task = (module ? Promise.resolve(module) : load(url ?? moduleURL())).then(module => {
        if (pending === task) cached = module
        return module
      }).finally(() => { if (pending === task) pending = undefined })
      pending = task
    }
    return pending
  }

  function compileSync() {
    if (cached) return cached
    const url = moduleURL()
    const fs = url.protocol === 'file:' && typeof process !== 'undefined' && process.getBuiltinModule?.('fs')
    if (!fs) throw new Error('Initialize with an async call before using the synchronous API')
    return cached = new WebAssembly.Module(fs.readFileSync(url))
  }

  // Node always uses the bundled compiler. In a browser a caller may
  // instead preload a trusted module or host the Wasm at another URL.
  function initialize(options) {
    const {wasmURL,wasmModule,worker}=options || {}
    if (wasmURL!==undefined && typeof wasmURL!=='string' && !(wasmURL instanceof URL))
      throw new Error('"wasmURL" must be a string or a URL')
    if (wasmModule!==undefined && !(wasmModule instanceof WebAssembly.Module))
      throw new Error('"wasmModule" must be a WebAssembly.Module')
    if (worker!==undefined && typeof worker!=='boolean') throw new Error('"worker" must be a boolean')
    for (const name in options) if (!['wasmURL','wasmModule','worker'].includes(name))
      throw new Error('Invalid option in initialize() call: '+JSON.stringify(name))
    const node=typeof process!=='undefined' && process.versions?.node
    if (node) {
      const key=wasmURL?'wasmURL':wasmModule?'wasmModule':worker?'worker':null
      if (key) throw new Error('The "'+key+'" option only works in the browser')
    } else {
      if (!wasmURL && !wasmModule) throw new Error('Must provide either the "wasmURL" option or the "wasmModule" option')
      if (worker) throw new Error('Rattlebuild currently requires worker: false')
    }
    if (initializing) throw new Error('Cannot call "initialize" more than once')
    const url=!node && !wasmModule ? new URL(wasmURL,globalThis.location?.href ?? import.meta.url) : undefined
    // Detach any automatic load before selecting an explicit browser module.
    // An older load cannot populate a new session, even after stop().
    if (!node) pending=cached=undefined
    const task=compile(url,wasmModule).then(()=>{}, error=>{
      if (initializing===task) initializing=undefined
      throw error
    })
    return initializing=task
  }

  function stop() {
    if(cached) passCaches.delete(cached)
    initializing = pending = cached = undefined
    return Promise.resolve()
  }

  return {compile,compileSync,initialize,stop}
}

const {compile,compileSync,initialize,stop} = /* @__PURE__ */ compilerFor(() => new URL('./dist/rattlebuild.wasm', import.meta.url))

const logKeys=['logLevel','color','logLimit','logStyle','logOverride']
const logLevels=['silent','error','warning','info','debug','verbose']

function logPolicy(options, scope, frame) {
  const {logLevel,color,logLimit,logStyle}=options
  if(logLevel!==undefined && !logLevels.includes(logLevel)) fail(scope,'Invalid logLevel')
  if(color!==undefined && typeof color!=='boolean') fail(scope,'Invalid color')
  if(logStyle!==undefined && !['default','visualstudio'].includes(logStyle)) fail(scope,'Invalid logStyle')
  if(logLimit!==undefined && (!Number.isInteger(logLimit) || logLimit<0 || logLimit>2147483647)) fail(scope,'Invalid logLimit')
  const {logOverride:levels} = options
  if (levels === undefined) return options.target === undefined ? undefined : {scope,frame,overrides:new Map()}
  if (!levels || typeof levels !== 'object' || Array.isArray(levels)) fail(scope,'Invalid logOverride')
  const overrides = new Map(Object.entries(levels))
  for (const [id,value] of overrides) {
    const validLevel=logLevels.includes(value)
    if ((id==='commonjs-variable-in-esm' || id==='assign-to-import' || id==='call-import-namespace') && validLevel) continue
    if (!['unsupported-jsx-comment','indirect-require','this-is-undefined-in-esm','ambiguous-reexport','assert-to-with','assert-type-json','assign-to-constant','assign-to-define','different-path-case','empty-glob','empty-import-meta','ignored-bare-import','require-resolve-not-external','html-comment-in-js','import-is-undefined','bigint','class-name-will-throw','confusing-typescript-cast','delete-super-property','direct-eval','duplicate-case','duplicate-class-member','duplicate-object-key','equals-nan','equals-negative-zero','equals-new-object','impossible-typeof','private-name-will-throw','semicolon-after-return','unsupported-require-call','suspicious-boolean-not','suspicious-define','suspicious-logical-operator','suspicious-nullish-coalescing','css-syntax-error','undefined-composes-from','unsupported-css-nesting','unsupported-css-property','invalid-@layer','unsupported-@namespace','package.json','tsconfig.json','missing-source-map','invalid-source-mappings'].includes(id) ||
        !validLevel) fail(scope,'Invalid logOverride for ' + id)
  }
  return {scope,overrides,frame}
}

function sourceLocations(bytes,file,css=false) {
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
  return function location(offset, length, suggestion = '', namespace = 'file') {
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
    return {file, namespace, line:lo+1, column:offset-starts[lo], length,
      lineText:lines.get(lo), suggestion}
  }
}

// Package metadata is resolved once per input. The native parser knows
// whether a syntax marker takes precedence over this file-level reason.
function moduleDiagnostics(policy,file,loader,packagePoint,buildAPI,strictNote) {
  if(strictNote || buildAPI) policy={overrides:new Map(),...policy,buildAPI,strictNote}
  const extension=/\.m[jt]s$/.exec(file)?.[0]
  if(!extension && !packagePoint && !projectDependency(file)) return policy
  return {overrides:new Map(),...policy,dependency:projectDependency(file),moduleNotes:common=>{
    const reason='This file is considered to be an ECMAScript module because '
    if(extension) return [{location:null,text:reason+'the file name ends in "'+extension+'".'}]
    if(!packagePoint) return []
    const notes=[{location:packagePoint(),text:reason+'the enclosing "package.json" file sets the type of this file to "module":'}]
    if(common) {
      let text='Node\'s package format requires that CommonJS files in a "type": "module" package use the ".cjs" file extension.'
      if(loader==='ts'||loader==='tsx') text+=' If you are using TypeScript, you can use the ".cts" file extension with esbuild instead.'
      notes.push({location:null,text})
    }
    return notes
  }}
}

const dependencyDebug=new Set(['commonjs-variable-in-esm','assign-to-import','assign-to-define',
  'delete-super-property','duplicate-case','equals-nan','equals-negative-zero','equals-new-object',
  'impossible-typeof','private-name-will-throw','suspicious-boolean-not','suspicious-logical-operator',
  'suspicious-nullish-coalescing'])
const linkDiagnostics=new WeakSet()
const injectionDiagnostics=new WeakMap()
function readDiagnostics(text, input, file, warnings, partialCode, policy) {
  const bytes = input.subarray(input.sourceOffset)
  const errors = [], diagnostics = []
  const flag = input[input.flagIndex]
  const css = (flag & 56) === 48 || (flag>=122 && flag<=125)
  const location=sourceLocations(bytes,file,css)
  for (const record of text.split('\n')) {
    if (!record) continue
    const [offset,length,message,prev,size,note,suggestion,level = 'warning',code,namespace,extraNotes,noteSuggestion] = JSON.parse(record)
    const id = code ?? (level === 'error' ? '' : suggestion ? 'unsupported-css-property' : 'css-syntax-error')
    // The JS and JSON parsers omit duplicate-name and return ASI warnings inside
    // node_modules before applying overrides. Syntax errors still apply.
    if(level!=='error' && policy?.dependency && (id==='duplicate-object-key' || id==='duplicate-class-member' || id==='semicolon-after-return')) continue
    const common=id==='commonjs-variable-in-esm'
    const severity = level === 'error' ? level : policy?.overrides.get(id) ?? (policy?.dependency && dependencyDebug.has(id)?'debug':level)
    if (severity !== 'warning' && severity !== 'error' && !(severity==='debug' && policy?.debugMessages)) continue
    const item = {id,pluginName:'',text:message,location:location(offset,length,suggestion,namespace),
      notes:note ? [{text:note,location:location(prev,size,noteSuggestion)}] : [],detail:undefined}
    if(css && id==='unsupported-css-nesting' && policy?.originalTargetEnv) item.text+=' ('+policy.originalTargetEnv+')'
    if (!note && policy?.moduleNotes && (common || id==='this-is-undefined-in-esm' || message==='Top-level return cannot be used inside an ECMAScript module')) {
      item.notes=policy.moduleNotes(common)
    }
    if(!css && code==='@inject') {
      injectionDiagnostics.set(item,note)
      item.id=''
      item.notes=[]
    }
    if(!css && code==='@jsx-loader') {
      item.id=''
      if(policy?.buildAPI) {
        const option=policy.buildAPI==='go'?"'Loader: map[string]api.Loader{\".js\": api.LoaderJSX}'":"\"loader: { '.js': 'jsx' }\""
        item.notes[0].text='The esbuild loader for this file is currently set to "js" but it must be set to "jsx" to be able to parse JSX syntax. You can use '+option+' to do that.'
      }
    }
    if(!css && code==='@strict') {
      item.id=''
      if(policy?.strictNote) item.notes.push(policy.strictNote)
    }
    if(!css && code==='@link') {
      item.id=''
      if(policy?.frame?.environment) item.text+=' ('+policy.frame.environment+')'
      linkDiagnostics.add(item)
    }
    if (!css && policy?.frame?.environment && message.startsWith('Transforming ')) {
      item.text=message.replace('target environment is not supported yet','target environment ('+policy.frame.environment+') is not supported yet')
    }
    if(!css && (id==='empty-import-meta' || id==='bigint') && policy?.buildAPI!=='go') {
      const target=policy?.frame?.environment??policy?.frame?.singleTarget
      if(target) item.text=message.replace('target environment and','target environment ('+target+') and')
    }
    if(extraNotes) for(const [start,len,text,fix] of extraNotes) item.notes.push({text,location:location(start,len,fix)})
    if (severity==='debug') { policy.debugMessages.push(item); continue }
    diagnostics.push(item)
    if (severity === 'error') errors.push(item)
    else warnings.push(item)
  }
  if (errors.length) {
    let message = errors[0].text
    // A missing token at EOF has no excerpt of its own. Keep its
    // insertion point in the summary, including on a final empty line.
    const atEnd=!css && errors.some(e=>e.location?.length===0 && e.location.line===location(bytes.length,0).line &&
      e.location.column===location(bytes.length,0).column)
    if (atEnd || policy && errors.some(e=>e.id && policy.overrides.get(e.id) === 'error')) {
      message = (policy?.scope??'Transform') + ' failed with ' + errors.length + (errors.length === 1 ? ' error:' : ' errors:')
      for (const {location:at,text} of errors) {
        message += '\n' + (at ? at.file + ':' + at.line + ':' + at.column + ': ' : '') + 'ERROR: ' + text
      }
    }
    const error = new SyntaxError(message)
    Object.assign(error,{errors,warnings,diagnostics,partialCode})
    throw error
  }
}

// Keep pure parser and scope responses with the compiled engine. The
// entire binary request contains the source, loader, flags, definitions,
// live roots and aliases. The hash only selects a candidate. Compare
// every byte before using it, including any non-UTF-8 header bytes.
const passCaches=new WeakMap()
class PassCache {
  entries=new Map()
  bytes=0

  key(input) {
    let hash=0
    for(let i=0;i<input.length;i++) hash=(Math.imul(hash,31)+input[i])|0
    return hash
  }

  get(key,input) {
    const hit=this.entries.get(key)
    if(!hit || hit.input.length!==input.length) return
    for(let i=0;i<input.length;i++) if(hit.input[i]!==input[i]) return
    this.entries.delete(key)
    this.entries.set(key,hit)
    return hit.text
  }

  add(key,input,text) {
    const size=input.length+2*text.length
    if(size>maxInput) return
    // Bound both retained data and the number of small entries.
    if(this.entries.has(key)) this.drop(key)
    while(this.entries.size>=1024 || this.bytes+size>4*1024*1024)
      this.drop(this.entries.keys().next().value)
    this.entries.set(key,{input:new Uint8Array(input),text,size})
    this.bytes+=size
  }

  drop(key) {
    this.bytes-=this.entries.get(key).size
    this.entries.delete(key)
  }
}

// Each build or rebuild owns one private instance. Only successful,
// diagnostic-free native passes can be shared. The resolver, plugin
// hooks, file reads and output assembly run on every build.
class BuildCompiler {
  constructor(module) {
    this.module=module
    this.cache=passCaches.get(module)
    if(!this.cache) {
      this.cache=new PassCache()
      passCaches.set(module,this.cache)
    }
  }
}

function instantiate(module) {
  let input,cursor,stdout,stderr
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
  function execute(source,out,err) {
    input=source
    cursor=0
    stdout=out
    stderr=err
    try {return instance.exports._start()}
    finally {
      input=stdout=stderr=undefined
    }
  }
  execute.memory=instance.exports.memory
  return execute
}

function runPass(module,input,warnings,sourcefile,policy) {
  const cache=module instanceof BuildCompiler?module.cache:undefined
  const key=cache?.key(input)
  const hit=cache?.get(key,input)
  return hit??run(module,input,warnings,sourcefile,policy,cache,key)
}

function run(module, input, warnings, sourcefile, policy, cache, key) {
  const job=module instanceof BuildCompiler?module:undefined
  const stdout=[],stderr=[]
  const execute=job?.execute??instantiate(job?job.module:module)
  // Never reuse a trapped instance or retain a large high-water mark.
  if(job) job.execute=undefined
  const status=execute(input,stdout,stderr)
  if(job && !status && execute.memory.buffer.byteLength<=32*1024*1024) job.execute=execute
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const text = (status ? stderr : stdout)
    .map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
  if (status && text.startsWith('[')) readDiagnostics(text,input,sourcefile,warnings ?? [],'',policy)
  if (status && text==='CSS nesting is causing too much expansion') fail(policy?.scope??'Transform',text)
  if (status) throw new SyntaxError(text || 'Invalid source')
  if (warnings && stderr.length) {
    const log = stderr.map(chunk => decoder.decode(chunk,{stream:true})).join('') + decoder.decode()
    readDiagnostics(log,input,sourcefile,warnings,text,policy)
  }
  if(cache && !stderr.length) cache.add(key,input,text)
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
    if(key==='jsxFragment' && value.length<=256 && !/[\r\n\0]/.test(value) &&
        /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(value)) continue
    if (value.length > 256 || !/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(value)) {
      fail(scope,'Invalid "' + key + '" member expression')
    }
  }
  const settings = Number(jsx === 'preserve') + 2 * Number(jsxSideEffects) + 4 * Number(options.charset === 'ascii') +
    8 * Number(jsx === 'automatic') + 16 * Number(jsxDev) + 32 * Number(!jsxRuntimeImports)
  return (options.sourcemap?'!':'') + String.fromCharCode(48 + settings) + jsxFactory + '\n' + jsxFragment + '\n' + jsxImportSource + '\n'
}

const renameOptions=['minifyIdentifiers','mangleProps','mangleQuoted','reserveProps','mangleCache']

function renameSettings(options,scope) {
  for(const key of ['minifyIdentifiers','mangleQuoted']) {
    if(options[key]!==undefined && typeof options[key]!=='boolean') fail(scope,'Expected boolean '+key)
  }
  for(const key of ['mangleProps','reserveProps']) {
    if(options[key]!==undefined && !(options[key] instanceof RegExp)) fail(scope,'Expected RegExp '+key)
  }
  if(options.mangleCache!==undefined && !pluginObject(options.mangleCache)) fail(scope,'Invalid mangleCache')
  const cache=new Map(Object.entries(options.mangleCache??{}))
  for(const [key,value] of cache) {
    if(value!==false && (typeof value!=='string' || !/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(value) ||
        value==='__proto__')) fail(scope,'Invalid mangle cache value for '+JSON.stringify(key))
  }
  const compact=options.minifyWhitespace??options.minify
  return {cache,compact,quoted:options.mangleQuoted,preserveJSX:options.jsx==='preserve',syntax:options.minifySyntax??options.minify,
    filter:options.mangleProps && new RegExp(options.mangleProps),
    reserve:options.reserveProps && new RegExp(options.reserveProps),
    implicit:options.minifyIdentifiers===undefined,
    identifiers:(options.minifyIdentifiers??(options.minify && !options.sourcemap &&
      !options.preserveFormatting && options.jsx!=='preserve')) && !options.keepNames}
}

function renameRun(module,header,code) {
  const input=encoder.encode(' '+header+'\n'+code)
  input[0]=248
  return run(module,input)
}

function projectShortName(n,more='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$') {
  const first=more.replace(/[0-9]/g,'')
  let name=first[n%first.length]
  for(n=Math.floor(n/first.length);n>0;n=Math.floor(n/more.length)) name+=more[--n%more.length]
  return name
}

function enumProperties(module,source,loader) {
  if(loader!=='ts' && loader!=='tsx' || !source.includes('enum') || source.length>maxInput) return []
  try {return renameRun(module,loader==='ts'?'enum?':'enumx?',source).trimEnd().split('\n').filter(Boolean)}
  catch(error) {
    // The actual transform owns syntax diagnostics and source positions.
    if(error instanceof SyntaxError || error instanceof RangeError) return []
    throw error
  }
}

function mangleEnumHeader(module,source,loader,settings) {
  if(!settings?.filter) return ''
  const keys=new Set()
  for(const line of enumProperties(module,source,loader)) {
    if(line[0]==='E' || line[0]==='Q' && !settings.quoted) continue
    const name=line.slice(2)
    const {filter,reserve}=settings
    filter.lastIndex=0
    if(reserve) reserve.lastIndex=0
    if(filter.test(name) && !reserve?.test(name) && settings.cache.get(name)!==false &&
        !['__proto__','constructor','prototype'].includes(name)) keys.add(line[0]+name)
  }
  return keys.size?[...keys].join('\0')+'\0\0':''
}

// Property counts come from the emitted JS. Break ties using the JSX
// visitor's order: component, attributes, children, fragment, factory.
// Only the classic runtime introduces these implicit member reads.
function propertyInventory(module,settings,code,authored) {
  if(settings.preserveJSX)
    return renameRun(module,'x?',code).split('\n').filter(line=>line.length>1)
  const lines=renameRun(module,'?',code).split('\n')
  // Namespace enum exports are visited at declaration time, before
  // the namespace body is lowered to property assignments.
  if((authored?.loader==='ts' || authored?.loader==='tsx') && authored.source.includes('enum')) {
    const order=new Map()
    for(const line of enumProperties(module,authored.source,authored.loader))
      if(line.startsWith('E ') && !order.has(line)) order.set(line,order.size)
    const rank=line=>order.get('E '+line.slice(2))??order.size
    if(order.size) lines.sort((a,b)=>rank(a)-rank(b))
  }
  if(!authored || !['jsx','tsx'].includes(authored.loader) || !authored.source.includes('<')) return lines
  const {jsx,jsxFactory='React.createElement',jsxFragment='React.Fragment'}=authored.config
  if(jsx==='automatic') return lines
  const factory=jsxFactory.split('.').slice(1),fragment=jsxFragment.split('.').slice(1)
  const helper=new Set([...factory,...fragment])
  // A second parse is unnecessary if no generated member is a candidate.
  for(const key of helper) {
    settings.filter.lastIndex=0
    if(!settings.filter.test(key)) helper.delete(key)
  }
  if(!helper.size || !lines.some(line=>helper.has(line.slice(2)))) return lines
  let visits
  try {
    visits=renameRun(module,authored.loader==='tsx'?'t?':'x?',authored.source).split('\n')
  } catch(error) {
    // A type or pragma may only parse in the original transform context.
    // Ranking is optional. Never lose or invent a property in that case.
    if(error instanceof SyntaxError) return lines
    throw error
  }
  const order=new Map()
  const visit=key=>{if(!order.has(key)) order.set(key,order.size)}
  for(const line of visits) {
    if(line==='F') for(const key of fragment) visit(key)
    if(line==='C' || line==='F') {for(const key of factory) visit(key)}
    else if(line.startsWith('P ') || settings.quoted && line.startsWith('Q ')) visit(line.slice(2))
  }
  const rank=line=>order.get(line.slice(2))??order.size
  return lines.sort((a,b)=>rank(a)-rank(b))
}

// Allocate only after every input has contributed its reserved names.
// A rebuild owns its cache even if the previous result is still in use.
function renameProperties(module,settings,codes,authored=[]) {
  const {cache,filter,reserve,quoted}=settings
  const names=new Map(),taken=new Set(['__proto__','constructor','prototype'])
  for(const value of cache.values()) if(value!==false) taken.add(value)
  const matches=(re,key)=>{re.lastIndex=0;return re.test(key)}
  for(const [index,code] of codes.entries()) {
    for(const line of propertyInventory(module,settings,code,authored[index])) {
      if(!line) continue
      const key=line.slice(2)
      if(line[0]==='Q' && !quoted || !matches(filter,key) || reserve && matches(reserve,key) ||
          cache.get(key)===false || ['__proto__','constructor','prototype'].includes(key)) taken.add(key)
      else names.set(key,(names.get(key)??0)+1)
    }
  }
  // Before property allocation, let the native lexical resolver discount
  // both local references and the keys selected by the RegExp filters.
  const alphabet=settings.identifiers && !settings.implicit && codes.length===1 && names.size
    ?renameRun(module,(2049|(quoted?4:0))+' '+[...names.keys()].join(' '),codes[0]):undefined
  let serial=0
  const pairs=[]
  for(const [key] of [...names].sort((a,b)=>b[1]-a[1])) {
    let value=cache.get(key)
    if(value===undefined) {
      do {
        value=projectShortName(serial++,alphabet)
      }while(taken.has(value))
      cache.set(key,value)
      taken.add(value)
    }
    if(key!==value) pairs.push(key+'='+value)
  }
  settings.pairs=pairs.join(' ')
}

function renameJS(module,settings,code,locals,properties,closed=false,original=[],css=[],layout='') {
  const pairs=properties && settings.pairs || ''
  const ids=locals && settings.identifiers
  const stripKeys=properties && settings.filter && (settings.compact && code.includes('/* @__KEY__ */ ') ||
    code.includes('/* @__KEY__ __rb_'))
  const shorten=properties && settings.filter && settings.syntax
  if(!code || !pairs && !ids && !stripKeys && !shorten) return code
  const mask=(ids?1:0)|(settings.compact?2:0)|(settings.quoted?4:0)|(closed?8:0)|(settings.implicit?16:0)|(shorten?4096:0)
  // Length-frame each input separately. Original TS is used only for
  // the character histogram, never for binding resolution or edits.
  if(ids && original.length && original.every(s=>typeof s==='string')) {
    // Each CSS stub has the source bytes plus its emitted default and
    // named bindings. They affect ranking but are never parsed as JS.
    let size=0
    const chunks=[],sizes=[]
    for(const text of original) {
      const bytes=encoder.encode(text)
      size+=bytes.length
      if(size>maxInput) break
      chunks.push(bytes)
      sizes.push(bytes.length)
    }
    for(const {bytes,names} of css) {
      size+=bytes.length
      if(size>maxInput) break
      chunks.push(bytes)
      sizes.push(bytes.length+':'+names.join(':'))
    }
    if(size<=maxInput) {
      const prefix=encoder.encode((settings.preserveJSX?' x':' ')+(mask|64|(layout?512:0))+' '+sizes.join(',')+' '+(layout?layout+' ':'')+pairs+'\n')
      const body=encoder.encode(code)
      size+=prefix.length+body.length
      if(size<=maxInput) {
        const input=new Uint8Array(size)
        input.set(prefix)
        input[0]=248
        let at=prefix.length
        for(const chunk of chunks) {input.set(chunk,at);at+=chunk.length}
        input.set(body,at)
        return run(module,input)
      }
    }
  }
  if(layout) return
  return renameRun(module,(settings.preserveJSX?'x':'')+mask+' '+pairs,code)
}

function minification(options) {
  const {minify = false, minifyWhitespace = minify, minifySyntax = minify} = options
  for (const [name, value] of Object.entries({minify,minifyWhitespace,minifySyntax})) {
    if (typeof value !== 'boolean') throw new TypeError('Expected a boolean ' + name + ' option')
  }
  return {compact:minifyWhitespace, syntax:minifySyntax}
}

function defineHeader({define,drop,dropLabels},scope) {
  if (define!==undefined && !pluginObject(define)) fail(scope,'Invalid define option')
  if (drop!==undefined && (!Array.isArray(drop) || drop.some(x=>x!=='debugger' && x!=='console'))) fail(scope,'Invalid drop option')
  if(dropLabels!==undefined && !Array.isArray(dropLabels)) fail(scope,'"dropLabels" must be an array of strings')
  let text=''
  for(const label of dropLabels??[]) {
    if(typeof label!=='string' || label.includes(',') || label.includes('\0')) fail(scope,'Invalid drop label')
    if(label) text+=label+'\0'
    if(text.length>maxInput) fail(scope,'Too much drop label data')
  }
  // Flags 1/2 select drop modes and 4 is reserved for injected imports.
  // Flag 8 prefixes the define pairs with a terminated list of names.
  const labels=text?8:0
  if(labels) text+='\0'
  for (const [name,value] of Object.entries(define ?? {})) {
    if (!name || typeof value!=='string' || !value || name.includes('\0') || value.includes('\0')) fail(scope,'Invalid define entry')
    text+=name+'\0'+value+'\0'
    if (text.length>maxInput) fail(scope,'Too much define data')
  }
  if(!text && !drop?.length) return ''
  if (encoder.encode(text).length>maxInput) fail(scope,'Too much define data')
  return String.fromCharCode(48+labels+Number(!!drop?.includes('debugger'))+2*Number(!!drop?.includes('console')))+text+'\0'
}

function annotationHeader({pure,ignoreAnnotations},scope) {
  if(ignoreAnnotations!==undefined && typeof ignoreAnnotations!=='boolean') fail(scope,'"ignoreAnnotations" must be a boolean')
  if(pure!==undefined && !Array.isArray(pure)) fail(scope,'"pure" must be an array of strings')
  if(!pure?.length && !ignoreAnnotations) return ''
  let header=ignoreAnnotations?'1':'0'
  for(const path of pure??[]) {
    if(typeof path!=='string' || !path || path.includes('\0')) fail(scope,'Invalid pure path')
    header+=path+'\0'
    if(header.length>maxInput) fail(scope,'Too much pure data')
  }
  return header+'\0'
}

function inputFor(source, loader, minify, bundle, treeShaking = false, roots = '', header = '', file = '<stdin>', syntax = false, parserOnly = false, ascii = false, features = 0, definitions = '', extra = 0, annotations = '', compat = 0, enumKeys = '') {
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
  // JSON modules use the same flag for a sanitized default binding.
  // Include the header in sourceOffset so diagnostics point into the JSON.
  if(loader==='json' && !bundle && (features & 3145728)===3145728)
    header=sourceDefaultName(file)+'\n'
  const hasHeader=!!header
  if (definitions && data < 0) {
    header=definitions+header
    features|=1073741824
  }
  if (annotations && data<0) {
    extra|=1<<28
    header=annotations+header
  }
  // A standalone resource scope may need a file-derived binding for
  // an anonymous default export after moving it into a try statement.
  // A decorated anonymous default class also needs a name before
  // decorators can reference it and across independently linked files.
  if(data<0 && compat&omitLinkedHelpers && (!bundle && features&32768 && source.includes('using') ||
      bundle && loader.startsWith('ts') && source.includes('@') && source.includes('default'))) {
    compat|=1024
    header=sourceDefaultName(file)+'\0'+header
  }
  if(enumKeys && data<0) {
    compat|=512
    header=enumKeys+header
  }
  if ((extra || compat) && data<0) {
    // Extended JS options precede the define and JSX headers. Include
    // them in sourceOffset so diagnostics still index only the input.
    features|=65536
    // Legacy prefixes are one byte or '@' plus six digits. Use a
    // distinct tag for the wider bit set so the source cannot shift.
    extra >>>= 0
    const extended = extra > 0xffffff || compat
    // B carries one additional byte of printer and optimizer settings
    // before the standard 32-bit syntax feature word.
    const tag=compat>255?'C'+compat.toString(16).padStart(4,'0'):compat?'B'+compat.toString(16).padStart(2,'0'):extended?'A':'@'
    header=(!compat && extra<16 ? String.fromCharCode(48+extra) :
      tag+extra.toString(16).padStart(extended?8:6,'0'))+header
  }
  const flags = mode + 64 * Number(hasHeader) + 2 * Number(minify) + 4 * Number(bundle)
  if (source.length > maxInput) throw new RangeError('Input exceeds 256 KiB')
  // The optional prefix leaves all eight legacy JS flags available.
  const extended = (syntax || ascii) && data < 0
  const prefix = features && (data < 0 || data === 2 || (data < 2 && (features & 3145728))) ? 5 : 0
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
  return bytesBase64(encoder.encode(text))
}

function bytesBase64(bytes) {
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
const engines = ['es','chrome','edge','firefox','ios','node','safari','deno','opera','ie']
const featureTargets = [
  ['inline-script',0,0,0,0,0,0,0,0,0,0],
  // feature, mask, ES, Chrome, Edge, Firefox, iOS, Node, Safari, Deno, Opera
  // Browser support for the individual ES2015 productions differs.
  // These thresholds follow the pinned esbuild JS compatibility table.
  ['typeof-exotic-object-is-object',0,2020,0,0,0,0,0,0,0,0],
  ['function-or-class-property-access',0,0,0,0,0,0,0,16.3,0,0,0],
  ['export-star-as',0,2020,72,79,80,14.5,13.2,14.1,1,60],
  ['arrow',134217728,2015,49,13,45,10,6,10,1,36],
  ['class',0,2015,49,13,45,10,6,10,1,36],
  ['default-argument',0,2015,49,14,53,10,6,10,1,36],
  ['destructuring',0,2015,51,18,53,14.5,6.5,14.1,1,38],
  ['for-of',0,2015,51,15,53,10,6.5,10,1,38],
  ['rest-argument',0,2015,47,12,43,10,6,10,1,34],
  ['array-spread',0,2015,46,13,36,10,5,10,1,33],
  ['nested-rest-binding',0,2016,49,14,47,10.3,6,10.1,1,36],
  ['new-target',0,2015,46,14,41,10,5,10,1,33],
  ['object-extensions',0,2015,44,12,34,10,4,10,1,31],
  ['template-literal',0,2015,62,79,53,13,'8.10',13,1,49],
  ['unicode-escapes',0,2015,44,12,53,9,4,9,1,31],
  ['regexp-sticky-and-unicode-flags',0,2015,50,13,46,12,6,12,1,37],
  ['regexp-dot-all-flag',0,2018,62,79,78,11.3,'8.10',11.1,1,49],
  ['regexp-match-indices',0,2022,90,90,88,15,16,15,1.8,76],
  ['regexp-set-notation',0,2024],
  ['regexp-lookbehind-assertions',0,2018,62,79,78,16.4,'8.10',16.4,1,49],
  ['regexp-named-capture-groups',0,2018,64,79,78,11.3,10,11.1,1,51],
  ['regexp-unicode-property-escapes',0,2018,Infinity,Infinity,147],
  ['import-assertions',0,Infinity,91,91,Infinity,Infinity,16.14,Infinity,1.17,Infinity],
  ['dynamic-import',0,2015,63,79,67,11,'12.20',11.1,Infinity,50],
  ['node-colon-prefix-import',0],['node-colon-prefix-require',0],
  ['import-defer',0,Infinity],
  ['import-source',0,Infinity],
  ['import-attributes',0,Infinity,123,123,138,17.2,'18.20',17.2,1.37,109],
  ['generator',0,2015,50,13,53,10,6,10,1,37],
  ['const-and-let',0,2015,49,14,51,11,6,11,1,36],
  ['from-base64',0,Infinity,140,140,133,18.2,25,18.2,'2.5',124],
  ['function-name-configurable',0,2015,43,12,38,10,4,10,1,30],
  ['decorators',2147483648,Infinity,Infinity,Infinity,Infinity,Infinity,Infinity,Infinity,Infinity,Infinity],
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
  ['for-await',0,2018,63,79,57,12,10,12,1,50],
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

// CSS targets have independent browser thresholds. ECMAScript and
// server runtimes impose no constraints on the stylesheet grammar.
const cssTargets=[
  ['nesting',1,0,120,120,117,17.2,0,17.2,0,106],
  ['is-pseudo-class',2,0,88,88,78,14,0,14,0,75],
  ['hex-rgba',4,0,62,79,49,9.3,0,10,0,49],
  ['color-functions',8,0,111,111,113,15.4,0,15.4,0,97],
  ['gradient-double-position',16,0,72,79,83,12.2,0,12.1,0,60],
  ['gradient-interpolation',32,0,111,111,137,16.2,0,16.2,0,97],
  ['gradient-midpoints',64,0,40,79,36,7,0,7,0,27],
  ['hwb',128,0,101,101,96,15,0,15,0,87],
  ['inline-style',256,0,0,0,0,0,0,0,0,0,0],
  ['inset-property',512,0,87,87,66,14.5,0,14.1,0,73],
  ['media-range',1024,0,104,104,63,16.4,0,16.4,0,91],
  ['modern-rgb-hsl',2048,0,66,79,52,12.2,0,12.1,0,53],
  ['rebecca-purple',4096,0,38,12,33,8,0,9,0,25,11],
]

// Strip JSONC comments outside strings and retain space between tokens.
function jsonConfig(text, scope, spans) {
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
  const json=chars.join('')
  let value
  try { value=JSON.parse(json) }
  catch { fail(scope,'Invalid JSON in tsconfigRaw') }
  if(spans) configLocations(json,text,spans)
  return value
}

const configOptionNames=new Set(['alwaysStrict','baseUrl','experimentalDecorators','importsNotUsedAsValues',
  'jsx','jsxFactory','jsxFragmentFactory','jsxImportSource','paths','preserveValueImports','strict','target',
  'useDefineForClassFields','verbatimModuleSyntax'])

// The validated JSONC buffer has the same UTF-16 indices as the source.
// Only retain locations that can be used by configuration diagnostics.
// Count UTF-8 bytes against the original text, including non-ASCII comments.
function configLocations(json,text,spans) {
  let depth=0,rootKey,key,slot=0,previous=0,offset=0,location,items
  function point(start,end) {
    location??=sourceLocations(encoder.encode(text),spans.file)
    offset+=encoder.encode(text.slice(previous,start)).length
    previous=start
    return location(offset,encoder.encode(text.slice(start,end)).length)
  }
  for(const match of json.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],]/g)) {
    const token=match[0]
    if(token==='{' || token==='[') {depth++;continue}
    if(token==='}' || token===']') {depth--;continue}
    if(token===',') {
      if(depth===2 && rootKey==='extends' || depth===4 && rootKey==='compilerOptions' && key==='paths') slot++
      continue
    }
    if(depth>2 && (rootKey!=='compilerOptions' || key!=='paths' || depth>4)) continue
    const start=match.index,end=start+token.length
    let next=end
    while(next<json.length && /\s/.test(json[next])) next++
    if(json[next]===':') {
      const name=JSON.parse(token)
      if(depth===1) {
        rootKey=name
        if(name==='extends') {spans.bases=[];slot=0}
        if(name==='compilerOptions') {
          key=items=undefined
          spans.target=spans.strict=spans.alwaysStrict=spans.paths=undefined
        }
        if(!spans.misplaced && configOptionNames.has(name))
          spans.misplaced={name,location:point(start,end)}
      } else if(depth===2 && rootKey==='compilerOptions') {
        key=name
        if(key==='strict' || key==='alwaysStrict') spans[key]=point(start,end)
        if(key==='paths') spans.paths=new Map()
      } else if(depth===3 && spans.paths) {
        items=[]
        spans.paths.set(name,items)
        slot=0
      }
    } else if(depth===4 && items) items[slot]=point(start,end)
    else if(rootKey==='extends') spans.bases[slot]=point(start,end)
    else if(depth===2 && rootKey==='compilerOptions' && key==='target') spans.target=point(start,end)
  }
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

function compilerFeatures({target, supported, platform, keepNames = false, minify, minifyIdentifiers}, scope, config, frame) {
  if (typeof keepNames !== 'boolean') fail(scope,'Expected a boolean "keepNames" option')
  if (keepNames) {
    const targets = Array.isArray(target) ? target : [target]
    const override = supported && Object.hasOwn(supported,'function-name-configurable')
    const minimum = featureTargets.find(([name]) => name === 'function-name-configurable')
    const incompatible = targets.some(name=>{
      const match = typeof name === 'string' && /^([a-z]+)([0-9]+)/.exec(name)
      const index = match ? engines.indexOf(match[1]) : -1
      return index >= 0 && name !== 'es6' && +match[2] < (minimum[index+2] ?? Infinity)
    })
    if (override ? supported['function-name-configurable'] === false : incompatible) {
      const count = Object.keys(supported ?? {}).length
      const label = targets.map(name=>JSON.stringify(name ?? 'esnext')).join(', ')
      const extra = count ? ' + ' + count + (count === 1 ? ' override' : ' overrides') : ''
      fail(scope,'The "keep names" setting cannot be used with the configured target environment (' + label + extra + ')')
    }
  }
  let mask = targetFeatures({target,supported},false,frame) | (keepNames ? 524288 : 0)
  if(!(supported?.['inline-script']??(platform!=='node' && platform!=='neutral'))) frame.extra|=1<<30
  if (config.verbatimModuleSyntax === true || ['preserve','error'].includes(config.importsNotUsedAsValues)) mask |= 4194304
  // TypeScript can require evaluation of the module even after identifier
  // minification removes the last unused imported binding.
  if (config.verbatimModuleSyntax === true || config.preserveValueImports === true) {
    mask |= (minifyIdentifiers??minify) ? 4194304 : 8388608
  }
  // The TS target determines the default field policy, independently
  // of the requested JS output target.
  const oldFields = typeof config.target === 'string' && /^es(3|5|6|201[5-9]|202[01])$/i.test(config.target)
  if ((config.useDefineForClassFields ?? !oldFields) === false) mask |= 16777216
  if ((config.alwaysStrict ?? config.strict) === true) mask |= 33554432
  if (config.experimentalDecorators === true) mask |= 536870912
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

// Bit positions shared with the Rattle target passes.
// The pre-link printer shares the build pipeline up to runtime linking.
const omitLinkedHelpers=8, nativeStaticFields=16, separateForAwait=32, bundleCommonJS=64, preservePropertyKeys=128
const compatibilityFeatures=new Map([['typeof-exotic-object-is-object',1],['function-or-class-property-access',2],['export-star-as',4],['for-await',separateForAwait]])
const extraFeatures=new Map([
  'import-assertions','import-attributes','generator','const-and-let',
  'class','default-argument','destructuring','for-of','rest-argument',
  'array-spread','nested-rest-binding','new-target','object-extensions',
  'template-literal','unicode-escapes','regexp-sticky-and-unicode-flags',
  'regexp-dot-all-flag','regexp-match-indices','regexp-set-notation',
  'regexp-lookbehind-assertions','regexp-named-capture-groups','regexp-unicode-property-escapes',
].map((name,i)=>[name,1<<i]))
// Bits 22 and 23 select .mts/.cts grammar and parser-only output.
extraFeatures.set('import-defer',1<<24)
extraFeatures.set('import-source',1<<25)
extraFeatures.set('dynamic-import',1<<26)
function targetFeatures({target, supported},css=false,frame={}) {
  const rows=css?cssTargets:featureTargets
  if (target === undefined && supported === undefined) return 0
  const versions = new Map()
  function note(engine,major,minor,parts=[major]) {
    // Some Node syntax shipped on older release lines and subsequently
    // disappeared. The minimum version alone cannot express these gaps.
    if (!css && engines[engine]==='node') {
      if (major===13 && minor<2) frame.extra|=1<<26
      const patch=parts[2]??0
      if(!(major===12 && minor>=20 || major===14 && (minor>13 || minor===13 && patch>=1) || major>14))
        frame.stripNodeImport=true
      if(!(major===14 && minor>=18 || major>=16)) frame.stripNodeRequire=true
      if (major>=22) frame.extra|=1
      if (major===19 || major===20 && minor<10) frame.extra|=2
    }
    if(!css && engine!==0 && engines[engine]!=='node') frame.stripNodeImport=frame.stripNodeRequire=true
    const old=versions.get(engine)
    if (!old || old[0]>major || old[0]===major && (old[1]>minor ||
        old[1]===minor && (old[2][2]??0)> (parts[2]??0))) versions.set(engine,[major,minor,parts])
  }
  for (const value of target === undefined ? [] : Array.isArray(target) ? target : [target]) {
    if (typeof value !== 'string') throw new TypeError('Expected target to be a string or array of strings')
    if (/^es(next|5|6|201[5-9]|202[0-5])$/i.test(value)) {
      note(0,/^esnext$/i.test(value) ? Infinity : /^es6$/i.test(value) ? 2015 : Number(value.slice(2)),0)
      continue
    }
    const match = /^([a-z]+)(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(value.toLowerCase())
    const engine = match && engines.indexOf(match[1])
    if (!match || engine <= 0 || match.slice(2).some(n => n && !Number.isSafeInteger(+n))) throw new Error('Invalid target ' + value)
    note(engine,Number(match[2]),Number(match[3] || 0),match.slice(2).filter(v=>v!==undefined).map(Number))
  }
  if (supported !== undefined) {
    if (!supported || typeof supported !== 'object' || Array.isArray(supported)) throw new TypeError('Expected supported to be an object')
    for (const [name,value] of Object.entries(supported)) {
      if (!featureTargets.some(row => row[0] === name) && !cssTargets.some(row => row[0] === name)) throw new Error('Unknown supported feature ' + name)
      if (typeof value !== 'boolean') throw new TypeError('Expected boolean for supported feature ' + name)
    }
  }
  if(!css && versions.size) frame.fromBase64=true
  if(!css && versions.size===1) {
    const [engine,[major,,parts]]=versions.entries().next().value
    frame.singleTarget=JSON.stringify(major===Infinity?'esnext':engines[engine]+parts.join('.'))
  }
  if(!css && supported) {
    if(Object.hasOwn(supported,'from-base64')) frame.fromBase64=supported['from-base64']
    if(Object.hasOwn(supported,'node-colon-prefix-import')) frame.stripNodeImport=!supported['node-colon-prefix-import']
    if(Object.hasOwn(supported,'node-colon-prefix-require')) frame.stripNodeRequire=!supported['node-colon-prefix-require']
  }
  // Report the normalized engine set and its effective overrides.
  // Preserve the concise single-target diagnostics used by the parser.
  if (!css && versions.size && (versions.size>1 || supported)) {
    const overrides=new Set(rows.filter(([k])=>k && supported && Object.hasOwn(supported,k)).map(([k])=>k))
    for(const [name,implied] of [
      ['class',rows.map(([k])=>k).filter(k=>k?.startsWith('class-'))],
      ['class-field',['class-private-field']],
      ['class-static-field',['class-private-static-field']],
      ['async-await',['async-generator','for-await','top-level-await']],
      ['generator',['async-generator']],
    ]) if (overrides.has(name) && supported[name]===false) for (const k of implied) overrides.add(k)
    if (versions.size>1 || overrides.size) {
      const names=Array.from(versions,([engine,[major,,parts]])=>
        JSON.stringify(major===Infinity?'esnext':engines[engine]+parts.join('.')))
      const count=overrides.size
      frame.environment=names.sort().join(', ')+(count?' + '+count+(count===1?' override':' overrides'):'')
    }
  }
  let mask = 0
  if (css) {
    // Prefix requirements are independent of syntax overrides. Send the
    // oldest requested version per browser in tenths. The pinned prefix
    // table has no thresholds beyond a single minor digit.
    const browsers=['chrome','edge','firefox','ie','ios','opera','safari']
    const values=browsers.map(name=>{
      const v=versions.get(engines.indexOf(name))
      return v ? Math.min(v[0],999)*10+Math.min(v[1],9) : -1
    })
    if (values.some(v=>v>=0)) {
      css.header=values.map(v=>v<0?'x':String(v)).join(',')+'\n'
      mask|=8192
    }
  }
  for (const [engine,[major,minor]] of versions) {
    if (major === Infinity) continue
    for (const row of rows) {
      if (row[0] && supported && Object.hasOwn(supported,row[0])) continue
      const [first,second=0] = String(row[engine + 2] ?? Infinity).split('.').map(Number)
      if (major < first || major === first && minor < second) {
        mask |= row[1]
        if (row[0]==='from-base64') frame.fromBase64=false
        if (!css && extraFeatures.has(row[0])) frame.extra |= extraFeatures.get(row[0])
        if (!css && compatibilityFeatures.has(row[0])) frame.compat |= compatibilityFeatures.get(row[0])
      }
    }
  }
  if (!css && supported) for (const [name,bit] of extraFeatures) {
    if (Object.hasOwn(supported,name)) frame.extra=supported[name] ? frame.extra & ~bit : frame.extra | bit
  }
  if (!css && supported) for (const [name,bit] of compatibilityFeatures) {
    if (Object.hasOwn(supported,name)) frame.compat=supported[name] ? frame.compat & ~bit : frame.compat | bit
  }
  // Static storage and private brand tests can be lowered independently
  // when ordinary instance storage is available.
  const instanceStorage=!css && !(mask&2) &&
    (supported?.['class-private-static-field']===false || supported?.['class-private-brand-check']===false) &&
    supported['class-field']!==false && supported['class-private-field']!==false
  if(instanceStorage) frame.extra |= 1<<31
  // Class fields and static fields share the lowerer's feature mask,
  // but a standalone instance-field override leaves static syntax legal.
  if(!css && !(mask&1) && supported?.['class-field']===false &&
      supported['class-static-field']!==false) frame.compat |= nativeStaticFields
  for (const [name,bit] of rows) {
    if (name && supported && Object.hasOwn(supported,name) && !supported[name]) mask |= bit
  }
  // Older frames used bit 256 for both async generators and iteration.
  // Send a difference bit only when the requested capabilities diverge.
  if(!css && mask&256) frame.compat ^= separateForAwait
  return mask
}

function checkAbsPaths(value,scope) {
  if(value!==undefined && (!Array.isArray(value) || value.some(key=>!['code','log','metafile'].includes(key))))
    fail(scope,'Invalid absPaths option. Expected an array containing "code", "log" or "metafile"')
}

function snapshotOptions(options) {
  const copy = {...options}
  if (pluginObject(copy.define)) copy.define={...copy.define}
  if (pluginObject(copy.mangleCache)) copy.mangleCache={...copy.mangleCache}
  for(const key of ['mangleProps','reserveProps']) if(copy[key] instanceof RegExp) copy[key]=new RegExp(copy[key])
  if (Array.isArray(copy.absPaths)) copy.absPaths=[...copy.absPaths]
  if (Array.isArray(copy.pure)) copy.pure=[...copy.pure]
  if (Array.isArray(copy.drop)) copy.drop=[...copy.drop]
  if (Array.isArray(copy.dropLabels)) copy.dropLabels=[...copy.dropLabels]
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
async function quoteCSSString(value) {
  const input = inputFor(value, 'css', false, false)
  input[0] = 56
  return run(await compile(),input)
}

// Parse a module stylesheet before the linker's local name allocation.
async function printLocalCSS(source) {
  const input=inputFor(source,'css',false,false,false,'','','<stdin>',false,false,false,16384)
  const warnings=[]
  const code=run(await compile(),input,warnings,'<stdin>')
  return {code,warnings}
}

// A JSON expression as printed in a standalone JavaScript statement.
async function printJSON(source) {
  const input=inputFor(source,'json',false,false)
  input[0]=127
  const warnings=[]
  const code=run(await compile(),input,warnings,'<stdin>')
  return {code,warnings}
}

// Stop after the first lexical token, without running the statement parser.
async function scanFirst(source) {
  const input = inputFor(source,'js',false,false)
  input[0] = 58
  const warnings = []
  const [kind,value] = run(await compile(),input,warnings,'<stdin>').split('\n')
  return {kind,value:kind === 'number' ? Number(value) : kind === 'string' ? JSON.parse(value) : value,warnings}
}

// The parser/printer interface exposes runtime references before linking
// and uses the normal printer even when parsing with MinifySyntax.
// CSS parser tests likewise inspect raw printer bytes, before the transform
// API selects a default charset or terminates the stylesheet with LF.
async function printParsed(source, options = {}, parser = {}) {
  const copy = snapshotOptions(options)
  return transformWith(await compile(), source, copy, parser.runtimeImports?'printer':true,
    'Transform', undefined, parser.noAmbiguousLessThan === true)
}

// Shared with css::PRESERVE. The conservative mode retains authored
// precision and fallback order where esbuild optimizes for output size.
const preserveCSS = 1 << 19
function cssTransformFeatures(options,scope) {
  // "inline-style" controls HTML embedding independently of the target.
  let features=(options.platform==='node' || options.platform==='neutral') &&
    !Object.hasOwn(options.supported??{},'inline-style') ? 256 : 0
  if(options.preserveCSSSemantics) features|=preserveCSS
  switch(options.legalComments) {
    case undefined: case 'inline': return features
    case 'none': return features|32768
    case 'eof': return features|131072
    case 'external': return features|131072|32768
    default: fail(scope,'Invalid legalComments option')
  }
}

// ECMA-426 columns are in UTF-16 code units. The native printer,
// dependency relocations and emitted byte counts all use UTF-8.
// Invert a sorted list of [authored byte, removed bytes, inserted bytes]
// edits. Bytes inside a replacement all point to the original token.
function originalOffsets(edits) {
  if(!edits?.length) return
  const ranges=[]
  let delta=0
  for(let i=0;i<edits.length;i+=3) {
    const start=edits[i],removed=edits[i+1],added=edits[i+2]
    const at=start+delta
    delta+=added-removed
    ranges.push({at,start,end:at+added,delta})
  }
  return offset=>{
    let lo=0,hi=ranges.length
    while(lo<hi) {
      const mid=(lo+hi)>>>1
      if(ranges[mid].at<=offset) lo=mid+1
      else hi=mid
    }
    if(!lo) return offset
    const range=ranges[lo-1]
    return offset<range.end?range.start:offset-range.delta
  }
}

function cssCoordinates(text) {
  const lines=[0],bytes=encoder.encode(text)
  const columns=new Uint32Array(bytes.length+1)
  let column=0
  for(let i=0;i<bytes.length;i++) {
    columns[i]=column
    const c=bytes[i]
    if(c===13 || c===10 || c===226 && bytes[i+1]===128 && (bytes[i+2]===168 || bytes[i+2]===169)) {
      if(c===13 && bytes[i+1]===10) i++
      if(c===226)i+=2
      column=0
      lines.push(i+1)
    } else if((c&192)!==128) column+=c>=240?2:1
  }
  columns[bytes.length]=column
  return offset=>{
    if(offset<0 || offset>bytes.length || (bytes[offset]&192)===128) throw new Error('Invalid CSS source position')
    let a=0,b=lines.length
    while(a+1<b) {
      const mid=(a+b)>>>1
      if(lines[mid]>offset)b=mid
      else a=mid
    }
    return [a,columns[offset]]
  }
}

function mapVLQ(delta) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let value=delta<0?1-2*delta:2*delta,result=''
  do {
    const bits=value%32
    value=Math.floor(value/32)
    result+=alphabet[bits+(value?32:0)]
  } while(value)
  return result
}

function sourceMapText({sourceRoot,sources,sourcesContent,mappings,names=[]},ascii) {
  const fields={version:3,sourceRoot,sources,sourcesContent,mappings,names}
  const quote=value=>{
    const text=JSON.stringify(value)
    return ascii?text.replace(/[\x7f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0')):text
  }
  return '{\n'+Object.entries(fields).filter(([,v])=>v!==undefined).map(([k,v])=>
    '  "'+k+'": '+(Array.isArray(v)?'['+v.map(quote).join(', ')+']':quote(v))).join(',\n')+'\n}\n'
}

// An unmodified span advances by one source byte per input byte. A
// rewritten URL maps to the original token. Synthetic wrappers, layer
// declarations and generated file labels have no original source.
function cssSourceMap(code,parts,o) {
  const sources=[],contents=[],names=[],indexes=new Map(),generated=cssCoordinates(code)
  let mappings='',line=0,column=0,file=0,row=0,col=0,lastName=0
  let mappedEnd=0
  for(const {points,base,spans,text} of parts) {
    if(!points || !spans)continue
    // Trailing file labels from empty sheets have no generated positions.
    if(points.length) mappedEnd=base+encoder.encode(text??code).length
    for(let i=0;i<points.length;i+=2) {
      const offset=points[i+1]
      let a=0,b=spans.length
      while(a<b) {
        const mid=(a+b)>>>1
        if(spans[mid].end<=offset)a=mid+1
        else b=mid
      }
      const span=spans[a]
      if(!span || offset<span.start)continue
      const {node}=span
      let info=indexes.get(node)
      if(!info) {
        const at=cssCoordinates(node.source)
        info={id:sources.length,at:node.originalOffset?offset=>at(node.originalOffset(offset)):at,name:names.length}
        indexes.set(node,info)
        if(node.inputMap) {
          for(const [j,source] of node.inputMap.sources.entries()) {
            sources.push(node.resolve(source))
            contents.push(node.inputMap.sourcesContent?.[j]??null)
          }
          for(const name of node.inputMap.names) names.push(name)
        } else {
          sources.push(node.name)
          contents.push(node.source)
        }
      }
      const [y,x]=generated(base+points[i])
      let [originalLine,originalColumn]=info.at(span.original+(span.fixed?0:offset-span.start))
      const trace=node.inputMap?.lookup(originalLine,originalColumn)
      if(node.inputMap) {
        // A generated token on a line omitted by the input map has no
        // original source. Do not assign it to a previous CSS rule.
        if(trace?.file===undefined)continue
        originalLine=trace.row
        originalColumn=trace.col
      }
      const source=info.id+(trace?.file??0)
      if(y!==line){mappings+=';'.repeat(y-line);column=0}
      else if(mappings)mappings+=','
      mappings+=mapVLQ(x-column)+mapVLQ(source-file)+mapVLQ(originalLine-row)+mapVLQ(originalColumn-col)
      line=y; column=x
      file=source; row=originalLine; col=originalColumn
      if(trace?.name!==undefined) {
        const next=info.name+trace.name
        mappings+=mapVLQ(next-lastName)
        lastName=next
      }
    }
  }
  mappings+=';'.repeat(generated(mappedEnd)[0]-line)
  return {version:3,sourceRoot:o.sourceRoot,sources,sourcesContent:o.sourcesContent===false?undefined:contents,mappings,names}
}

// The native JS and CSS parsers supply a JSON string list followed by
// a newline. Preserve module ownership until after chunk partitioning.
function takeNotices(result,sink) {
  const end=result.indexOf('\n')
  if(end<0) throw new Error('Missing comment metadata')
  for(const text of JSON.parse('['+result.slice(0,end)+']')) sink.add(text)
  return result.slice(end+1)
}

function collectNotices(env,node) {
  if(env.legal && env.legal!=='inline' && (node.css || !dataLoaders.includes(node.loader)) &&
     /\/[/*]!|@license|@preserve/.test(node.source)) return node.notices=new Set()
}

function scriptNotices(graph) {
  const files=new Map()
  if(!graph.queue.some(n=>n.notices?.size)) return files
  const pending=new Set(graph.queue)
  function visit(node) {
    if(!pending.delete(node)) return
    for(const edge of node.requests) if(!graph.edges || graph.edges.has(edge)) visit(edge.dep)
    if(node.notices?.size && !node.css) files.set(node,node.notices)
  }
  for(const node of graph.queue) visit(node)
  return files
}

function legalText(options,type,files,embedded) {
  const inline=options.supported?.[type==='css'?'inline-style':'inline-script']??
    (options.platform!=='node' && options.platform!=='neutral')
  const escape=text=>!embedded || !inline?text:text.replace(type==='css'?/<\/style/ig:/<\/script/ig,s=>'<\\'+s.slice(1))
  const local=new Set(),packages=new Map()
  for(const [node,comments] of files) {
    if(!comments.size) continue
    const parts=node.namespace==='dataurl'?[]:node.path.split(/[\\/]/)
    const index=parts.lastIndexOf('node_modules')
    const path=index<0?'':parts.slice(index+1).join('/')
    if(path) {
      if(!packages.has(path)) packages.set(path,new Set())
      for(const comment of comments) packages.get(path).add(comment)
    } else for(const comment of comments) local.add(comment)
  }
  let text=''
  for(const comment of local) text+=escape(comment)+'\n'
  if(!packages.size) return text
  const groups=new Map()
  for(const path of [...packages.keys()].sort()) {
    const comments=[...packages.get(path)],key=JSON.stringify(comments)
    if(!groups.has(key)) groups.set(key,{paths:[],comments})
    groups.get(key).paths.push(path)
  }
  text+=(embedded?'/*! ':text?'\n':'')+'Bundled license information:\n'
  // Package paths and single-line notices are not necessarily safe
  // inside the generated block comment. Sidecars contain plain text.
  const block=line=>embedded?escape(line).replaceAll('*/','* /'):line
  for(const {paths,comments} of groups.values()) {
    text+='\n'
    for(const path of paths) text+=block(path)+':\n'
    for(let comment of comments) {
      if(embedded) comment=comment.startsWith('//')?'(*'+comment.slice(2)+' *)':'('+comment.slice(1,-1)+')'
      text+='  '+block(comment).replaceAll('\n','\n  ')+'\n'
    }
  }
  return text+(embedded?'*/\n':'')
}

function checkLineLimit(value,scope) {
  if(value!==undefined && (!Number.isInteger(value) || value<0 || value>0x7fffffff))
    fail(scope,'"lineLimit" must be a non-negative integer')
}

// The printer returns pairs of original and wrapped UTF-8 byte offsets
// immediately after each edit. ECMA-426 instead measures UTF-16 columns.
// A newline resets the generated column, while source and name deltas
// continue through the whole file.
function wrapMappings(map,input,output,records) {
  const oldAt=cssCoordinates(input),newAt=cssCoordinates(output)
  const edits=records.trimEnd().split(' ').map(Number)
  let offset=0,oldLine=-1,oldColumn=0,newLine=-1,newColumn=0
  let y=0,x=0,file=0,row=0,col=0,name=0,mappings=''
  const lines=projectMapLines(map.mappings,map.sources,map.names,()=>{throw new Error('Invalid output map')})
  let next=oldAt(edits[0])
  for(const [line,segments] of lines.entries()) for(const segment of segments) {
    const start=segment.generated
    while(next && (line>next[0] || line===next[0] && start>=next[1])) {
      ;[oldLine,oldColumn]=next
      ;[newLine,newColumn]=newAt(edits[offset+1])
      offset+=2
      next=offset<edits.length?oldAt(edits[offset]):undefined
    }
    const target=line+newLine-oldLine,column=start+(line===oldLine?newColumn-oldColumn:0)
    if(target!==y) {mappings+=';'.repeat(target-y);x=0}
    else if(mappings) mappings+=','
    mappings+=mapVLQ(column-x)
    y=target
    x=column
    if(segment.file===undefined) continue
    mappings+=mapVLQ(segment.file-file)+mapVLQ(segment.row-row)+mapVLQ(segment.col-col)
    file=segment.file
    row=segment.row
    col=segment.col
    if(segment.name!==undefined) {
      mappings+=mapVLQ(segment.name-name)
      name=segment.name
    }
  }
  const extra=newAt(edits.at(-1))[0]-oldAt(edits.at(-2))[0]
  map.mappings=mappings+';'.repeat(Math.max(0,lines.length-1+extra-y))
}

function wrapLines(module,code,o,css,map,assets,env,path,targets) {
  if(!o.lineLimit || !code || code.length*3<o.lineLimit) return code
  if(!css && o.jsx==='preserve') return code
  // File/copy references are path slots in the linker. Don't insert a
  // string continuation into a substituted URL or a generated require.
  const protectedPaths=new Set()
  if(targets) for(const {other} of targets) protectedPaths.add(jsQuoted(projectChunkURL(env,path,other.path)))
  if(assets) for(const dep of assets) if(dep.assetOutput)
    protectedPaths.add(jsQuoted(projectAssetURL(env,dep,path)))
  const mode=(minification(o).compact?1:0)|(css?2:0)|(map?4:0)
  const header=[o.lineLimit+' '+mode+' '+protectedPaths.size,...protectedPaths].join('\n')
  const bytes=encoder.encode(' '+header+'\n'+code)
  bytes[0]=244
  const wrapped=run(module,bytes)
  if(!map) return wrapped
  const end=wrapped.indexOf('\n')
  if(end<0) throw new Error('Invalid line breaks')
  const output=wrapped.slice(end+1)
  if(end) wrapMappings(map,code,output,wrapped.slice(0,end))
  return output
}

function cssTransformResult(module,result,options,warnings,finish,source,sourcefile,fragment,sink) {
  let legalComments
  if(options.legalComments==='external' || options.legalComments==='eof') {
    // Only the native rule parser identifies legal comments. Keep the
    // first occurrence of each normalized notice, in source order.
    const notices=sink??new Set()
    result=takeNotices(result,notices)
    if(!sink && notices.size) {
      const text=[...notices].join('\n')+'\n'
      if(options.legalComments==='external') legalComments=text
      else result+=(result && !result.endsWith('\n')?'\n':'')+text
    }
  }
  let points
  if(options.sourcemap) {
    const end=result.indexOf('\n')
    if(end<0) throw new Error('Missing CSS source positions')
    points=JSON.parse(result.slice(0,end))
    result=result.slice(end+1)
  }
  if(finish && result && !result.endsWith('\n')) result+='\n'
  let data,map=''
  if(fragment && !fragment.local) fragment.points=points
  else if(points) {
    const node={source:fragment?.local?.authored??source,name:sourcefile,originalOffset:fragment?.local?.originalOffset}
    const spans=[{start:0,end:encoder.encode(source).length,original:0,node}]
    data=cssSourceMap(result,[{points,spans,base:0}],options)
  }
  let code=projectDecorate(wrapLines(module,result,options,true,data),options.banner,options.footer)
  if(data) {
    data.mappings=projectShift(data.mappings,options.banner,code)
    map=sourceMapText(data,options.charset!=='utf8')
    if(options.sourcemap==='inline'||options.sourcemap==='both') {
      if(code && !code.endsWith('\n'))code+='\n'
      code+='/*# sourceMappingURL=data:application/json;base64,'+inlineBase64(map)+' */\n'
      if(options.sourcemap==='inline')map=''
    }
  }
  return {warnings,code,map,mangleCache:undefined,legalComments}
}

// The extension chooses this TS dialect only for an inferred loader.
// An explicit "ts" loader always keeps the regular TS grammar.
const tsModuleLoader=Symbol('ts-module')
const noAmbiguousLessThan=1<<22
function transformWith(module, source, options, parserOnly = false, scope = 'Transform', buildDefinitions, tsModule=false, nodeMode=false,cssFragment,omitRuntime=false,packagePoint,strictNote,graphKeys=false,notices) {
  checkLineLimit(options.lineLimit,scope)
  if (options.loader==='default' && typeof (options.sourcefile??'')==='string') {
    const loader=projectLoader({},options.sourcefile??'')
    if(!loader) fail(scope,'No loader is configured for this file type')
    tsModule=loader===tsModuleLoader
    options={...options,loader:tsModule?'ts':loader}
  }
  const frame={}
  const policy = logPolicy(options,scope,frame)
  const {compact,syntax} = minification(options)
  const renamer=renameSettings(options,scope)
  const config = rawConfig(options.tsconfigRaw,'Transform')
  if(options.platform!==undefined && !['browser','node','neutral'].includes(options.platform)) fail(scope,'Invalid platform')
  const definitions=buildDefinitions??defineHeader(options,scope)
  const css=['css','local-css','global-css'].includes(options.loader)
  if(options.preserveCSSSemantics!==undefined && typeof options.preserveCSSSemantics!=='boolean')
    fail(scope,'Expected boolean preserveCSSSemantics')
  if(notices && css) options={...options,legalComments:'external'}
  if(options.legalComments==='linked') fail(scope,'Cannot transform with linked legal comments')
  let features = css ? targetFeatures(options,frame) | cssTransformFeatures(options,scope) : compilerFeatures(options,'Transform',config,frame)
  const {format,globalName} = options
  if (format !== undefined && !['cjs','esm','iife'].includes(format)) fail('Transform','Invalid format')
  // In a split stylesheet transform only the optional global name uses JS.
  let globalModule=module
  if(css && Array.isArray(module)) [module,globalModule]=module
  const prefix = globalPrefix(globalModule,globalName,format,features,compact,options.charset)
  if (format === 'cjs') features |= 1048576
  const jsonIIFE=options.loader==='json' && format==='iife'
  if (format === 'iife') features |= jsonIIFE?1048576:2097152
  const dataModule=options.loader==='json' || options.loader==='text'
  if(!css && format==='esm') features|=3145728
  // In a standalone conversion the live import bit selects Node's
  // interpretation of the default export from a CommonJS dependency.
  if(!css && !dataModule && (format==='cjs'||format==='iife') &&
      (nodeMode || typeof options.sourcefile==='string' && /\.m[jt]s$/.test(options.sourcefile))) features|=268435456
  if(dataModule && format===undefined) features|=1048576
  let { loader = 'js', treeShaking = format === 'iife', preserveFormatting = false,
    sourcemap = false, sourcefile = '<stdin>', sourcesContent = true, sourceRoot } = options
  if (typeof source !== 'string' && !(source instanceof Uint8Array)) fail('Transform','The input to "transform" must be a string or a Uint8Array')
  for (const name of Object.keys(options)) {
    if (name==='absPaths') {checkAbsPaths(options.absPaths,scope);continue}
    if (name==='legalComments' && !dataModule) {
      if(![undefined,'inline','none','external','eof'].includes(options.legalComments)) fail(scope,'Invalid legalComments option')
      continue
    }
    if (options[name] === undefined) continue
    if (!['lineLimit',...jsxKeys,...renameOptions,'pure','ignoreAnnotations','define','drop','dropLabels','platform','banner','footer','tsconfigRaw',...logKeys,'loader','charset','target','supported','keepNames','format','globalName','minify','minifyWhitespace','minifySyntax','treeShaking','sourcemap','sourcefile','sourcesContent','sourceRoot','preserveCSSSemantics','preserveFormatting'].includes(name)) {
      throw new TypeError('Unknown option ' + name)
    }
  }
  if(css && sourcemap) features|=262144
  if (sourcemap === 'linked') fail('Transform','Cannot transform with linked source maps')
  if (![true,false,'external','inline','both'].includes(sourcemap)) throw new TypeError('Invalid sourcemap option')
  if (sourcemap && !css && !['js','ts','jsx','tsx','json'].includes(loader)) throw new Error('This loader has no source map support')
  if (typeof sourcefile !== 'string' || typeof sourcesContent !== 'boolean' || typeof preserveFormatting !== 'boolean' ||
      (sourceRoot !== undefined && typeof sourceRoot !== 'string')) throw new TypeError('Invalid transform options')
  for(const key of ['banner','footer']) if(options[key]!==undefined && typeof options[key]!=='string') fail(scope,'"'+key+'" must be a string')
  if(loader==='empty') return transformWith(module,'',{...options,loader:'js'},parserOnly,scope)
  if(['base64','binary','dataurl'].includes(loader)) {
    const item={loader,path:sourcefile,exports:new Map()}
    projectData({options,features,frame},item,source)
    if(loader==='dataurl' && scope==='Transform' && format!=='iife') {
      // First encode the original bytes as a URL, then let the ordinary
      // text module printer select JS escaping and the module format.
      return transformWith(module,item.dataURL,{...options,loader:'text'},parserOnly,scope)
    }
    const value=item.expression
    const code=format==='esm'?'export default '+value:format==='iife'?prefix+
      (features & 134217728?'(function(){return '+value+'})()':'(() => '+value+')()'):'module.exports = '+value
    return {code:projectDecorate(wrapLines(module,code+';\n',options,false),options.banner,options.footer),warnings:[]}
  }
  if (source instanceof Uint8Array) source = new TextDecoder('utf-8',{fatal:true}).decode(source)
  const warnings = []
  if(loader==='local-css'||loader==='global-css') {
    const item={loader,source,path:sourcefile,exports:new Map()}
    projectLocalCSS({module,frame,warnings,policy,standalone:true,options:{sourcemap}},item)
    if(sourcemap) cssFragment={local:item}
    source=item.source
    loader='css'
  }
  const ascii = (loader === 'js' || loader === 'ts') && (options.charset === 'ascii' ||
    options.charset === undefined && scope === 'Transform' && !parserOnly && !preserveFormatting)
  // The standalone printer keeps runtime imports and applies printer
  // minification. The parser-only path omits helper declarations.
  if(parserOnly && !css) frame.extra |= parserOnly==='printer'?1<<29:1<<23
  if(tsModule && loader==='ts') frame.extra |= noAmbiguousLessThan
  if(!css && !dataModule && (nodeMode || /\.m[jt]s$/.test(sourcefile))) frame.extra |= 1<<27
  const input = inputFor(source, loader, compact, false, treeShaking, frame.header ?? '', jsxHeader(jsxConfig(options,config),'Transform'), sourcefile, syntax, parserOnly===true, ascii, features,definitions,frame.extra,annotationHeader(options,scope),frame.compat | (notices && !css?256:0) | (omitRuntime?omitLinkedHelpers:0) | ((graphKeys || renamer.filter) && !parserOnly?preservePropertyKeys:0),parserOnly?'':mangleEnumHeader(module,source,loader,graphKeys || renamer))
  if(dataModule && options.charset==='utf8') input[input.flagIndex]|=1
  if (!ascii && options.charset !== undefined && options.charset !== 'utf8' && !(dataModule && options.charset==='ascii')) {
    if (options.charset === 'ascii' && loader === 'css') input[input.flagIndex] |= 1
    else if (!(options.charset === 'ascii' && options.jsx === 'preserve' && (loader === 'jsx' || loader === 'tsx'))) throw new TypeError('Unsupported charset for ' + loader)
  }
  if (sourcemap && !css) input[input.flagIndex] |= loader==='json'?128:64
  if (preserveFormatting && loader!=='json') input[input.flagIndex] |= 128
  if(scope==='Transform') defineWarnings(options,policy,warnings)
  if(css) {
    // Only standalone transforms finalize the CSS file. A bundle may
    // concatenate many such pieces and has its own output boundaries.
    const finish=scope==='Transform' && !parserOnly && (!preserveFormatting || compact)
    if(finish && options.charset===undefined) input[input.flagIndex]|=1
    try {
      return cssTransformResult(module,run(module,input,warnings,sourcefile,policy),options,warnings,finish,source,sourcefile,cssFragment,notices)
    } catch(error) {
      if(error.partialCode && features & 131072) error.partialCode=cssTransformResult(module,error.partialCode,options,warnings,finish,source,sourcefile,cssFragment).code
      throw error
    }
  }
  // The standalone parser and printer expose the Go front end's
  // diagnostics. Public transform/build calls use JavaScript API options.
  const api=parserOnly || omitRuntime?'go':'js'
  let result = run(module, input, warnings, sourcefile, moduleDiagnostics(policy,sourcefile,loader,packagePoint,api,strictNote))
  if(notices) result=takeNotices(result,notices)
  let points
  if(loader==='json' && sourcemap) {
    const end=result.indexOf('\n')
    points=JSON.parse(result.slice(0,end))
    result=result.slice(end+1)
  }
  if(jsonIIFE) {
    if(frame.extra&4096 && result.includes('["__proto__"]:')) result='module.exports='+jsonParsed(source,/^var JSON\b/.test(prefix))+';'
    result=jsonClosure(module,result,sourcefile,!!prefix,compact,features,frame,omitRuntime)
  }
  if (prefix && loader !== 'css') {
    const offset = result.startsWith('#!') ? result.indexOf('\n') + 1 : 0
    const {directives,body}=projectPrologue(module,result.slice(offset))
    result = result.slice(0,offset) + directives.join('') + prefix + body
  }
  if(points) {
    // ESM points are relative to the final declarations. CommonJS and
    // IIFE points start at the first byte of the JSON literal.
    const at=format==='esm'?0:result.match(/module\.exports\s*=\s*/)?.[0]
    const base=at?encoder.encode(result.slice(0,result.indexOf(at)+at.length)).length:0
    if(jsonIIFE && frame.extra&4096 && result.includes('.parse(')) points=points.slice(0,2)
    const spans=[{start:0,end:encoder.encode(source).length,original:0,node:{source,name:sourcefile}}]
    result=cssSourceMap(result,[{points,base,spans,text:result.slice(at?result.indexOf(at)+at.length:0)}],options).mappings+'\n'+result
  }
  if(!parserOnly && !css && !dataModule && (renamer.filter || renamer.identifiers)) {
    if(sourcemap || preserveFormatting || renamer.preserveJSX && (options.minifyIdentifiers || renamer.identifiers ||
        format && format!=='esm')) fail(scope,'Cannot rename while preserving source positions or JSX')
    if(renamer.filter) renameProperties(module,renamer,[result],[{source,loader,config:jsxConfig(options,config)}])
    const original=loader==='ts' && /\b(?:enum|namespace|module)\b/.test(source)?[source]:[]
    result=renameJS(module,renamer,result,true,true,false,original)
  }
  // In pass-through builds the graph still owns property allocation.
  // A standalone name pass would consume key annotations before the
  // decorator argument and its property have been assigned the same name.
  const plainNames=!graphKeys && !renamer.identifiers && !renamer.filter
  // Resolve shadowing against the emitted JavaScript scopes before
  // expanding shorthand properties in readable, unminified output.
  if(!parserOnly && loader==='js' && !sourcemap && !preserveFormatting && !options.keepNames &&
      plainNames && (result.includes('let ') || /\bfor\s*\(const /.test(result) ||
        result.indexOf('function')!==result.lastIndexOf('function')) &&
      result.includes('(') &&
      encoder.encode(result).length+6<=maxInput) {
    try {result=renameRun(module,compact?'1027':'1025',result)}
    catch(error) {if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error}
  }
  // Type erasure can expose an unbound reference with the same spelling
  // as a parameter. Allocate readable names after the JS scopes are known.
  if(!parserOnly && (loader==='ts' || loader==='tsx') && !sourcemap && !preserveFormatting &&
      !options.keepNames && plainNames && options.jsx!=='preserve' &&
      result.includes('(') && encoder.encode(result).length+5<=maxInput) {
    try {result=renameRun(module,compact?'258':'256',result)}
    catch(error) {
      // An optional naming pass must not reject otherwise valid output.
      if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
    }
  }
  let legalComments
  if(!parserOnly && !dataModule) {
    const remove=options.legalComments && options.legalComments!=='inline'
    const inline=options.supported?.['inline-script']??(options.platform!=='node' && options.platform!=='neutral')
    if(remove && (sourcemap || preserveFormatting || options.jsx==='preserve')) {
      fail(scope,'Cannot extract comments while preserving source positions or JSX')
    }
    if(remove || !inline && !sourcemap && !preserveFormatting && options.jsx!=='preserve' && result.includes('<\\/')) {
      const bytes=encoder.encode(' '+((remove?1:0)|(inline?0:2))+'\n'+result)
      bytes[0]=249
      const framed=run(module,bytes)
      const end=framed.indexOf('\n')
      if(end<0) throw new Error('Missing comment metadata')
      result=framed.slice(end+1)
      if(end && (options.legalComments==='eof' || options.legalComments==='external')) {
        const notices=[...new Set(JSON.parse('['+framed.slice(0,end)+']'))].join('\n')+'\n'
        if(options.legalComments==='external') legalComments=notices
        else result+=(result && !result.endsWith('\n')?'\n':'')+notices
      }
    }
  }
  // A transform returns a whole file. Parser fragments and individual
  // contributions to a bundle have their own output boundaries.
  if (compact && !parserOnly && scope==='Transform' && result && !result.endsWith('\n')) result+='\n'
  if (!sourcemap) return {code:projectDecorate(wrapLines(module,result,options,false),options.banner,options.footer), warnings,
    ...(legalComments!==undefined?{legalComments}:{}),
    ...(options.mangleCache!==undefined?{mangleCache:Object.fromEntries(renamer.cache)}:{})}
  const boundary = result.indexOf('\n')
  if (boundary < 0) throw new Error('Missing source map')
  const fields = {
    version:3, sourceRoot, sources:[sourcefile], sourcesContent:sourcesContent ? [source] : undefined,
    mappings:result.slice(0,boundary), names:[],
  }
  let code = projectDecorate(wrapLines(module,result.slice(boundary+1),options,false,fields),options.banner,options.footer)
  fields.mappings=projectShift(fields.mappings,options.banner,code)
  const map = '{\n' + Object.entries(fields).filter(([,v]) => v !== undefined)
    .map(([k,v]) => '  "' + k + '": ' + JSON.stringify(v)).join(',\n') + '\n}\n'
  if (sourcemap === 'inline' || sourcemap === 'both') {
    if (!code.endsWith('\n')) code += '\n'
    code += '//# sourceMappingURL=data:application/json;base64,' + inlineBase64(map) + '\n'
  }
  return {code, map:sourcemap === 'inline' ? '' : map, warnings}
}

// JSON has already passed the native parser. Quote its original text
// without introducing Unicode code point escapes unsupported by ES5.
function asciiJSON(value) {
  return jsQuoted(value).replace(/[^\x00-\x7f]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
}

function jsonParsed(source,shadowed=false) {
  // A global named JSON can be hoisted over the intrinsic in a script
  // wrapper. Access the global object before publishing the new value.
  const receiver=shadowed?'(typeof globalThis==="object"?globalThis:this).JSON':'JSON'
  return receiver+'.parse('+asciiJSON(source)+')'
}

// A standalone JSON file is a CommonJS value. Reuse the native
// factory printer, keeping its runtime in all executable output.
function jsonClosure(module,body,file,expose,compact,features,frame,omitRuntime) {
  const env={module}
  const legacy=!!(features&134217728)
  const name='require_'+sourceDefaultName(file).slice(0,-8)
  if(!compact && !(frame.extra&4096)) {
    let factory
    try {factory=projectFactory(env,'__commonJS '+name+' '+asciiJSON(file)+'\n'+body)}
    catch(error) {if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error}
    if(factory) {
      const helper=omitRuntime?'':projectFactory(env,'runtime __commonJS')
      const code=helper+factory.slice(1).trimEnd()+'\n'+(expose?'return ':'')+name+'();'
      const wrapped=projectIIFE(code,false,legacy)
      if(wrapped) return wrapped
    }
  }
  // An isolated one-shot module needs no method syntax or cache.
  const code='var module={};'+body.trimEnd()+(expose?'return module.exports;':'')
  return projectIIFE(code,true,legacy)
}

function snapshot(input) {
  return input instanceof Uint8Array ? new Uint8Array(input) : input
}

// Keep programmatic diagnostics intact. Only the explicit console
// output is filtered and capped, once per public call or rebuild.
function logResult(options,result) {
  if(!options?.logLevel) return
  const {logLevel,logLimit,logStyle='default',color=false}=options
  const level=logLevels.indexOf(logLevel)
  if(level<1 || typeof console==='undefined' || typeof color!=='boolean' ||
      !['default','visualstudio'].includes(logStyle)) return
  let remaining=logLimit||Infinity
  for(const kind of level>1?['error','warning']:['error']) {
    const messages=result[kind+'s']
    if(!messages?.length || remaining<=0) continue
    const lines=formatMessagesSync(messages.slice(0,remaining),{kind,logStyle,color})
    remaining-=lines.length
    for(const line of lines) console.error(line.trimEnd())
  }
}

function logged(options,call) {
  let result
  try {result=call()}
  catch(error) {logResult(options,error);throw error}
  logResult(options,result)
  return result
}

async function transform(source, options = {}) {
  const bytes = snapshot(source)
  const copy = snapshotOptions(options)
  const module=await compile()
  return logged(copy,()=>transformWith(module,bytes,copy))
}

function transformSync(source, options = {}) {
  return logged(options,()=>transformWith(compileSync(),source,options))
}

// Lexical paths for the virtual file system. Do not use the process
// working directory, or confuse an unavailable relative path with ".".
function relativePath(base,target,windows=false,cwd='') {
  if(windows) {
    const drive=name=>/^[a-z]:\\/i.test(name)?name[0].toUpperCase():''
    const fallback=drive(cwd)
    const a=drive(base),b=drive(target)
    if((a||fallback)!==(b||fallback)) return
    base=base.slice(a?2:0).replaceAll('\\','/')
    target=target.slice(b?2:0).replaceAll('\\','/')
  }
  const rooted=base.startsWith('/')
  if(rooted!==target.startsWith('/')) return
  function clean(path) {
    const parts=[]
    for(const part of path.split('/')) {
      if(!part || part==='.') continue
      if(part==='..') {
        if(parts.length && parts.at(-1)!=='..') {parts.pop();continue}
        if(rooted) continue
      }
      parts.push(part)
    }
    return parts
  }
  const from=clean(base),to=clean(target)
  if(!rooted && from.length && !to.length) to.push('.')
  let i=0
  while(i<from.length && from[i]===to[i]) i++
  return [...from.slice(i).map(()=>'..'),...to.slice(i)].join(windows?'\\':'/')||'.'
}

// The prefix itself must match literally. Only the directory boundary
// accepts alternate separators, and repeated separators are significant.
function stripDirPrefix(path,prefix,allowedSlashes='/') {
  if(!path.startsWith(prefix)) return
  if(!prefix || path===prefix || allowedSlashes.includes(prefix.at(-1))) return path.slice(prefix.length)
  if(allowedSlashes.includes(path[prefix.length])) return path.slice(prefix.length+1)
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

// Namespace references use null in the graph. A quoted "*" or an
// empty string is an ordinary export name. Keep undefined for bare edges.
function moduleBinding(line) {
  const [kind,key,alias]=line.split(' ')
  return [kind,key==='*'?null:key?.startsWith('"')?JSON.parse(key):key,
    alias?.startsWith('"')?JSON.parse(alias):alias]
}

function jsQuoted(value) {
  return JSON.stringify(value).replaceAll('<','\\u003c').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
}

function exportName(name) {
  return /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(name)?name:jsQuoted(name)
}

function requireExport(dep, key) {
  if (dep.css && !dep.classes) throw new Error('CSS supports side-effect imports only')
  if (key === null) return
  if (!dep.exports.has(key)) throw new Error('Missing export ' + key + ' in ' + dep.path)
  if (dep.exports.get(key) === null) throw new Error('Ambiguous export ' + key + ' in ' + dep.path)
}

function reference({dep, key}) {
  return key === null ? dep.id : dep.id + '[' + JSON.stringify(key) + ']'
}

function retain({dep, key}) {
  if (key === null) {
    for (const [name, binding] of dep.exports) if (binding) dep.needed.add(name)
  } else dep.needed.add(key)
}

function origin(binding) {
  while (binding?.dep && binding.key !== null) binding = binding.dep.exports.get(binding.key)
  return binding
}

// The Rattle parser emits import and export records separately from the code.
// Link the acyclic graph in dependency order and resolve stars after explicit
// exports so an explicit alias always wins, independent of source order.
function link(module, sources, entry, minify, treeShaking, format, globalName, warnings, jsx, syntax, features, policy, options, extra, compat) {
  const done = new Map()
  const visiting = new Set()
  const styles = new Map()
  function visit(path) {
    if (done.has(path)) return done.get(path)
    if (visiting.has(path)) throw new Error('Circular import at ' + path)
    if (visiting.size >= 64) throw new Error('Module depth limit exceeded')
    const ext = path.slice(path.lastIndexOf('.'))
    if (ext!=='.cts' && !extensions.includes(ext)) throw new Error('Unknown loader for ' + path)
    const tsModule=ext==='.cts' || ext==='.mts'
    const loader = tsModule ? 'ts' : ext === '.txt' ? 'text' : ext.replace(/^\.m?/, '')
    const source = sources.get(path)
    if (loader === 'css') {
      if (!styles.has(path)) {
        const style={}
        const mask=targetFeatures(options,style)
        styles.set(path,run(module,inputFor(source,loader,minify,false,false,style.header??'','',path,syntax,false,false,mask),warnings,path,policy))
      }
      return {css:true}
    }
    const result = run(module, inputFor(source, loader, minify, true, false, '', jsx, path, syntax, false, false, features,'',tsModule?extra|noAmbiguousLessThan:extra,'',compat),warnings,path,policy)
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
      const [kind, key, alias] = moduleBinding(line)
      if (kind === 'I') {
        if (!key.startsWith('./') && !key.startsWith('../')) throw new Error('Expected relative import ' + key)
        dep = visit(resolve(sources, normalize(path.slice(0, path.lastIndexOf('/') + 1) + key)))
      } else if (kind === 'B') {
        requireExport(dep, key)
        if (imports.has(alias)) throw new Error('Duplicate binding ' + alias)
        imports.set(alias, {dep, key})
      } else if (kind === 'A') {
        requireExport(dep, null)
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
    const node = { path, source, loader, tsModule, exports, imports, esm: boundary > 0,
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
    if (node === root || !treeShaking) retain({dep:node, key:null})
    const keep = new Set()
    for (const name of node.needed) {
      const binding = node.exports.get(name)
      if (binding.dep) retain(binding)
      else keep.add(binding.local)
    }
    if (treeShaking && !dataLoaders.includes(node.loader)) {
      const roots = [...keep].join(' ') + '\n' + [...node.imports.keys()].join(' ') + '\n'
      const result = run(module, inputFor(node.source, node.loader, minify, true, true, roots, jsx, node.path, syntax, false, false, features,'',node.tsModule?extra|noAmbiguousLessThan:extra,'',compat))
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
  const legacy=!!(features & 134217728)
  if(format==='iife' && !globalName && graph.length===1 && !root.code && !root.needed.size) {
    const open=legacy?'(function(){':minify?'(()=>{':'(() => {'
    return {js:open+nl+'})();'+nl,css}
  }
  const declare=legacy || extra&8?'var ':'const '
  for (const node of graph) {
    const args = [...node.imports.keys()].join(',')
    const values = [...node.imports.values()].map(reference).join(',')
    const props = [...node.needed].sort().map(key => {
      const binding = node.exports.get(key)
      const value=binding.local ?? reference(binding)
      if (legacy) return prefix+'O.defineProperty('+prefix+'ns,'+JSON.stringify(key)+
        ',{enumerable:true,get:function(){return '+value+'}});'
      return 'get [' + JSON.stringify(key) + '](){return ' + value + '}'
    })
    if (legacy) {
      // Pass the built-in and the namespace in from the outer scope so a
      // local Object declaration and an export named __proto__ both work.
      chunks.push('var '+node.id+'=Object.freeze((function('+(args?args+',':'')+prefix+'O,'+prefix+'ns){'+
        (node.esm?'"use strict";':'')+nl+node.code+nl+';'+props.join('')+'return '+prefix+'ns;})('+
        (values?values+',':'')+'Object,Object.create(null)));')
      continue
    }
    // Invoke a strict function for ESM so the host's receiver never
    // becomes top-level this. The module may shadow Object locally.
    const head = node.esm ? 'function(' + args + '){"use strict";' : '(' + args + ')=>{'
    chunks.push(declare + node.id + '=Object.freeze((' + head + nl + node.code +
      nl + ';return {__proto__:null' + (props.length ? ',' + props.join(',') : '') + '}})(' + values + '));')
  }
  if (format === 'esm') {
    const exports = [...root.needed].map((name, i) => {
      const local = prefix + 'e' + i
      chunks.push(declare + local + '=' + root.id + '[' + JSON.stringify(name) + '];')
      return local + ' as ' + exportName(name)
    })
    chunks.push('export{' + exports.join(',') + '};')
  } else if (format === 'cjs') {
    chunks.unshift('"use strict";')
    chunks.push('module.exports=' + root.id + ';')
  } else {
    chunks.unshift(globalName + (legacy?'(function(){"use strict";':'(()=>{"use strict";'))
    chunks.push('return ' + root.id + ';})();')
  }
  return {js:chunks.join(nl), css}
}

function buildWith(module, options) {
  checkLineLimit(options.lineLimit,'Build')
  const frame={}
  const policy = logPolicy(options,'Build',frame)
  const config = rawConfig(options.tsconfigRaw,'Build')
  const features = compilerFeatures(options,'Build',config,frame)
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
    const outputFiles = [projectOutput(path,code)]
    if (map) outputFiles.unshift(projectOutput(path + '.map',map))
    return {outputFiles,warnings,errors:[]}
  }
  if (typeof options.entryPoints === 'string') fail('Build','"entryPoints" must be an array or an object')
  const {compact,syntax} = minification(options)
  const { files, entryPoints, write = false, bundle = true,
    treeShaking = true, format = 'esm', globalName, outfile, outdir } = options
  for (const key of Object.keys(options)) {
    if (!['lineLimit', ...jsxKeys, 'tsconfigRaw', ...logKeys, 'files', 'readFile', 'entryPoints', 'target', 'supported', 'keepNames', 'minify', 'minifyWhitespace', 'minifySyntax', 'write', 'bundle', 'treeShaking', 'format', 'globalName', 'outfile', 'outdir'].includes(key)) {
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
    outputFiles.push(projectOutput(path,text))
  }
  const jsx = jsxHeader(jsxConfig(options,config),'Build')
  for (const {entry, path} of entries) {
    const {js, css} = link(module, sources, entry, compact, treeShaking, format, prefix, warnings, jsx, syntax, features, policy, options, frame.extra, frame.compat)
    if (js !== undefined) emit(path, wrapLines(module,js,options,false))
    if (css !== undefined) {
      const stylePath = js === undefined && outfile !== undefined ? path
        : path.replace(/(\.[^./]*)?$/, '.css')
      emit(stylePath, wrapLines(module,css,options,true))
    }
  }
  return { outputFiles, warnings }
}

// esbuild v0.28.2 OutputFile.Hash uses seed-zero XXH64 over the emitted
// bytes, with the little-endian digest encoded as unpadded standard Base64.
function projectDigest(bytes) {
  const p1 = 0x9e3779b185ebca87n, p2 = 0xc2b2ae3d27d4eb4fn
  const p3 = 0x165667b19e3779f9n, p4 = 0x85ebca77c2b2ae63n, p5 = 0x27d4eb2f165667c5n
  const u64 = x => BigInt.asUintN(64, x)
  const rotate = (x, k) => u64(x << k | x >> (64n - k))
  const round = (acc, word) => u64(rotate(u64(acc + word * p2), 31n) * p1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const length = view.byteLength
  let i = 0, h = p5
  if (length >= 32) {
    let a = u64(p1 + p2), b = p2, c = 0n, d = u64(-p1)
    for (; i + 32 <= length; i += 32) {
      a = round(a, view.getBigUint64(i, true))
      b = round(b, view.getBigUint64(i + 8, true))
      c = round(c, view.getBigUint64(i + 16, true))
      d = round(d, view.getBigUint64(i + 24, true))
    }
    h = u64(rotate(a, 1n) + rotate(b, 7n) + rotate(c, 12n) + rotate(d, 18n))
    for (const lane of [a, b, c, d]) h = u64((h ^ round(0n, lane)) * p1 + p4)
  }
  h = u64(h + BigInt(length))
  for (; i + 8 <= length; i += 8) {
    h = u64(rotate(h ^ round(0n, view.getBigUint64(i, true)), 27n) * p1 + p4)
  }
  if (i + 4 <= length) {
    h = u64(rotate(h ^ u64(BigInt(view.getUint32(i, true)) * p1), 23n) * p2 + p3)
    i += 4
  }
  for (; i < length; i++) h = u64(rotate(h ^ u64(BigInt(bytes[i]) * p5), 11n) * p1)
  h = u64((h ^ h >> 33n) * p2)
  h = u64((h ^ h >> 29n) * p3)
  return h ^ h >> 32n
}

function projectAssetHash(bytes) {
  // File names use eight digits of big-endian Base32.
  const digest=projectDigest(bytes)
  let name=''
  for(let shift=59n;shift>=24n;shift-=5n) name+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[Number(digest>>shift&31n)]
  return name
}

function projectHash(bytes) {
  const digest = new Uint8Array(8)
  new DataView(digest.buffer).setBigUint64(0, projectDigest(bytes), true)
  return btoa(String.fromCharCode(...digest)).slice(0, 11)
}

// Plugin records cross an asynchronous boundary. Snapshot checked fields
// once, but never clone opaque pluginData or a diagnostic's detail object.
const pluginObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const pluginTypes = {
  string: [x => typeof x === 'string', 'a string'],
  boolean: [x => typeof x === 'boolean', 'a boolean'],
  function: [x => typeof x === 'function', 'a function'],
  integer: [x => typeof x === 'number' && (x | 0) === x, 'an integer'],
  array: [Array.isArray, 'an array'],
  location: [x => x === null || pluginObject(x), 'an object or null'],
  object: [pluginObject, 'an object'],
  regexp: [x => x instanceof RegExp, 'a RegExp object'],
  contents: [x => typeof x === 'string' || x instanceof Uint8Array, 'a string or a Uint8Array'],
  strings: [x => Array.isArray(x) && x.every(s => typeof s === 'string'), 'an array of strings'],
}
function pluginFields(input, schema, where) {
  if (!pluginObject(input)) throw new Error('Expected an object ' + where)
  const out = {}
  for (const key in input) {
    if (!Object.hasOwn(schema,key)) throw new Error('Invalid option ' + where + ': ' + JSON.stringify(key))
  }
  for (const [key,type] of Object.entries(schema)) {
    let value = input[key]
    if (value === undefined) continue
    if (type === 'strings' && Array.isArray(value)) value = [...value]
    if (type !== 'any' && !pluginTypes[type][0](value)) {
      throw new Error('"' + key + '" must be ' + pluginTypes[type][1])
    }
    out[key] = value
  }
  return out
}

function pluginLocation(input, where, end) {
  if (input == null) return null
  const at = pluginFields(input,{file:'string',namespace:'string',line:'integer',column:'integer',
    length:'integer',lineText:'string',suggestion:'string'},where)
  const namespace = at.namespace || (end ? '' : 'file')
  let file = at.file || ''
  if (!end && file && namespace !== 'file') file = namespace + ':' + file
  return {file, namespace, line:at.line || 0, column:at.column || 0, length:at.length || 0,
    lineText:at.lineText || '', suggestion:at.suggestion || ''}
}

function pluginMessages(messages, key, name, end) {
  return Array.from(messages || [], (input,index) => {
    const where = 'in element ' + index + ' of "' + key + '"'
    const msg = pluginFields(input,{id:'string',pluginName:'string',text:'string',location:'location',
      notes:'array',detail:'any'},where)
    const notes = Array.from(msg.notes || [], note => {
      const value = pluginFields(note,{text:'string',location:'location'},where)
      return {text:value.text || '',location:pluginLocation(value.location,where,end)}
    })
    return {id:msg.id || '',pluginName:msg.pluginName || name,text:msg.text || '',
      location:pluginLocation(msg.location,where,end),notes,detail:msg.detail}
  })
}

const pluginExceptions = new WeakSet()
function pluginException(pluginName, detail) {
  let text
  try { text = String(detail?.message ?? detail) }
  catch { text = 'Plugin callback failed' }
  const message = {id:'',pluginName,text,location:null,notes:[],detail}
  pluginExceptions.add(message)
  return message
}

// Preserve context in a thrown Error while exposing the exact primary
// diagnostic and its notes to tooling through the structured errors API.
const projectErrorDetails=new WeakMap()
function pluginFailure({errors,warnings},scope='Build') {
  let summary = scope+' failed with ' + errors.length + (errors.length === 1 ? ' error:' : ' errors:')
  for (const message of errors.slice(0,5)) {
    const {location,pluginName,text} = message
    const prefix = location ? location.file + ':' + location.line + ':' + location.column + ': ' : ''
    summary += '\n' + prefix + (location || (pluginName && pluginExceptions.has(message))
      ? 'ERROR: ' + (pluginName ? '[plugin: ' + pluginName + '] ' : '') : 'error: ') + text
    if(projectErrorDetails.has(message)) summary+='\n'+projectErrorDetails.get(message)
  }
  if (errors.length > 5) summary += '\n...'
  // Keep potentially large or circular user details out of uncaught-error output.
  const failure = new Error(summary)
  for (const [key,value] of Object.entries({errors,warnings})) {
    Object.defineProperty(failure,key,{enumerable:true,configurable:true,get:()=>value,
      set:next=>Object.defineProperty(failure,key,{enumerable:true,configurable:true,writable:true,value:next})})
  }
  return failure
}

// JS and Go share the common regular expression syntax. Reject JS-only
// assertions, backreferences and stateful flags instead of misrouting paths.
function pluginFilter(filter, name, hook) {
  const {source,flags} = filter
  let invalid = /[^ims]/.test(flags), inClass = false
  for (let i = 0; !invalid && i < source.length; i++) {
    const ch = source[i]
    if (ch === '\\') {
      const escaped = source[++i]
      if (!inClass && (/[1-9]/.test(escaped) || escaped === 'k' && source[i+1] === '<')) invalid = true
    } else if (ch === '[') inClass = true
    else if (ch === ']') inClass = false
    else if (!inClass && ch === '(' && source[i+1] === '?' && /^[=!]$/.test(source[i+2] === '<' ? source[i+3] : source[i+2])) invalid = true
  }
  if (invalid) {
    const pattern = flags ? '(?' + flags + ')' + source : source
    throw new Error('[' + name + '] "' + hook + '" filter is not a valid Go regular expression: ' + JSON.stringify(pattern))
  }
  // Filters match Unicode code points. Keep legacy escaped punctuation
  // when it cannot be parsed in Unicode mode.
  try { return new RegExp(source,flags+'u') }
  catch { return new RegExp(source,flags) }
}

const pluginDiagnostics = {errors:'array',warnings:'array'}
const pluginWatch = {...pluginDiagnostics,pluginName:'string',pluginData:'any',watchFiles:'strings',watchDirs:'strings'}
const pluginReturns = {
  onStart:pluginDiagnostics, onEnd:pluginDiagnostics,
  onResolve:{...pluginWatch,path:'string',namespace:'string',suffix:'string',external:'boolean',sideEffects:'boolean'},
  onLoad:{...pluginWatch,contents:'contents',resolveDir:'string',loader:'string'},
}
function pluginAppend(result, diagnostics) {
  for (const key of ['errors','warnings']) {
    for (const message of diagnostics[key]) result[key].push(message)
  }
}

async function pluginInvoke({hook,name,callback},args) {
  try {
    const response = await callback(...args)
    if (response == null) return
    const origin = hook + '() callback in plugin ' + JSON.stringify(name)
    if (!pluginObject(response)) throw new Error('Expected ' + origin + ' to return an object')
    const value = pluginFields(response,pluginReturns[hook],'from ' + origin)
    const errors = pluginMessages(value.errors,'errors',name,hook === 'onEnd')
    const warnings = pluginMessages(value.warnings,'warnings',name,hook === 'onEnd')
    if (hook === 'onLoad' || hook === 'onResolve') value.pluginName ||= name
    if (hook === 'onResolve') {
      if (value.suffix && !/^[?#]/.test(value.suffix)) {
        const text = 'Invalid path suffix ' + JSON.stringify(value.suffix) + ' returned from plugin (must start with "?" or "#")'
        errors.push({id:'',text,pluginName:name,location:null,notes:[],detail:undefined})
      } else if (!value.path && !value.external) {
        const key = ['namespace','suffix','pluginData','watchFiles','watchDirs'].find(key => value[key])
        if (key) warnings.push({id:'',pluginName:name,text:'Returning "' + key + '" doesn\'t do anything when "path" is empty',
          location:null,notes:[],detail:undefined})
      }
    }
    return {value,errors,warnings}
  } catch (error) {
    return {value:{pluginName:name},errors:[pluginException(name,error)],warnings:[]}
  }
}

async function setupPlugins(options,api,resolve) {
  const hooks = {onStart:[],onEnd:[],onDispose:[],onResolve:[],onLoad:[]}
  let ready = false, closing, badFilter
  function dispose() {
    // Mark the build inactive synchronously, before running user cleanup.
    return closing ??= Promise.resolve().then(async () => {
      const errors = []
      for (const {name,callback} of hooks.onDispose) {
        try { await callback() }
        catch (error) { errors.push(pluginException(name,error)) }
      }
      for (const list of Object.values(hooks)) list.length = 0
      if (errors.length) throw pluginFailure({errors,warnings:[]})
    })
  }
  function register(name,hook,opts,callback) {
    if (ready || closing) throw new Error('Cannot register ' + hook + '() after plugin setup')
    const entry = {name,hook,callback}
    if (hook === 'onResolve' || hook === 'onLoad') {
      const where = 'in ' + hook + '() call for plugin ' + JSON.stringify(name)
      const {filter,namespace} = pluginFields(opts,{filter:'regexp',namespace:'string'},where)
      if (!filter) throw new Error(hook + '() call is missing a filter')
      try { entry.filter = pluginFilter(filter,name,hook) }
      catch (error) { badFilter = error; throw error }
      entry.namespace = namespace
    }
    if (typeof callback !== 'function') throw new Error('Expected a function for ' + hook + '() callback')
    hooks[hook].push(entry)
  }
  async function resolvePath(name,path,opts) {
    if (closing) throw new Error('Cannot call "resolve" on an inactive build')
    if (typeof path !== 'string') throw new Error('The path to resolve must be a string')
    const args = pluginFields(opts,{pluginName:'string',importer:'string',namespace:'string',resolveDir:'string',
      kind:'string',pluginData:'any',with:'object'},'in resolve() call')
    if (args.kind === undefined) throw new Error('Must specify "kind" when calling "resolve"')
    if (!['entry-point','import-statement','require-call','dynamic-import','require-resolve','import-rule','composes-from','url-token'].includes(args.kind)) {
      throw new Error('Invalid kind: ' + JSON.stringify(args.kind))
    }
    if (args.with) {
      const attributes = Object.create(null)
      for (const [key,value] of Object.entries(args.with)) {
        if (typeof value !== 'string') throw new Error('key ' + JSON.stringify(key) + ' in object "with" must be a string')
        attributes[key] = value
      }
      args.with = attributes
    }
    return resolve(path,args,args.pluginName ?? name)
  }
  let activeName = ''
  try {
    const plugins = options.plugins === undefined ? [] : options.plugins
    if (!Array.isArray(plugins)) throw new Error('"plugins" must be an array')
    for (const [index,plugin] of [...plugins].entries()) {
      activeName = ''
      if (!pluginObject(plugin)) throw new Error('Plugin at index ' + index + ' must be an object')
      const name = plugin.name
      if (name !== undefined && typeof name !== 'string') throw new Error('"name" must be a string')
      if (!name) throw new Error('Plugin at index ' + index + ' is missing a name')
      activeName = name
      const setup = plugin.setup
      if (setup === undefined) throw new Error('Plugin is missing a setup function')
      if (typeof setup !== 'function') throw new Error('"setup" must be a function')
      for (const key in plugin) {
        if (key !== 'setup' && key !== 'name') throw new Error('Invalid option on plugin ' + JSON.stringify(name) + ': ' + JSON.stringify(key))
      }
      const build = {
        initialOptions:options, esbuild:api,
        resolve(path,opts={}) {
          if (!ready && !closing) throw new Error('Cannot call "resolve" before plugin setup has completed')
          return resolvePath(name,path,opts)
        },
        onStart:callback=>register(name,'onStart',null,callback),
        onEnd:callback=>register(name,'onEnd',null,callback),
        onDispose:callback=>register(name,'onDispose',null,callback),
        onResolve:(opts,callback)=>register(name,'onResolve',opts,callback),
        onLoad:(opts,callback)=>register(name,'onLoad',opts,callback),
      }
      const pending = setup(build)
      if (pending) await pending
    }
    ready = true
  } catch (error) {
    const errors = [pluginException(activeName,error)]
    try { await dispose() } catch (failure) { errors.push(...failure.errors) }
    if (error === badFilter && badFilter && errors.length === 1) throw error
    throw pluginFailure({errors,warnings:[]})
  }

  async function match(hook,args,result) {
    if (closing) throw new Error('Cannot run ' + hook + '() on an inactive build')
    for (const item of hooks[hook]) {
      if (item.namespace && item.namespace !== args.namespace || !item.filter.test(args.path)) continue
      const input = {path:args.path,namespace:args.namespace || '',pluginData:args.pluginData,with:{...args.with}}
      if (hook === 'onResolve') Object.assign(input,{importer:args.importer || '',resolveDir:args.resolveDir || '',kind:args.kind})
      else input.suffix = args.suffix || ''
      const response = await pluginInvoke(item,[input])
      if (response) {
        pluginAppend(result,response)
        return response.value
      }
    }
  }
  return {
    dispose,
    hasFileHooks:hooks.onResolve.length>0 || hooks.onLoad.length>0,
    onResolve:(args,result)=>match('onResolve',args,result),
    onLoad:(args,result)=>match('onLoad',args,result),
    async start(result) {
      if (closing) throw new Error('Cannot start an inactive build')
      const responses = await Promise.all(hooks.onStart.map(item=>pluginInvoke(item,[])))
      for (const response of responses) if (response) pluginAppend(result,response)
    },
    async end(result) {
      if (closing) throw new Error('Cannot end an inactive build')
      // Direct mutations are visible to following callbacks. Build failure
      // depends on original diagnostics plus returned and thrown errors.
      const reported = {errors:[...result.errors],warnings:[...result.warnings]}
      for (const item of hooks.onEnd) {
        const response = await pluginInvoke(item,[result])
        if (response) {
          pluginAppend(reported,response)
          pluginAppend(result,response)
        }
      }
      return reported
    },
  }
}


// JS owns the host callbacks and I/O. The native parser is the only
// source of dependency requests, including paths with escapes or newlines.
function projectSnapshot(options) {
  const copy = snapshotOptions(options)
  const settings=copy.tsconfigRaw?.compilerOptions
  if(pluginObject(settings?.paths)) settings.paths=Object.fromEntries(Object.entries(settings.paths)
    .map(([key,items])=>[key,Array.isArray(items)?[...items]:items]))
  if (copy.files) copy.files = Object.fromEntries(Object.entries(copy.files).map(([k,v])=>[k,snapshot(v)]))
  if (copy.stdin) copy.stdin = {...copy.stdin,contents:snapshot(copy.stdin.contents)}
  if (Array.isArray(copy.entryPoints)) copy.entryPoints = copy.entryPoints.map(x=>x && typeof x === 'object' ? {...x} : x)
  else if (copy.entryPoints && typeof copy.entryPoints === 'object') copy.entryPoints = {...copy.entryPoints}
  for (const key of ['plugins','inject','external','resolveExtensions','nodePaths','mainFields','conditions']) {
    if (Array.isArray(copy[key])) copy[key] = [...copy[key]]
  }
  for(const key of ['loader','outExtension','alias','banner','footer']) {
    if (pluginObject(copy[key])) copy[key]={...copy[key]}
  }
  return copy
}

const configName=name=>/(?:^|[\\/])[tj]sconfig\.json$/.test(name)

function projectRequired(o) {
  if(o.tsconfig!==undefined || o.absPaths!==undefined || o.legalComments!==undefined) return true
  if(o.bundle && o.stdin && (o.stdin.contents instanceof Uint8Array || /\/[/*]!|@license|@preserve/.test(o.stdin.contents))) return true
  if(o.files && o.tsconfigRaw!==undefined) {
    const config=rawConfig(o.tsconfigRaw,'Build')
    if(config.paths!==undefined || config.baseUrl!==undefined) return true
  }
  return o.preserveCSSSemantics!==undefined || renameOptions.some(k=>o[k]!==undefined) || o.pure!==undefined || o.ignoreAnnotations!==undefined || o.inject!==undefined || ['default','local-css','global-css','base64','dataurl','binary','empty'].includes(o.stdin?.loader) ||
    o.files && (o.bundle===true || Object.keys(o.files).some(name=>name.endsWith('.module.css') || configName(name))) ||
    Object.values(o.entryPoints??{}).some(item=>typeof (item?.in??item)==='string' && (item?.in??item).includes('*')) || ['splitting','entryNames','chunkNames','define','drop','dropLabels','alias','mainFields','conditions','packages','banner','footer','publicPath'].some(key=>o[key]!==undefined) ||
    o.logLevel!==undefined && !!o.stdin || o.write===true || o.metafile!==undefined || o.preserveSymlinks!==undefined || o.nodePaths!==undefined || o.outExtension!==undefined ||
    o.stdin && o.outfile!==undefined && !o.files || o.plugins !== undefined || o.absWorkingDir !== undefined || o.stdin?.resolveDir !== undefined ||
    (!o.files && !o.readFile && o.entryPoints !== undefined) || o.bundle === false && o.entryPoints !== undefined ||
    o.external !== undefined || o.platform !== undefined || o.loader !== undefined || o.outdir !== undefined && !o.files
}

function projectDecorate(code,banner,footer) {
  if(banner) {
    const first=code.startsWith('#!')?code.indexOf('\n')+1:0
    code=code.slice(0,first)+banner+'\n'+code.slice(first)
  }
  if(footer) code+=(code && !code.endsWith('\n')?'\n':'')+footer+'\n'
  return code
}

function projectShift(mappings,banner,code) {
  if(!banner) return mappings
  const start=code.startsWith('#!')?mappings.indexOf(';')+1:0
  return mappings.slice(0,start)+';'.repeat(banner.split(/\r\n?|\n|\u2028|\u2029/).length)+mappings.slice(start)
}

function projectMessage(text,pluginName='',detail) {
  return {id:'',pluginName,text,location:null,notes:[],detail}
}

function projectOutput(path,content) {
  const contents=typeof content==='string'?encoder.encode(content):new Uint8Array(content)
  const output={path,contents,hash:projectHash(contents),
    get text(){return new TextDecoder().decode(this.contents)}}
  // File and copy loaders pass bytes even when the asset has a JS suffix.
  // Preserve this distinction for the CLI without changing enumerable keys.
  if(typeof content!=='string') Object.defineProperty(output,'isAsset',{value:true})
  return output
}

const watchInterval=60,emptyReadRetries=4

// PKWARE APPNOTE 4.3.7, 4.3.12 and 4.3.16. Resolve members in memory.
// Names from the directory are never used for host file-system access.
function projectArchive(bytes) {
  const invalid=()=>{throw new Error('Invalid or unsupported ZIP archive')}
  if(!(bytes instanceof Uint8Array) || bytes.length>maxInput) invalid()
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const u16=i=>data.getUint16(i,true),u32=i=>data.getUint32(i,true)
  let end=bytes.length-22
  for(;end>=0 && end>=bytes.length-22-65535;end--){
    if(u32(end)===0x06054b50 && end+22+u16(end+20)===bytes.length) break
  }
  if(end<0 || end<bytes.length-22-65535 || u32(end+4)!==0 || u16(end+8)!==u16(end+10)) invalid()
  const base=u32(end+16),count=u16(end+10)
  if(base+u32(end+12)!==end || count*46>end-base) invalid()
  const names=new Map(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const spans=[]
  let next=base
  for(let n=0;n<count;n++){
    const p=next
    if(p+46>end || u32(p)!==0x02014b50 || u16(p+34)!==0) invalid()
    const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),packed=u32(p+20),size=u32(p+24)
    const len=u16(p+28),offset=u32(p+42)
    next=p+46+len+u16(p+30)+u16(p+32)
    if(next>end || !len || flags&~0x80e || method!==0 && method!==8 ||
        method===0 && packed!==size || offset+30>base || u32(offset)!==0x04034b50 ||
        u16(offset+6)!==flags || u16(offset+8)!==method || u16(offset+26)!==len ||
        (u16(p+38)&0xf000)===0xa000) invalid()
    if(!(flags&8) && (u32(offset+14)!==crc || u32(offset+18)!==packed || u32(offset+22)!==size)) invalid()
    const start=offset+30+len+u16(offset+28)
    if(start+packed>base) invalid()
    spans.push([offset,start+packed])
    for(let i=0;i<len;i++) if(bytes[p+46+i]!==bytes[offset+30+i]) invalid()
    let name
    try {name=decoder.decode(bytes.subarray(p+46,p+46+len))} catch {invalid()}
    if(names.has(name) || /[\\\0]|^[a-zA-Z]:/.test(name) ||
        name.replace(/\/$/,'').split('/').some(s=>!s || s==='.' || s==='..')) invalid()
    names.set(name,{start,packed,size,method,crc})
  }
  if(next!==end) invalid()
  spans.sort((a,b)=>a[0]-b[0])
  for(let i=1;i<spans.length;i++) if(spans[i-1][1]>spans[i][0]) invalid()
  const zlib=process.getBuiltinModule('node:zlib')
  return name=>{
    const item=names.get(name)
    if(!item) return
    const {start,packed,size,method,crc}=item
    if(size>maxInput) throw new Error('ZIP member exceeds 256 KiB')
    let value=bytes.subarray(start,start+packed)
    if(method===8) {
      try {value=zlib.inflateRawSync(value,{maxOutputLength:Math.max(1,size)})}
      catch {invalid()}
    }
    if(value.length!==size || zlib.crc32(value)!==crc) invalid()
    return value
  }
}

function projectSystem(o) {
  const node = typeof process !== 'undefined' && process.versions?.node && process.getBuiltinModule
  const path = node ? process.getBuiltinModule('node:path') : null
  const virtual = o.files !== undefined || o.readFile !== undefined || !path
  const fs = virtual ? null : process.getBuiltinModule('node:fs')
  const cwd = o.absWorkingDir ?? (virtual ? '/' : process.cwd())
  if (typeof cwd !== 'string' || !(path ? path.isAbsolute(cwd) : cwd.startsWith('/'))) fail('Build','The working directory '+JSON.stringify(cwd)+' is not an absolute path')
  const absolute = (name,dir=cwd) => path ? path.resolve(dir,name) : '/' + normalize(name.startsWith('/') ? name : dir+'/'+name)
  function relative(name,dir=cwd) {
    // Disk and UNC paths keep the host's native volume semantics.
    if(!virtual || path?.sep==='\\' && (/^[/\\]{2}/.test(name) || /^[/\\]{2}/.test(dir)))
      return path.relative(dir,name).split(path.sep).join('/')
    const windows=path?.sep==='\\'
    // A virtual cwd of "/" on Windows has an implicit drive. Resolve it
    // exactly as absolute() does before comparing it with a file key.
    const result=windows?relativePath(path.resolve(dir),path.resolve(name),true,path.resolve(cwd)):relativePath(dir,name)
    if(result===undefined) throw new Error('Cannot make paths relative across roots')
    return result==='.'?'':windows?result.replaceAll('\\','/'):result
  }
  const dirname = name => path ? path.dirname(name) : name.slice(0,name.lastIndexOf('/')) || '/'
  const cache = new Map()
  const inputs = new Set()
  const watched = new Map()
  function watch(file,dir=false) {
    if (!fs || watched.has(file)) return
    const signature = ()=>{
      try {
        if (dir) return JSON.stringify(fs.readdirSync(file).sort())
        const s = fs.statSync(file,{bigint:true})
        return s.dev+'-'+s.ino+'-'+s.mtimeNs+'-'+s.size+'-'+s.ctimeNs
      } catch {return null}
    }
    const start=signature()
    watched.set(file,()=>signature()!==start)
  }
  function watchPlugin(value) {
    for (const key of ['watchFiles','watchDirs']) {
      for (const file of value?.[key] ?? []) watch(absolute(file),key==='watchDirs')
    }
  }
  for (const [name,text] of Object.entries(o.files ?? {})) {
    const key = absolute(name)
    if (cache.has(key)) throw new Error('Duplicate module ' + key)
    cache.set(key,text)
  }
  // Two peer dependency sets may share a physical package. Use the
  // physical path for I/O only. Keep the virtual name for module identity.
  function physical(file) {
    if(!file.includes('__virtual__') && !file.includes('$$virtual')) return file
    const root=path?path.parse(file).root:'/'
    const names=file.slice(root.length).split(path?.sep??'/'),out=[]
    for(let i=0;i<names.length;i++) {
      const part=names[i]
      if((part==='__virtual__'||part==='$$virtual') && names[i+1] && /^\d+$/.test(names[i+2]??'')) {
        const depth=Number(names[i+2])
        if(depth>out.length) throw new Error('Invalid virtual package location')
        out.length-=depth
        i+=2
      } else out.push(part)
    }
    const actual=root+out.join(path?.sep??'/')
    if(virtual) {
      const rel=relative(actual)
      if(rel==='..'||rel.startsWith('../')||path?.isAbsolute(rel)) throw new Error('Path escapes virtual root')
    }
    return actual
  }
  const archives=new Map(),members=new Set()
  function has(file,linkedMap=false) {
    const resolved=physical(file)
    if(linkedMap && resolved!==file) throw new Error('Virtual map redirection')
    file=resolved
    if(cache.has(file)) return true
    if(node && file.includes('.zip'+path.sep)) {
      const marker='.zip'+path.sep
      for(let i=file.indexOf(marker);i>=0;i=file.indexOf(marker,i+marker.length)) {
        const container=file.slice(0,i+marker.length-1)
        if(outsideVirtualRoot(container) || container===cwd) continue
        if(!archives.has(container)) {
          if(linkedMap) continue
          // The container goes through the same provider, read boundary,
          // watch registration and output protection as any source file.
          if(!plain(container)) {
            archives.set(container,null)
            continue
          }
          archives.set(container,projectArchive(read(container)))
        }
        const lookup=archives.get(container)
        if(!lookup) continue
        const bytes=lookup(file.slice(i+marker.length).split(path.sep).join('/'))
        if(!bytes) return false
        cache.set(file,bytes)
        members.add(file)
        return true
      }
    }
    return plain(file)
  }
  function plain(file) {
    if (cache.has(file)) return true
    if (!fs) {
      const name = relative(file)
      if (name === '..' || name.startsWith('../')) throw new Error('Path escapes virtual root')
      const contents = o.readFile?.(name)
      if (contents === undefined) return false
      cache.set(file,snapshot(contents))
      return true
    }
    watch(file)
    return fs.statSync(file,{throwIfNoEntry:false})?.isFile() === true
  }
  let physicalRoot
  function identity(file) {
    if(o.preserveSymlinks && (!o.readFile || !Object.hasOwn(o.readFile,'caseIdentity'))) return file
    if(members.has(file) || physical(file)!==file) return file
    if(fs) {
      const real=fs.realpathSync(file)
      // Keep the caller's spelling of the working directory in paths
      // underneath it, even when the working directory is itself a link.
      if(physicalRoot===undefined) {
        try {physicalRoot=fs.realpathSync(cwd)} catch {physicalRoot=cwd}
      }
      if(physicalRoot===cwd) return real
      const name=path.relative(physicalRoot,real)
      return name==='..'||name.startsWith('..'+path.sep)||path.isAbsolute(name)?real:absolute(name)
    }
    // Virtual filenames are final unless the input provider has already
    // resolved a link or verified a case variant. Reuse the original bytes.
    const resolveName=o.preserveSymlinks?'caseIdentity':'realpath'
    if(!o.readFile || !Object.hasOwn(o.readFile,resolveName) || typeof o.readFile[resolveName]!=='function') return file
    const target=o.readFile[resolveName](relative(file))
    if(target===undefined) return file
    const real=absolute(target),name=relative(real)
    if(name==='..'||name.startsWith('../')||path?.isAbsolute(name)) throw new Error('Path escapes virtual root')
    if(!cache.has(real)) cache.set(real,cache.get(file))
    return real
  }
  const freshEmpty=new WeakSet()
  function read(file,refresh=false,linkedMap=false) {
    file=physical(file)
    if (!refresh && cache.has(file) && (!linkedMap || !fs || members.has(file))) return cache.get(file)
    watch(file)
    if (!fs) throw new Error('Missing module ' + file)
    const real = fs.realpathSync(file)
    if(linkedMap) {
      const rel=path.relative(fs.realpathSync(cwd),real)
      if(rel==='..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) throw new Error('Map escapes root')
    }
    const fd = fs.openSync(real,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const stat = fs.fstatSync(fd)
      const current = fs.statSync(file)
      if(linkedMap && (fs.realpathSync(file)!==real || fs.realpathSync(real)!==real)) throw new Error('Map changed during open')
      if (!stat.isFile() || stat.ino !== current.ino || stat.dev !== current.dev) throw new Error('Invalid input file')
      if (stat.size > maxInput) throw new Error('Input exceeds 256 KiB')
      inputs.add(real)
      const bytes = new Uint8Array(fs.readFileSync(fd))
      if (bytes.byteLength > maxInput) throw new Error('Input exceeds 256 KiB')
      if(!bytes.length && (stat.size || Date.now()-stat.ctimeMs<emptyReadRetries*watchInterval)) freshEmpty.add(bytes)
      cache.set(file,bytes)
      return bytes
    } finally {fs.closeSync(fd)}
  }
  function outputPath(file) {
    if (!fs || file==='<stdout>') throw new Error('Disk output requires an output path and a Node.js file build')
    const folder=dirname(file)
    for(let dir=folder;dirname(dir)!==dir;dir=dirname(dir)) {
      const stat=fs.lstatSync(dir,{throwIfNoEntry:false})
      if(stat?.isSymbolicLink()) throw new Error('Cannot write through a symlink directory')
      if(stat && !stat.isDirectory()) throw new Error('Invalid output directory')
    }
    const existing=fs.lstatSync(file,{throwIfNoEntry:false})
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('Invalid output path '+file)
    if (!o.allowOverwrite && inputs.has(existing?fs.realpathSync(file):file)) throw new Error('Refusing to overwrite input file '+JSON.stringify(relative(file)))
    return folder
  }
  function fingerprint(file) {
    const s=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false})
    if (s?.isFile()) return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':')
  }
  function removeStale(previous) {
    for(const [file,signature] of previous) {
      try {
        outputPath(file)
        if(!inputs.has(file) && signature && fingerprint(file)===signature) fs.unlinkSync(file)
      } catch { /* Leave changed, missing and inaccessible paths alone. */ }
    }
  }
  // Validate every destination before writing. Stage in the destination
  // directory, re-check the parent and preserve the old files for rollback.
  function commit(files) {
    const targets=files.map(file=>({file,dir:outputPath(file.path)}))
    const seen=new Set()
    let committed=false
    try {
      for (const t of targets) {
        fs.mkdirSync(t.dir,{recursive:true})
        outputPath(t.file.path)
        t.parent=fs.realpathSync(t.dir)
        t.dest=path.join(t.parent,path.basename(t.file.path))
        if (seen.has(t.dest)) throw new Error('Duplicate output path '+t.dest)
        seen.add(t.dest)
        t.temp=fs.mkdtempSync(path.join(t.parent,'.rattlebuild-'))
        fs.writeFileSync(path.join(t.temp,'new'),t.file.contents,{flag:'wx',mode:Object.hasOwn(t.file,'isExecutable')?0o777:0o666})
      }
      for (const t of targets) {
        if (t.parent !== fs.realpathSync(t.dir)) throw new Error('Output directory changed')
        outputPath(t.dest)
        if (fs.existsSync(t.dest)) {
          // Keep the published name readable while staging a rollback.
          // rename(new, dest) then replaces it in one filesystem operation.
          fs.linkSync(t.dest,path.join(t.temp,'old'))
          t.saved=true
        }
        fs.renameSync(path.join(t.temp,'new'),t.dest)
        t.installed=true
      }
      const written=new Map(targets.filter(t=>!inputs.has(t.dest)).map(t=>[t.dest,fingerprint(t.dest)]))
      committed=true
      return written
    } catch (error) {
      for (const t of targets.reverse()) {
        if (!t.installed) continue
        if (fs.realpathSync(t.dir)!==t.parent) continue
        if (t.saved) {
          fs.renameSync(path.join(t.temp,'old'),t.dest)
          t.saved=false
        } else fs.unlinkSync(t.dest)
      }
      throw error
    } finally {
      for(const t of targets) if(t.temp && (!t.installed || !t.saved || committed)) fs.rmSync(t.temp,{recursive:true,force:true})
    }
  }
  function outsideVirtualRoot(file) {
    if(!virtual || cache.has(file)) return false
    const name=relative(file)
    return name==='..'||name.startsWith('../')||path?.isAbsolute(name)
  }
  return {cwd,fs,path,virtual,absolute,relative,dirname,read,freshEmpty,has,identity,watch,watchPlugin,watched,inputs,commit,removeStale,outsideVirtualRoot}
}

function projectOptions(o) {
  checkLineLimit(o.lineLimit,'Build')
  checkAbsPaths(o.absPaths,'Build')
  if(![undefined,'none','inline','eof','external','linked'].includes(o.legalComments)) fail('Build','Invalid legalComments option')
  if((o.legalComments==='linked' || o.legalComments==='external') && !o.outfile && !o.outdir)
    fail('Build','Cannot use linked or external legal comments without an output path')
  const keys = ['absPaths','lineLimit','legalComments',...jsxKeys,...renameOptions,'pure','ignoreAnnotations','splitting','entryNames','chunkNames','define','drop','dropLabels','inject','plugins','files','readFile','stdin','entryPoints','write','bundle','treeShaking','format',
    'alias','conditions','mainFields','packages','banner','footer','publicPath','allowOverwrite','preserveSymlinks','nodePaths','outExtension','assetNames','globalName','loader','outdir','outfile','outbase','absWorkingDir','resolveExtensions','external','platform',
    ...logKeys,'target','supported','keepNames','charset','tsconfig','tsconfigRaw','minify','minifySyntax',
    'minifyWhitespace','sourcemap','sourcesContent','sourceRoot','metafile','sourcefile','preserveCSSSemantics','preserveFormatting']
  for (const key of Object.keys(o)) if (o[key]!==undefined && !keys.includes(key)) fail('Build','Invalid option in build() call: "'+key+'"')
  for (const key of ['splitting','allowOverwrite','preserveSymlinks','write','bundle','treeShaking','metafile','preserveCSSSemantics']) if (o[key]!==undefined && typeof o[key] !== 'boolean') fail('Build','Expected boolean '+key)
  if(o.tsconfig!==undefined) {
    if(typeof o.tsconfig!=='string' || !o.tsconfig || o.tsconfig.includes('\0')) fail('Build','Invalid tsconfig path')
    if(o.tsconfigRaw!==undefined) fail('Build','Cannot provide "tsconfig" as both a raw string and a path')
  }
  if(o.inject!==undefined && (!Array.isArray(o.inject) || o.inject.some(s=>typeof s!=='string' || !s || s.includes('\0')))) fail('Build','Invalid inject paths')
  if(o.splitting) {
    if(!o.outdir) fail('Build','Code splitting requires "outdir"')
    if(!(o.bundle??!!o.files)) fail('Build','Code splitting requires bundling')
    if(o.format!==undefined && o.format!=='esm') fail('Build','Code splitting requires the "esm" format')
  }
  for(const pattern of [o.chunkNames,o.entryNames]) {
    if(pattern!==undefined && (typeof pattern!=='string' || !pattern ||
      /^(?:\/|[a-z]:)/i.test(pattern) || /[\\\0-\x1f<>:"|?*]/.test(pattern) ||
      pattern.split('/').includes('..') || /[\[\]]/.test(pattern.replace(/\[(dir|name|hash|ext)\]/g,'')))) {
      fail('Build','Invalid output name template')
    }
  }
  if(o.outExtension!==undefined && (!pluginObject(o.outExtension) || Object.entries(o.outExtension).some(([key,value])=>
    !['.js','.css'].includes(key) || typeof value!=='string' || !/^\.[a-zA-Z0-9_.-]+$/.test(value)))) fail('Build','Invalid output extension')
  if(o.alias!==undefined && (!pluginObject(o.alias) || Object.entries(o.alias).some(([key,value])=>
    !key || key.startsWith('.') || /[\\:\0]/.test(key) || key.split('/').some(x=>!x||x==='.'||x==='..') ||
    !value || typeof value!=='string' || value.includes('\0')))) fail('Build','Invalid package alias')
  for(const name of ['conditions','mainFields']) if(o[name]!==undefined && !pluginTypes.strings[0](o[name])) fail('Build','Invalid '+name)
  for(const key of ['banner','footer']) {
    if(o[key]!==undefined && (!pluginObject(o[key]) || Object.entries(o[key]).some(([name,value])=>
      !['css','js'].includes(name) || typeof value!=='string'))) fail('Build','Invalid '+key)
  }
  if(o.packages!==undefined && !['bundle','external'].includes(o.packages)) fail('Build','Invalid packages option')
  if(o.publicPath!==undefined && typeof o.publicPath!=='string') fail('Build','Invalid public path')
  if(o.nodePaths!==undefined && (!Array.isArray(o.nodePaths)||o.nodePaths.some(x=>typeof x!=='string'))) fail('Build','Invalid node paths')
  if (o.sourcemap!==undefined && ![true,false,'linked','external','inline','both'].includes(o.sourcemap)) fail('Build','Invalid sourcemap option')
  if (o.outfile && o.outdir) fail('Build','Cannot use both "outfile" and "outdir"')
  if (o.platform && !['node','neutral','browser'].includes(o.platform)) fail('Build','Invalid platform')
  if (o.format && !['iife','esm','cjs'].includes(o.format)) fail('Build','Invalid format')
  if (o.external && (!Array.isArray(o.external) || o.external.some(x=>typeof x!=='string'))) fail('Build','Invalid external paths')
  for(const pattern of o.external??[]) {
    if(pattern.indexOf('*')!==pattern.lastIndexOf('*'))
      fail('Build','External path '+JSON.stringify(pattern)+' cannot have more than one "*" wildcard')
  }
  if (o.resolveExtensions && (!Array.isArray(o.resolveExtensions) || o.resolveExtensions.some(x=>typeof x!=='string'||!x.startsWith('.')||/[\\/\0]/.test(x)))) fail('Build','Invalid resolve extensions')
  if (o.stdin && typeof o.stdin!=='object') fail('Build','"stdin" must be an object')
  if (o.entryPoints!==undefined && (!o.entryPoints || typeof o.entryPoints!=='object')) fail('Build','"entryPoints" must be an array or an object')
  return o
}

function projectError(result,error) {
  if (error?.errors) {
    result.errors.push(...error.errors)
    if (error.warnings && error.warnings!==result.warnings) result.warnings.push(...error.warnings)
  } else result.errors.push(projectMessage(error?.message ?? String(error)))
}

function projectCheck(state) {
  if (state.canceled) throw new Error('The build was canceled')
}

// Keep built-in recognition independent of the machine running the compiler.
// Only rewrite names with a bare built-in spelling.
// An unknown or prefix-only name must never become a user package by accident.
const nodeBuiltins=new Set((
  '_http_agent _http_client _http_common _http_incoming _http_outgoing _http_server '+
  '_stream_duplex _stream_passthrough _stream_readable _stream_transform _stream_wrap _stream_writable '+
  '_tls_common _tls_wrap assert assert/strict async_hooks buffer child_process cluster console constants '+
  'crypto dgram diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https '+
  'inspector inspector/promises module net os path path/posix path/win32 perf_hooks process punycode querystring '+
  'readline readline/promises repl stream stream/consumers stream/promises stream/web string_decoder sys timers '+
  'timers/promises tls trace_events tty url util util/types v8 vm wasi worker_threads zlib'
).split(' '))

function projectBuiltin(env,ref,kind) {
  if(env.options.platform!=='node' || !ref.external || ref.namespace) return ref
  const path=ref.path, prefixed=path.startsWith('node:')
  const bare=prefixed?path.slice(5):path
  if(!nodeBuiltins.has(bare)) return ref
  if(prefixed) {
    // This also initializes the frame for build.resolve() in plugins.
    void env.features
    const esm=env.format==='esm' && (kind==='import-statement' ||
      kind==='dynamic-import' && !(env.frame.extra&1<<26))
    if(esm?env.frame.stripNodeImport:env.frame.stripNodeRequire) ref.path=bare
  }
  ref.sideEffects=false
  return ref
}

// Keep each stage independent. A package rule expands to its subpaths,
// while a file rule can also match an absolute path after resolution.
function projectExternals(sys,o,settings) {
  function matcher(rules) {
    const exact=new Set(rules?.Exact)
    const patterns=(rules?.Patterns??[]).map(({Prefix='',Suffix=''})=>[Prefix,Suffix])
    function add(name,packagePath) {
      const i=name.indexOf('*')
      if(i>=0) patterns.push([name.slice(0,i),name.slice(i+1)])
      else {
        exact.add(name)
        if(packagePath) patterns.push([name+'/',''])
      }
    }
    function matches(name) {
      return exact.has(name) || patterns.some(([start,end])=>
        name.length>=start.length+end.length && name.startsWith(start) && name.endsWith(end))
    }
    return {add,matches}
  }
  const before=matcher(settings?.PreResolve),after=matcher(settings?.PostResolve)
  for(const name of o.external??[]) {
    const file=/^(?:\.{1,2}(?:\/|$)|\/)/.test(name) ||
      sys.path?.sep==='\\' && /^(?:\.{1,2}\\|\\|[a-z]:[\\/])/i.test(name)
    before.add(name,!file)
    if(file) {
      const path=sys.absolute(name)
      // Normalization can remove a component containing the wildcard.
      if(!name.includes('*') || path.includes('*')) after.add(path,false)
    }
  }
  return {
    external:name=>o.platform==='node' && (name.startsWith('node:') || nodeBuiltins.has(name)) || before.matches(name),
    fileExternal:(path,kind)=>kind!=='entry-point' && kind!=='require-config' && after.matches(path)
  }
}

// Every rebuild has fresh caches. A base file can be shared by multiple
// projects, so expand configDir separately for each derived configuration.
function projectConfigs(sys,o,result,raw,parent,isPath,packageConfig) {
  const {absolute,relative,dirname,has,read,cwd}=sys
  const configs=new Map(),directories=new Map()
  const forced=o.tsconfig && absolute(o.tsconfig)
  const inline=o.tsconfigRaw!==undefined
  // A plain files map declares the files available for auto-discovery.
  // Keep its optional, on-demand module callback free of unrelated probes.
  const discover=!o.files || o.readFile?.readDir || Object.keys(o.files).some(configName)
  function warn(text,location=null) {
    const level=o.logOverride?.['tsconfig.json']??'warning'
    if(level==='warning' || level==='error') {
      const list=level==='warning'?result.warnings:result.errors
      list.push({...projectMessage(text),id:'tsconfig.json',location})
    }
  }
  function template(path,root) {
    return path.startsWith('${configDir}')?absolute('./'+path.slice(12),root):path
  }
  function valid(path) {
    if(typeof path!=='string' || path.includes('\0')) return false
    if(path.indexOf('*')===path.lastIndexOf('*')) return true
    warn('Invalid pattern '+JSON.stringify(path)+', must have at most one "*" character')
    return false
  }
  function prepare(settings,root) {
    const {baseUrl,paths,pathsDir}=settings
    const exact=new Map(),patterns=[]
    for(const [key,items] of Object.entries(paths??{})) {
      if(!valid(key)) continue
      if(!Array.isArray(items)) {
        warn('Substitutions for pattern '+JSON.stringify(key)+' should be an array')
        continue
      }
      const targets=[]
      for(const [index,item] of items.entries()) if(valid(item)) {
        const target=template(item,root)
        if(!baseUrl && !isPath(target)) {
          warn('Non-relative path '+JSON.stringify(target)+' is not allowed when "baseUrl" is not set (did you forget a leading "./"?)',
            settings.pathLocations?.get(key)?.[index])
        } else targets.push(target)
      }
      if(!targets.length) continue
      const i=key.indexOf('*')
      if(i<0) exact.set(key,targets)
      else patterns.push({prefix:key.slice(0,i),suffix:key.slice(i+1),targets})
    }
    patterns.sort((a,b)=>b.prefix.length-a.prefix.length || b.suffix.length-a.suffix.length)
    function* candidates(name) {
      let targets=exact.get(name),capture
      if(!targets) for(const pattern of patterns) {
        const {prefix,suffix}=pattern
        if(name.length>=prefix.length+suffix.length && name.startsWith(prefix) && name.endsWith(suffix)) {
          targets=pattern.targets
          capture=name.slice(prefix.length,name.length-suffix.length)
          break
        }
      }
      for(const path of targets??[]) {
        const target=capture===undefined?path:path.replace('*',()=>capture)
        if(!/\.d\.ts$/i.test(target)) yield absolute(target,baseUrl??pathsDir)
      }
      if(baseUrl && !isPath(name)) yield absolute(name,baseUrl)
    }
    const option=settings.options.alwaysStrict==null?'strict':'alwaysStrict'
    const location=settings[option]
    const strictNote=settings.options[option]===true && location?
      {text:"TypeScript's "+JSON.stringify(option)+" setting was enabled here:",location}:undefined
    return {compilerOptions:settings.options,candidates,strictNote}
  }
  function load(file) {
    if(configs.has(file)) return configs.get(file)
    const root=file?dirname(file):cwd,stack=new Set(),merged=new Map()
    function extend(path) {
      if(merged.has(path)) return merged.get(path)
      if(stack.size>=64 || merged.size>=1024) throw new Error('TypeScript configuration inheritance limit exceeded')
      stack.add(path)
      const dir=path?dirname(path):cwd
      let options=raw,bases=[]
      const spans={file:path && (o.absPaths?.includes('log')?path:relative(path))}
      if(path) {
        const bytes=read(path)
        try {
          const data=jsonConfig(typeof bytes==='string'?bytes:new TextDecoder('utf8',{fatal:true}).decode(bytes),'Build',spans)
          options=rawConfig(data,'Build')
          bases=Array.isArray(data.extends)?data.extends:[data.extends]
        } catch {throw new Error('Invalid TypeScript configuration in '+relative(path))}
      }
      if(spans.misplaced) warn('Expected the '+JSON.stringify(spans.misplaced.name)+
        ' option to be nested inside a "compilerOptions" object',spans.misplaced.location)
      const settings={options:Object.create(null)}
      for(const [index,name] of bases.entries()) {
        if(typeof name!=='string' || !name || name.includes('\0')) continue
        let base
        if(isPath(name)) {
          const full=absolute(name==='.'||name==='..'?name+'/tsconfig.json':name,dir)
          if(has(full)) base=full
          else if(!full.endsWith('.json') && has(full+'.json')) base=full+'.json'
          else if(full.endsWith('.json') && (sys.fs
            ? sys.fs.statSync(full,{throwIfNoEntry:false})?.isDirectory()
            : o.readFile && Object.hasOwn(o.readFile,'isDirectory') && typeof o.readFile.isDirectory==='function' &&
              o.readFile.isDirectory(relative(full)))) {
            const label=o.absPaths?.includes('log')?full:relative(full)
            const error=projectMessage('Cannot read file '+JSON.stringify(label)+': is a directory')
            error.location=spans.bases?.[index]??null
            result.errors.push(error)
            continue
          }
        } else base=packageConfig(name,dir)
        if(!base) {
          if(!projectDependency(dir)) warn('Cannot find base config file '+JSON.stringify(name),spans.bases?.[index])
          continue
        }
        base=sys.identity(base)
        if(stack.has(base)) {
          warn('Base config file '+JSON.stringify(name)+' forms cycle',spans.bases?.[index])
          continue
        }
        const {options:inherited,...locations}=extend(base)
        Object.assign(settings,locations)
        Object.assign(settings.options,inherited)
      }
      if(path && typeof options.target==='string' && !/^es(?:3|5|6|201[5-9]|202[0-5]|next)$/i.test(options.target)) {
        if(!projectDependency(dir)) warn('Unrecognized target environment '+JSON.stringify(options.target),spans.target)
        delete options.target
      }
      for(const key of ['alwaysStrict','strict']) if(Object.hasOwn(options,key)) settings[key]=spans[key]
      if(typeof options.baseUrl==='string') settings.baseUrl=absolute(template(options.baseUrl,root),dir)
      if(pluginObject(options.paths)) {
        settings.paths=options.paths
        settings.pathsDir=dir
        settings.pathLocations=spans.paths
      }
      Object.assign(settings.options,options)
      stack.delete(path)
      merged.set(path,settings)
      return settings
    }
    const config=prepare(extend(file),root)
    configs.set(file,config)
    return config
  }
  function configFor(dir) {
    if(dir && projectDependency(dir)) return
    if(inline) return load('')
    if(forced) {
      if(!configs.has(forced) && !has(forced)) throw new Error('Cannot find tsconfig file '+JSON.stringify(relative(forced)))
      return load(forced)
    }
    if(!dir || !discover) return
    const pending=[]
    let config
    outer: for(let base=dir;base;base=parent(base)) {
      if(directories.has(base)) {config=directories.get(base);break}
      pending.push(base)
      for(const name of ['tsconfig.json','jsconfig.json']) {
        const path=absolute(name,base)
        if(has(path)) {config=load(path);break outer}
      }
    }
    for(const base of pending) directories.set(base,config)
    return config
  }
  return configFor
}

const projectDependency=dir=>/(?:^|[\\/])node_modules(?:[\\/]|$)/.test(dir)

// Use one PnP registry for the build. Rebuilds must rediscover it, including
// when a previous build had no manifest or its contents were invalid.
function projectPnP(sys,parent,module,o) {
  const {cwd,absolute,relative,has,read,virtual}=sys
  let loaded=false,lookup
  function discover() {
    // As for tsconfig discovery, a virtual file list defines the
    // discoverable metadata. Avoid probing a module-only callback.
    const names=['.pnp.data.json','.pnp.cjs','.pnp.js']
    if(o.files && !o.readFile?.readDir && !Object.keys(o.files).some(path=>names.includes(path.split(/[\\/]/).pop()))) return
    for(let dir=cwd;dir;dir=parent(dir)) {
      const file=names.map(name=>absolute(name,dir)).find(file=>has(file))
      if(!file) continue
      const bytes=read(file)
      try {
        if((typeof bytes==='string'?encoder.encode(bytes).length:bytes.byteLength)>maxInput) throw new Error()
        const text=typeof bytes==='string'?bytes:new TextDecoder('utf8',{fatal:true}).decode(bytes)
        let json=text.replace(/^\uFEFF/,'')
        if(!file.endsWith('.json')) {
          const input=encoder.encode(' '+json)
          input[0]=251
          json=run(module,input)
          if(!json) continue
        }
        const data=JSON.parse(json)
        const registry=new Map(),locations=new Map()
        const pool=new Map(data.fallbackPool),excluded=new Map(data.fallbackExclusionList)
        for(const [name,records] of data.packageRegistryData) {
          const packages=new Map()
          registry.set(name,packages)
          for(const [ref,entry] of records) {
            const loc=entry.packageLocation
            if(typeof loc!=='string' || !loc || /^(?:\/|[a-z]:)|[\\\0]/i.test(loc)) throw new Error()
            const root=absolute(loc,dir)
            if(virtual && /^(?:\.\.(?:\/|$)|[a-z]:|\/)/i.test(relative(root))) throw new Error()
            const pkg={name,ref,root,deps:new Map(entry.packageDependencies)}
            packages.set(ref,pkg)
            if(entry.discardFromLookup!==true) locations.set(root,pkg)
          }
        }
        const top=registry.get(null)?.get(null)
        return (name,issuer)=>{
          let owner
          for(let base=issuer;base;base=parent(base)) {
            owner=locations.get(base)
            if(owner) break
          }
          if(!owner) return
          let key=owner.deps.get(name)
          if(key==null && data.enableTopLevelFallback===true && !excluded.get(owner.name)?.includes(owner.ref))
            key=top?.deps.get(name)??pool.get(name)
          if(Array.isArray(key)) [name,key]=key
          if(typeof key!=='string') return null
          return registry.get(name)?.get(key)?.root??null
        }
      } catch {throw new Error('Invalid '+relative(file))}
    }
  }
  return (name,dir)=>{
    if(!loaded) {lookup=discover();loaded=true}
    return lookup?.(name,dir)
  }
}

// Each build owns a manifest cache so a rebuild sees new package fields.
// All package candidates go through the same disk or virtual input hooks.
function projectLogList(result,level) {
  return level==='warning'?result.warnings:level==='error'?result.errors:level==='debug'?result.debugMessages:undefined
}

function projectPackages(sys,o,result,raw,module,settings,internal=false) {
  const {external,fileExternal}=projectExternals(sys,o,settings)
  const {cwd,absolute,relative,dirname,has,read,virtual}=sys
  const platform=o.platform??'browser'
  const browser=platform==='browser'
  const fields=o.mainFields ?? (browser?['browser','module','main']:platform==='node'?['main','module']:[])
  const aliases=Object.keys(o.alias??{}).sort((a,b)=>b.length-a.length)
  const packages=new Map(),nearest=new Map()
  const isPath=name=>/^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[a-z]:[\\/])/i.test(name)
  function parent(dir) {
    if (dir===dirname(dir) || virtual && dir===cwd) return ''
    return dirname(dir)
  }
  const pnp=projectPnP(sys,parent,module,o)
  function manifest(dir) {
    if(packages.has(dir)) return packages.get(dir)
    const file=absolute('package.json',dir)
    let info
    if(has(file)) {
      const bytes=read(file)
      const json=typeof bytes==='string'?bytes:new TextDecoder('utf8',{fatal:true}).decode(bytes)
      if(json.length>maxInput) throw new Error('Package metadata exceeds 256 KiB')
      let data
      try { data=JSON.parse(json.replace(/^\uFEFF/,'')) }
      catch {
        // Reuse strict JSON diagnostics on the already-read bytes. A
        // malformed manifest must never fall back to the JSONC reader.
        const input=inputFor(json.replace(/^\uFEFF/,''),'json',false,false)
        input[0]=127
        run(module,input,[],show(file))
        throw new Error('Invalid package.json in '+relative(dir))
      }
      if(!pluginObject(data)) throw new Error('Expected package.json to contain an object')
      // Scan each validated manifest once, without a second filesystem
      // lookup. Resolve using the last value as prescribed by JSON.parse.
      const level=o.logOverride?.['duplicate-object-key']??'warning'
      if(!projectDependency(file) && (level==='warning' || level==='error') && json.includes(',')) {
        const input=inputFor(json,'json',false,false)
        input[0]=253
        run(module,input,result[level==='warning'?'warnings':'errors'],show(file))
      }
      info={data,dir,json,file}
      if(Object.hasOwn(data,'exports')) packageConditions(info,data.exports)
      if(Object.hasOwn(data,'imports')) packageConditions(info,data.imports)
      if(Object.hasOwn(data,'type') && data.type!=='module' && data.type!=='commonjs') {
        if(typeof data.type!=='string') packageWarning(info,data,'type','The value for "type" must be a string')
        else {
          const declaration=data.type.endsWith('.d.ts')
          if(!declaration || !projectDependency(file)) {
            const note=declaration?packageNote(info,data,'type','TypeScript type declarations use the "types" field, not the "type" field:',true):
              {location:null,text:'The "type" field must be set to either "commonjs" or "module".'}
            if(note.location) note.location.suggestion='"types"'
            packageWarning(info,data,'type',quote(data.type)+' is not a valid value for the "type" field',[note])
          }
        }
      }
    }
    packages.set(dir,info)
    return info
  }
  const show=file=>o.absPaths?.includes('log')?file:relative(file)
  const quote=JSON.stringify
  const list=values=>values.map(x=>quote(x)).join(', ')
  // Index tokens in the already validated manifest on the first diagnostic.
  // Keep the object and property identity so repeated strings and escaped
  // keys point to the selected value. Offsets in the API are UTF-8 bytes.
  function packagePoint(pkg,owner,key,property=false) {
    if(!pkg.points) {
      const stack=[],points=new WeakMap()
      const location=sourceLocations(encoder.encode(pkg.json),show(pkg.file))
      let previous=0,offset=0
      for(const {0:token,index} of pkg.json.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]|true|false|null|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g)) {
        if(token==='}' || token===']') {stack.pop();continue}
        const frame=stack.at(-1)
        let value=pkg.data
        if(frame) {
          offset+=encoder.encode(pkg.json.slice(previous,index)).length
          previous=index
          const span=[offset,encoder.encode(token).length]
          if(!frame.array && frame.key===undefined) {
            frame.key=JSON.parse(token)
            frame.span=span
            frame.keyText=token
            continue
          }
          const name=frame.array?frame.slot++:frame.key
          value=frame.value && Object.hasOwn(frame.value,name)?frame.value[name]:undefined
          frame.entries.set(name,{property:frame.span,value:span,keyText:frame.keyText})
          frame.key=undefined
        }
        if(token==='{' || token==='[') {
          const entries=new Map()
          if(value && typeof value==='object') points.set(value,entries)
          stack.push({array:token==='[',slot:0,value,entries})
        }
      }
      pkg.keyText=(owner,key)=>points.get(owner)?.get(key)?.keyText??JSON.stringify(key)
      pkg.points=(owner,key,property)=>{
        const pair=points.get(owner)?.get(key)
        const span=property?pair?.property:pair?.value
        return span?location(...span):null
      }
    }
    return pkg.points(owner,key,property)
  }
  function packageNote(pkg,owner,key,text,property=false) {
    return {text,location:packagePoint(pkg,owner,key,property)}
  }
  // Node PACKAGE_TARGET_RESOLVE examines conditions in insertion order.
  // A final default following import and require is conventional. Mention it
  // only if another key is also unreachable, as esbuild does.
  function packageConditions(pkg,tree) {
    const level=o.logOverride?.['package.json']??(projectDependency(pkg.file)?'debug':'warning')
    const list=projectLogList(result,level)
    if(!list) return
    const stack=[tree]
    while(stack.length) {
      const obj=stack.pop()
      if(!obj || typeof obj!=='object') continue
      const keys=Object.keys(obj)
      for(let i=keys.length-1;i>=0;i--) if(typeof obj[keys[i]]==='object') stack.push(obj[keys[i]])
      if(Array.isArray(obj)) continue
      let fallback=false,imports=false,requires=false
      const dead=[]
      for(const key of keys) {
        if(fallback || imports && requires) dead.push(key)
        else if(key==='default') fallback=true
        else if(key==='import') imports=true
        else if(key==='require') requires=true
      }
      if(!dead.some(key=>key!=='default')) continue
      const notes=fallback?
        [packageNote(pkg,obj,'default','The "default" condition comes earlier and will always be chosen:',true)]:
        [packageNote(pkg,obj,'import','The "import" condition comes earlier and will be used for all "import" statements:',true),
         packageNote(pkg,obj,'require','The "require" condition comes earlier and will be used for all "require" calls:',true)]
      const plural=dead.length>1
      const names=dead.map(key=>pkg.keyText(obj,key)).join(' and ')
      const text='The '+(plural?'conditions ':'condition ')+names+' here will never be used as '+
        (plural?'they come':'it comes')+' after '+(fallback?'"default"':'both "import" and "require"')
      list.push({...projectMessage(text),id:'package.json',location:packagePoint(pkg,obj,dead[0],true),notes})
    }
  }
  function packageWarning(pkg,owner,key,text,notes=[]) {
    const id='package.json',level=o.logOverride?.[id]??'warning'
    if(level!=='warning' && level!=='error') return
    const location=packagePoint(pkg,owner,key)
    const label=location?.line+':'+location?.column
    const warned=pkg.warned??=new Set()
    if(warned.has(label)) return
    warned.add(label)
    result[level==='warning'?'warnings':'errors'].push({...projectMessage(text),id,location,notes})
  }
  // Suggestions must not read files the actual resolver never requested.
  // Only use file names already provided as part of this build.
  let supplied,folders
  function knownFile(path) {
    if(!supplied) {
      supplied=new Set()
      folders=new Set()
      for(const name of Object.keys(o.files??{})) {
        const file=absolute(name)
        supplied.add(file)
        for(let dir=dirname(file);dir && !folders.has(dir);dir=parent(dir)) folders.add(dir)
      }
    }
    return supplied.has(path)
  }
  function mainFailure(pkg,failure) {
    if(!failure || fields.some(key=>typeof pkg.data[key]==='string')) return
    const key=['main','module'].find(key=>typeof pkg.data[key]==='string')
    if(key) failure.failureNotes=[packageNote(pkg,pkg.data,key,'The '+quote(key)+' field here was ignored'+
      (!fields.length && platform==='neutral'?'. Main fields must be configured explicitly when using the "neutral" platform.':
        ' because the list of main fields to use is currently set to ['+list(fields)+'].'),true)]
  }
  function scope(dir) {
    if(nearest.has(dir)) return nearest.get(dir)
    let info
    for(let base=dir;base && !/(?:^|[\\/])node_modules$/.test(base);base=parent(base)) {
      info=manifest(base)
      if(info) break
    }
    nearest.set(dir,info)
    return info
  }
  // Published packages often ship JS alongside the TS sources. Move
  // TS immediately after the last JS extension, ahead of later assets.
  const order=o.resolveExtensions??extensions
  const loaders=order.map(ext=>projectLoader(o,ext))
  const split=loaders.findLastIndex(loader=>loader==='js'||loader==='jsx')+1
  const ts=i=>['ts','tsx',tsModuleLoader].includes(loaders[i])
  const dependencyOrder=split?[...order.filter((_,i)=>i<split && !ts(i)),
    ...order.filter((_,i)=>ts(i)),...order.filter((_,i)=>i>=split && !ts(i))]:order
  function asFile(file,exact=false,kind) {
    if(has(file)) return file
    const ext=/\.(?:[cm]?js|jsx)$/.exec(file)
    if(ext) {
      const before=file.slice(0,-ext[0].length)
      const replacements=ext[0]==='.mjs'?['.mts']:ext[0]==='.cjs'?['.cts']:['.ts','.tsx']
      for(const suffix of replacements) if(has(before+suffix)) return before+suffix
    }
    const css=kind==='import-rule' || kind==='composes-from'
    if(!exact) for(const ext of !css && projectDependency(file)?dependencyOrder:order) {
      // Skip known non-stylesheets. Unknown extensions must reach the
      // loader diagnostic instead of silently selecting a later file.
      const loader=css && projectLoader(o,file+ext)
      if(loader && !['css','local-css','global-css'].includes(loader)) continue
      if(has(file+ext)) return file+ext
    }
  }
  function insidePackage(path,root) {
    const rel=relative(path,root)
    return rel && rel!=='..' && !rel.startsWith('../') && !isPath(rel)
  }
  function asPath(file,kind,depth,boundary,skip,packageRoot,directory=false) {
    // "exports" and "imports" targets have already been selected. Keep
    // their exact lookup and package boundary independent of "browser".
    function map(path,dir) {
      if(!browser || boundary) return
      const owner=browserScope(dir)
      if(!owner || owner===skip || !insidePackage(path,owner.dir)) return
      return browserMap(owner,relative(path,owner.dir),kind,depth)
    }
    const mapped=map(file,packageRoot??dirname(file))
    if(mapped) return mapped
    // A directory mapping may resolve to the package root itself.
    // In that case adding an extension would probe a sibling package.
    const direct=directory || file===boundary?undefined:asFile(file,false,kind)
    if(direct) return finish(direct,kind)
    const pkg=manifest(file)
    const index=absolute('index',file)
    function loadIndex() {
      return map(index,file) || finish(asFile(index,false,kind),kind)
    }
    function loadField(value) {
      if(typeof value!=='string'||!value) return
      const base=absolute(value,file)
      if(boundary && !insidePackage(base,boundary)) throw new Error('Invalid package target in '+relative(file))
      const target=map(base,file)
      if(target) return target
      return finish(asFile(base,false,kind) || asFile(absolute('index',base),false,kind),kind)
    }
    if(pkg) for(const key of fields) {
      const target=loadField(pkg.data[key])
      if(!target) continue
      // Only automatic main-field selection can switch an import to
      // the CommonJS entry. Explicit export conditions are authoritative.
      if(!o.mainFields && !boundary && key==='module' && !target.external && !target.disabled &&
          (kind==='require-call' || kind==='import-statement' || kind==='dynamic-import')) {
        const main=typeof pkg.data.main==='string'?loadField(pkg.data.main):loadIndex()
        if(main && kind==='require-call') return main
        if(main && !main.external && main.path!==target.path) return {...target,secondary:main}
      }
      return target
    }
    return loadIndex()
  }
  function packageKey(table,key,imports) {
    if((!key.endsWith('/') || imports && key==='#/') && !key.includes('*') && Object.hasOwn(table,key))
      return {name:key,folder:false}
    let best=-1,match
    for(const name of Object.keys(table)) {
      // Prefer the longest prefix, then the longer key (a wildcard wins
      // over a directory with the same prefix).
      const star=name.indexOf('*')
      const base=star<0?name.length:star
      if(star<0 ? !name.endsWith('/') || !key.startsWith(name) :
        star!==name.lastIndexOf('*') || star+1<name.length && key.length<name.length ||
        !key.startsWith(name.slice(0,star)) || !key.endsWith(name.slice(star+1))) continue
      if(base<best || base===best && name.length<=match.name.length) continue
      best=base
      match={name,folder:star<0,pattern:star<0?key.slice(base):key.slice(base,key.length-name.length+base+1)}
    }
    return match
  }
  // A private file can have a public alias. Inspect explicit input names
  // only and check precedence again before suggesting a wildcard spelling.
  function exportAlias(pkg,packageName,key,conditions,notes) {
    const table=pkg.data.exports
    if(!o.files || !pluginObject(table) || !key.startsWith('./') || /[?#%*\\]/.test(key)) return
    const base=absolute(key,pkg.dir)
    if(!insidePackage(base,pkg.dir)) return
    const suffix=['',...order].find(ext=>knownFile(base+ext))
    if(suffix===undefined) return
    const file=key+suffix
    for(const name of Object.keys(table)) {
      if(!name.startsWith('./') && name!=='.') continue
      let owner=table,slot=name
      for(let depth=0;depth<32 && pluginObject(owner[slot]);depth++) {
        owner=owner[slot]
        slot=Object.keys(owner).find(k=>conditions.has(k))
        if(slot===undefined) break
      }
      if(slot===undefined) continue
      const value=owner[slot]
      if(typeof value!=='string' || !value.startsWith('./')) continue
      let alias=name
      const star=value.indexOf('*')
      if(star>=0 && star===value.lastIndexOf('*') && name.includes('*') &&
          file.length>=value.length && file.startsWith(value.slice(0,star)) && file.endsWith(value.slice(star+1))) {
        const part=file.slice(star,file.length-value.length+star+1)
        alias=name.replace('*',()=>part)
      } else if(name.endsWith('/') && value.endsWith('/') && file.startsWith(value)) alias+=file.slice(value.length)
      else if(value!==file || name.includes('*')) continue
      if(/[?#%*\\]/.test(alias) || alias.slice(2).split('/').some(x=>x==='.'||x==='..'||x.toLowerCase()==='node_modules') ||
          packageKey(table,alias,false)?.name!==name) return
      notes.push(packageNote(pkg,owner,slot,'The file '+quote(file)+' is exported at path '+quote(alias)+':'))
      notes.push({atImport:true,text:'Import from '+quote(packageName+alias.slice(1))+' to get the file '+quote(show(base+suffix))+':'})
      return
    }
  }
  function packageTarget(pkg,table,key,kind,imports,depth,failure,packageName) {
    const field=imports?'imports':'exports'
    let owner=pkg.data,slot=field,reason,unmatched
    const note=text=>packageNote(pkg,owner,slot,text)
    function failed(text) {
      if(failure) failure.failureNotes=[note(text)]
    }
    const conditions=new Set(['default',kind.startsWith('require')?'require':'import',...o.conditions??[]])
    if(platform!=='neutral') conditions.add(platform)
    // The public API adds the implicit module condition. The internal
    // bundler uses the supplied conditions without this API default.
    if(!internal && !o.conditions && platform!=='neutral') conditions.add('module')
    let pattern,folder=false
    const subpaths=imports || pluginObject(table) && Object.keys(table).some(x=>x.startsWith('.'))
    if(subpaths) {
      if(!pluginObject(table)) {
        if(table!==undefined && failure) {
          packageWarning(pkg,owner,slot,'The value for "imports" must be an object')
          failed('The package configuration has an invalid value here:')
        }
        return
      }
      if(!imports && Object.keys(table).some(x=>!x.startsWith('.'))) throw new Error('Invalid mixed package exports')
      const match=packageKey(table,key,imports)
      if(match) {
        owner=table
        slot=match.name
        pattern=match.pattern
        folder=match.folder
        table=table[slot]
      } else table=undefined
    } else if(key!=='.') table=undefined
    if(table===undefined) {
      if(imports) failed('The package import '+quote(key)+' is not defined in this "imports" map:')
      else if(failure) {
        failed('The path '+quote(key)+' is not exported by package '+quote(packageName)+':')
        exportAlias(pkg,packageName,key,conditions,failure.failureNotes)
      }
      return
    }
    // Validate after substitution but before resolving a file or probing
    // the nested package.json. Never normalize forbidden segments away.
    function decodePath(path) {
      if(/%2f|%5c|\\/i.test(path)) return
      let decoded
      try {decoded=decodeURIComponent(path)}catch{return}
      if(decoded.includes('\0') || decoded.split('/').some(x=>!x || x==='..'||x==='.'||x.toLowerCase()==='node_modules')) return
      return decoded
    }
    // An invalid matching directory target must block later conditions.
    // Arrays may explicitly recover with another target.
    const invalid=folder?null:undefined
    function select(value,level,container,index) {
      owner=container
      slot=index
      reason=unmatched=undefined
      if(level>=32) throw new Error('Package target nesting limit exceeded')
      if(value===null) return null
      if(typeof value==='string') {
        if(folder && pattern && !value.endsWith('/')) {
          if(!failure) throw new Error('Invalid package target for directory mapping')
          return {invalid:'The module specifier '+quote(value)+' is invalid because it doesn\'t end in "/":'}
        }
        const target=folder?value+pattern:pattern===undefined?value:value.replaceAll('*',()=>pattern)
        if(!target.startsWith('./')) {
          if(imports && !isPath(target) && target && (!folder || decodePath(target))) return {name:target}
          reason='The package target '+quote(target)+' is invalid because it doesn\'t start with "./":'
          return invalid
        }
        if(folder && target==='./') return {path:pkg.dir}
        const decoded=decodePath(folder && target.endsWith('/')?target.slice(2,-1):target.slice(2))
        if(decoded===undefined) {
          const segment=target.slice(2).split('/').find(x=>x==='.'||x==='..'||x.toLowerCase()==='node_modules')
          reason=segment?'The package target '+quote(target)+' is invalid because it contains invalid segment '+quote(segment)+':':
            target.endsWith('/')?'The module '+quote(target.slice(0,-1))+' was not found on the file system:':
            'The module specifier '+quote(target)+' is invalid:'
          return invalid
        }
        const path=absolute(decoded,pkg.dir)
        if(!insidePackage(path,pkg.dir)) return invalid
        return {path}
      }
      if(Array.isArray(value)) {
        let last=folder && !value.length?null:undefined
        for(const [i,item] of value.entries()) {
          const target=select(item,level+1,value,i)
          if(folder && target===null) {last=null; continue}
          if(target!==undefined) return target
        }
        return last
      } else if(pluginObject(value)) {
        const keys=Object.keys(value)
        let matched=false
        for(const name of keys) if(conditions.has(name)) {
          matched=true
          const target=select(value[name],level+1,value,name)
          if(target!==undefined) return target
        }
        if(!matched && keys.length) unmatched={keys,value}
      } else {
        if(failure) packageWarning(pkg,owner,slot,'This value must be a string, an object, an array, or null')
        reason='The package configuration has an invalid value here:'
        return invalid
      }
    }
    const target=select(table,0,owner,slot)
    if(kind==='require-config') return !folder && target?.path && has(target.path)?target.path:undefined
    if(target?.name) {
      const ref=resolve(target.name,pkg.dir,kind,depth+1)
      if(!ref) failed('The remapped path '+quote(target.name)+' could not be resolved:')
      return ref
    }
    if(target?.path) {
      // Only a folder mapping opts into CommonJS extension and index
      // lookup. Exact and wildcard package targets retain exact lookup.
      const ref=folder?asPath(target.path,kind,depth,pkg.dir):finish(asFile(target.path,true),kind)
      if(ref || !failure) return ref
      const path='./'+relative(target.path,pkg.dir)
      const directory=!folder && !knownFile(target.path) && folders.has(target.path)
      const notes=directory?[note('Importing the directory '+quote(path)+' is forbidden by this package:'),
        packageNote(pkg,pkg.data,field,'The presence of '+quote(field)+' here makes importing a directory forbidden:',true)]:
        [note('The module '+quote(path)+' was not found on the file system:')]
      if(!folder && pattern!==undefined && owner[slot].endsWith('*')) {
        for(const ext of order) {
          const suffix=(directory?'/index':'')+ext
          const file=target.path+suffix
          if(!knownFile(file)) continue
          // A private imports alias has no package name or subpath.
          // For both maps the edit appends only the missing suffix.
          const specifier=(imports?'':packageName+key.slice(1))+suffix
          notes.push({atImport:true,suffix,text:'Import from '+quote(specifier)+' to get the file '+quote(show(file))+':'})
          break
        }
      }
      failure.failureNotes=notes
      return
    }
    if(!failure) return
    if(target?.invalid || reason) return failed(target?.invalid??reason)
    if(imports) return failed('The package import '+quote(key)+' is not defined in this "imports" map:')
    if(unmatched) {
      const {keys,value}=unmatched
      const notes=[packageNote(pkg,pkg.data,field,'The path '+quote(key)+' is not currently exported by package '+quote(packageName)+':'),
        note('None of the conditions in the package definition ('+list(keys)+') match any of the currently active conditions ('+
          list([...conditions].sort())+'):')]
      const custom=keys.find(k=>!['import','require','types'].includes(k))
      if(custom) {
        const how=internal?"'Conditions: []string{"+quote(custom)+"}'":quote("conditions: ['"+custom.replaceAll("'","\\'")+"']")
        notes.push(packageNote(pkg,value,custom,'Consider enabling the '+quote(custom)+' condition if this package expects it to be enabled. You can use '+how+' to do that:',true))
      }
      if(keys.includes('require') && (kind==='import-statement'||kind==='dynamic-import'))
        notes.push({atImport:true,text:'Consider using a "require()" call to import this file, which will work because the "require" condition is supported by this package:'})
      if(keys.includes('import') && kind==='require-call')
        notes.push({atImport:true,text:'Consider using an "import" statement to import this file, which will work because the "import" condition is supported by this package:'})
      failure.failureNotes=notes
    } else failed('The path '+quote(key)+(target===null?' cannot be imported from package '+quote(packageName)+
      ' because it was explicitly disabled by the package author here:':' is not exported by package '+quote(packageName)+':'))
  }
  // Browser maps use the nearest enclosing object-valued map. Unlike
  // package type and sideEffects, a bare alias can cross node_modules.
  const browserScopes=new Map(),browserStack=new Set()
  function browserScope(dir) {
    if(browserScopes.has(dir)) return browserScopes.get(dir)
    let owner
    for(let base=dir;base;base=parent(base)) {
      const pkg=manifest(base)
      if(pluginObject(pkg?.data.browser)) {owner=pkg;break}
      if(base===cwd) break
    }
    browserScopes.set(dir,owner)
    return owner
  }
  function browserMap(pkg,name,kind,depth,from) {
    const table=pkg.data.browser
    function match(path,extensionsAllowed) {
      for(const base of [path,path.replace(/\/$/,'')+'/index']) {
        if(Object.hasOwn(table,base)) return base
        if(extensionsAllowed) for(const ext of o.resolveExtensions??extensions) {
          if(Object.hasOwn(table,base+ext)) return base+ext
        }
      }
    }
    let key=match(name,true)
    if(!key) {
      const dir=from===undefined?'':relative(from,pkg.dir)
      // Browserify also matches require("pkg") to "./pkg", but only
      // within this package and without adding implicit extensions.
      if(dir.split('/').includes('node_modules')) return
      key=match('./'+(dir?dir+'/':'')+name,from===undefined)
    }
    if(!key) return
    const value=table[key]
    if(value===false) {
      // File mappings retain the requested path before extension probing.
      // A disabled package can still have a physical identity. Keep a
      // missing package (including built-ins) in its own non-file namespace.
      const target=from===undefined?absolute(name,pkg.dir):resolve(name,from,kind,depth+1,pkg)?.path
      return {path:target??name,disabled:true,disabledFile:!!target && isPath(target),sideEffects:false}
    }
    if(typeof value==='string') {
      // Resolve the target once without feeding it through this map a
      // second time. A different package can still supply its own map.
      const id=pkg.dir+'\0'+key
      if(browserStack.has(id)) throw new Error('Browser mapping cycle for '+JSON.stringify(key))
      browserStack.add(id)
      try {
        const resolved=resolve(value,pkg.dir,kind,depth+1,pkg)
        if(!resolved) throw new Error('Could not resolve browser mapping '+JSON.stringify(value))
        return resolved
      } finally {browserStack.delete(id)}
    }
  }
  // Match package.json sideEffects against the package-relative path.
  // A basename pattern applies at any depth. A ** segment can also
  // match zero directories. Use bounded sets of offsets, with no regex
  // compiled from package text. Keep the module on ambiguous input.
  function hasEffects(pkg,file) {
    const value=pkg?.data.sideEffects
    if(!Array.isArray(value)) return value!==false
    const path=[...relative(file,pkg.dir).replace(/\\/g,'/')]
    let budget=1000000
    for(let pattern of value) {
      if(typeof pattern!=='string' || pattern.includes('\\') || pattern.split('/').includes('..')) return true
      if(!pattern.includes('/')) pattern='**/'+pattern
      const parts=[...pattern.replace(/^(\.\/)+/,'')]
      if((budget-=(path.length+1)*(parts.length+1))<0) return true
      let positions=new Set([0])
      for(let i=0;i<parts.length && positions.size;i++) {
        const ch=parts[i],next=new Set()
        if(ch==='*') {
          const start=i
          while(parts[i+1]==='*') i++
          const deep=i>start && (!start || parts[start-1]==='/') && (i+1===parts.length || parts[i+1]==='/')
          if(deep && parts[i+1]==='/') i++
          let reachable=false
          for(let j=0;j<=path.length;j++) {
            if(positions.has(j)) reachable=true
            if(!reachable) continue
            if(!deep || positions.has(j) || path[j-1]==='/' || i===parts.length-1 && parts[i]==='*') next.add(j)
            if(path[j]==='/' && !deep) reachable=false
          }
        } else {
          for(const j of positions) if(j<path.length && (ch==='?' || ch===path[j])) next.add(j+1)
        }
        positions=next
      }
      if(positions.has(path.length)) return true
    }
    return false
  }
  function finish(file,kind) {
    if(!file) return
    if(fileExternal(file,kind)) return {path:file,namespace:'file',external:true}
    // A confined provider may know the spelling attached to the bytes
    // it already returned. This metadata is never a resolution candidate.
    let differentCase
    if(o.readFile && Object.hasOwn(o.readFile,'actualName') &&
        typeof o.readFile.actualName==='function' && sys.path) {
      const actual=o.readFile.actualName(relative(file))
      const query=sys.path.basename(file)
      if(typeof actual==='string' && actual!==query && actual.toLowerCase()===query.toLowerCase())
        differentCase={query:file,actual:sys.path.join(dirname(file),actual)}
    }
    file=sys.identity(file)
    const pkg=scope(dirname(file))
    const typePoint=pkg?.data.type==='module' && /\.[jt]s$/.test(file)?()=>packagePoint(pkg,pkg.data,'type'):undefined
    return {path:file,differentCase,sideEffects:hasEffects(pkg,file),typePoint,
      nodeMode:/\.[cm]?[jt]s$/.test(file) && (/\.(?:mts|mjs)$/.test(file) || pkg?.data.type==='module' && !/\.(?:cts|cjs)$/.test(file))}
  }
  function packageConfig(name,dir) {
    const parts=name.split('/'),count=name.startsWith('@')?2:1
    if(parts.length<count || parts.some(x=>!x || x==='.' || x==='..' || x.includes('\\'))) return
    const packageName=parts.slice(0,count).join('/')
    const subpath=parts.length===count?'.':'./'+parts.slice(count).join('/')
    const location=pnp(packageName,dir)
    if(location===null) return
    for(let base=dir;base;base=location?'':parent(base)) {
      if(!location && /(?:^|[\\/])node_modules$/.test(base)) continue
      const folder=absolute('node_modules',base)
      const root=location??absolute(packageName,folder)
      const pkg=manifest(root)
      if(pkg && Object.hasOwn(pkg.data,'exports')) {
        const exported=packageTarget(pkg,pkg.data.exports,subpath,'require-config',false,0)
        if(exported) return exported
      }
      const target=pkg?.data.tsconfig
      const file=typeof target==='string' && target?absolute(target,root):absolute(subpath,root)
      for(const candidate of [absolute('tsconfig.json',file),file,file+'.json']) if(has(candidate)) return candidate
    }
  }
  const configFor=projectConfigs(sys,o,result,raw,parent,isPath,packageConfig)
  function resolve(name,dir,kind,depth=0,skip,failure) {
    if(depth>24) throw new Error('Package resolution cycle for '+JSON.stringify(name))
    if(!name || name.includes('\0')) return
    const entry=kind==='entry-point',css=['import-rule','url-token','composes-from'].includes(kind)
    if(!entry && depth===0) {
      const alias=aliases.find(key=>name===key||name.startsWith(key+'/'))
      if(alias) {
        // A single trailing slash requests a non-built-in package.
        // A package replacement may point directly to a file.
        const tail=name.slice(alias.length)
        name=o.alias[alias]+(tail==='/'?'':tail)
        dir=cwd
      }
    }
    if(!entry && (external(name) || css && /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(name))) return {path:name,external:true}
    if(!dir && !/^(?:[\\/]|[a-z]:[\\/])/i.test(name)) return
    if(!entry && dir && !/^\.{1,2}(?:[\\/]|$)/.test(name)) {
      const config=configFor(dir)
      if(config) for(const target of config.candidates(name)) {
        const file=asPath(target,kind,depth,undefined,skip)
        if(file) return file
      }
    }
    // A bare entry in the internal virtual resolver is a package
    // unless the exact file exists. Explicit paths expand extensions.
    if(css || isPath(name) || entry && (!internal || sys.has(absolute(name,dir||cwd)))) {
      // Normalization erases the final dot component or separator. Keep
      // its directory intent so "../" can't accidentally load a sibling.
      const directory=/(?:^|[\\/])\.{0,2}$/.test(name)
      const path=absolute(name,dir||cwd)
      if(fileExternal(path,kind)) return {path,namespace:'file',external:true}
      // An absolute specifier outside a virtual project must never be
      // rebased to the working directory or sent to its file provider.
      if(!entry && (sys.path?.isAbsolute(name) || name.startsWith('/')) && sys.outsideVirtualRoot(path)) return
      const file=asPath(path,kind,depth,undefined,skip,undefined,directory)
      if(file || isPath(name)) return file
    }
    const pkg=scope(dir)
    if(browser) {
      const owner=browserScope(dir)
      if(owner && owner!==skip) {
        const mapped=browserMap(owner,name,kind,depth,dir)
        if(mapped) return mapped
      }
    }
    if(name.startsWith('#')) {
      if(pkg && name!=='#') return packageTarget(pkg,pkg.data.imports,name,kind,true,depth,failure)
      if(failure && pkg && Object.hasOwn(pkg.data,'imports'))
        failure.failureNotes=[packageNote(pkg,pkg.data,'imports','This "imports" map was ignored because the module specifier "#" is invalid:',true)]
      return
    }
    if(o.packages==='external' && !entry) return {path:name,external:true}
    const parts=name.split('/')
    const count=name.startsWith('@')?2:1
    if(parts.length<count || parts.some((x,i)=>x==='.' || x==='..' || x.includes('\\') ||
        !x && (i<count || i!==parts.length-1))) return
    const packageName=parts.slice(0,count).join('/')
    const subpath=parts.length===count?'.':'./'+parts.slice(count).join('/')
    if(pkg?.data.name===packageName && Object.hasOwn(pkg.data,'exports')) {
      return packageTarget(pkg,pkg.data.exports,subpath,kind,false,depth,failure,packageName)
    }
    const location=pnp(packageName,dir)
    if(location!==undefined) {
      if(!location) return
      const installed=manifest(location)
      if(installed && Object.hasOwn(installed.data,'exports'))
        return packageTarget(installed,installed.data.exports,subpath,kind,false,depth,failure,packageName)
      const file=asPath(absolute(subpath,location),kind,depth,undefined,skip,location,subpath==='.')
      if(!file && installed && subpath==='.') mainFailure(installed,failure)
      return file
    }
    const folders=[]
    for(let base=dir;base;base=parent(base)) {
      if(!/(?:^|[\\/])node_modules$/.test(base)) folders.push(absolute('node_modules',base))
    }
    for(const path of o.nodePaths??[]) folders.push(absolute(path))
    for(const folder of folders) {
      const root=absolute(packageName,folder)
      const installed=manifest(root)
      if(installed && Object.hasOwn(installed.data,'exports')) {
        return packageTarget(installed,installed.data.exports,subpath,kind,false,depth,failure,packageName)
      }
      const file=asPath(absolute(name,folder),kind,depth,undefined,skip,root)
      if(file) return file
      if(installed && subpath==='.') mainFailure(installed,failure)
    }
  }
  // Only top-level lookups can surface notes. Recursive browser maps,
  // tsconfig candidates and import redirects still see a missing file.
  function lookup(name,dir,kind) {
    const failure={}
    const ref=resolve(name,dir,kind,0,undefined,failure)
    return ref ?? (failure.failureNotes?failure:undefined)
  }
  // finish() populated the package scope while resolving this file.
  // Do not search parent directories or read manifests just to warn.
  function sideEffectNote(file) {
    const pkg=nearest.get(dirname(file))
    if(pkg && (pkg.data.sideEffects===false || Array.isArray(pkg.data.sideEffects)))
      return packageNote(pkg,pkg.data,'sideEffects',pkg.data.sideEffects===false?
        '"sideEffects" is false in the enclosing "package.json" file:':
        'It was excluded from the "sideEffects" array in the enclosing "package.json" file:',true)
  }
  return {resolve:lookup,configFor,external,sideEffectNote,closedFileMap:internal}
}

// Offsets come from the native request and binding records. Never search
// the source for a decoded specifier (quotes and escapes are significant).
function projectRequestLocation(node,request) {
  if(!node || !Number.isInteger(request?.offset)) return null
  node.locations??=sourceLocations(encoder.encode(node.source),displayPath(node,'log'),!!node.css)
  return node.locations(request.offset,request.length,'',node.namespace)
}

function projectProblem(node,site,text,detail) {
  const message=projectMessage(text)
  message.location=projectRequestLocation(node,site)
  if(detail) projectErrorDetails.set(message,detail)
  return message
}

// Warn per original import declaration, even if a separate require keeps
// the module alive. Type-only files and empty modules have nothing to drop.
function projectSideEffectWarnings(env) {
  const id='ignored-bare-import',level=env.policy?.overrides.get(id)??'warning'
  if(!env.bundle || env.options.ignoreAnnotations || level!=='warning' && level!=='error') return
  for(const node of env.graph.values()) {
    if(node.css || node.external || projectDependency(node.path)) continue
    for(const edge of node.requests) {
      const dep=edge.dep
      if(!edge.bare || !dep || dep.namespace!=='file' || dep.external || dep.data || dep.css ||
          dep.pluginName || dep.sideEffects!==false || !dep.code && !dep.requests.length) continue
      const note=env.sideEffectNote(dep.path)
      if(!note) continue
      const warning=projectProblem(node,edge,'Ignoring this import because '+JSON.stringify(displayPath(dep,'log'))+
        ' was marked as having no side effects')
      warning.id=id
      warning.notes.push(note)
      env.result[level==='error'?'errors':'warnings'].push(warning)
    }
  }
}

function projectUnresolved(env,args,request,notes) {
  const {path:name,kind,resolveDir}=args
  const parent=env.loading.get(JSON.stringify([args.namespace,args.importer]))
  const data=args.namespace==='dataurl'
  const path=JSON.stringify(name)
  const diagnostic=projectProblem(parent,request,'Could not resolve '+path,
    data?'Cannot resolve a local path from a data URL':undefined)
  if(notes) for(const note of notes) {
    if(!note.atImport) {diagnostic.notes.push(note);continue}
    let location=diagnostic.location
    if(note.suffix && location && request.length>=2) {
      location=projectRequestLocation(parent,{offset:request.offset+request.length-1,length:0})
      location.suggestion=note.suffix
    }
    diagnostic.notes.push({text:note.text,location})
  }
  if(parent?.pluginName && !resolveDir) {
    diagnostic.notes.push({location:null,text:'The plugin "'+parent.pluginName+'" didn\'t set a resolve directory for the file "'+
      args.namespace+':'+args.importer+'", so esbuild did not search for '+path+' on the file system.'})
  } else if(!data && resolveDir && !/^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[a-z]:[\\/])/i.test(name)) {
    let hint
    // A spelling suggestion may use files already supplied to the build.
    // Do not query an external provider or cross a filesystem boundary.
    const {sys,options:o}=env
    if(o.files && !o.readFile && !parent?.pluginName && !notes && !name.split('/').includes('..') && !name.includes('\\')) {
      const local=sys.absolute('./'+name,resolveDir)
      const candidates=[local,...(o.resolveExtensions??extensions).map(ext=>local+ext)]
      const match=candidates.find(file=>sys.has(file))
      if(match) {
        hint='Use the relative path '+JSON.stringify('./'+name)+' to reference the file '+
          JSON.stringify(sys.relative(match))+'. Without the leading "./", the path '+path+
          ' is being interpreted as a package path instead.'
      }
    }
    if(kind!=='entry-point' && !hint) {
      if(o.platform!=='node' && nodeBuiltins.has(name.replace(/^node:/,''))) {
        const setting=env.omitRuntime?'Platform: api.PlatformNode':"platform: 'node'"
        hint='The package '+path+' wasn\'t found on the file system but is built into node. Are you trying to bundle for node? You can use '+
          JSON.stringify(setting)+' to do that, which will remove this error.'
      } else {
        hint='You can mark the path '+path+' as external to exclude it from the bundle, which will remove this error and leave the unresolved path in the bundle.'
        if(kind==='require-call') hint+=' You can also surround this "require" call with a try/catch block to handle this failure at run-time instead of bundle-time.'
        if(kind==='dynamic-import') hint+=' You can also add ".catch()" here to handle this failure at run-time instead of bundle-time.'
      }
    }
    if(hint) diagnostic.notes.push({location:null,text:hint})
  }
  return diagnostic
}

function* projectResolve(env, args, result, optional=false, request) {
  const {sys,hooks,options:o,state}=env
  const {path:name,kind,resolveDir}=args
  projectCheck(state)
  const rule=env.filePrefix
  const r = hooks ? yield hooks.onResolve({...args,with:{...args.with}},result)
    : rule && sys.virtual && name.startsWith(rule.prefix)
      ? {path:rule.replacement+name.slice(rule.prefix.length),namespace:'file'} : undefined
  projectCheck(state)
  sys.watchPlugin(r)
  if (result.errors.length) return
  const {path,external=false,pluginName='',pluginData,suffix='',sideEffects=true}=r ?? {}
  if (external || path) {
    const namespace=r.namespace || (external?'':'file')
    if(namespace==='file' && !external && !(sys.path ? sys.path.isAbsolute(path) : path.startsWith('/'))) {
      throw new Error('Plugin "'+pluginName+'" returned a non-absolute path: '+path+' (set a namespace if this is not a file path)')
    }
    return {path:path||name,namespace,suffix,external,pluginData,pluginName,sideEffects,with:args.with}
  }
  // An unbundled forwarding provider contributes a native import. Keep
  // its source specifier after giving onResolve the usual opportunity.
  if(env.passInject && kind==='import-statement' &&
      env.loading.get(JSON.stringify([args.namespace,args.importer]))?.passInject) {
    return {path:name,namespace:'',external:true,suffix:'',sideEffects:true,with:args.with}
  }
  const css=['import-rule','url-token','composes-from'].includes(kind)
  const data=name.startsWith('data:') && name.includes(',')
  if(kind!=='entry-point' && (data || /^(?:https?:)?\/\//.test(name))) {
    if(data && (kind==='import-rule' || !css) && !env.external(name)) {
      const type=name.slice(5,name.indexOf(',')).split(';',1)[0]
      let inline
      if(type==='text/css') inline='css'
      if(!css && type==='text/javascript') inline='js'
      if(!css && type==='application/json') inline='json'
      if(inline) return {path:name,namespace:'dataurl',inline,external:false,suffix:'',sideEffects:true,with:args.with}
    }
    return {path:name,namespace:'',external:true,suffix:'',sideEffects:true,with:args.with}
  }
  if(args.namespace==='dataurl' && !resolveDir) {
    // A data URL has no local base. Don't probe the host filesystem,
    // even for absolute paths or aliases that resolve from the cwd.
    if(!env.external(name) && !(css && /^(?:[a-z][a-z0-9+.-]*:|#)/i.test(name)))
      {result.errors.push(projectUnresolved(env,args,request));return}
    return projectBuiltin(env,{path:name,namespace:'',external:true,suffix:'',sideEffects:true,with:args.with},kind)
  }
  let ref=env.resolve(name,resolveDir,kind)
  let failureNotes=ref?.failureNotes,rest=''
  if(!ref || failureNotes) {
    const split=name.slice(1).search(/[?#]/)+1
    if(split>0) {
      const clean=env.resolve(name.slice(0,split),resolveDir,kind)
      // Literal external rules must see the original path including its
      // suffix. A file resolved on disk can still have a URL suffix.
      if(clean && (!clean.external || clean.namespace==='file')) ref=clean
      // A resolved file external uses its final file path. A literal
      // pre-resolution match above still carries its original suffix.
      if(!ref?.external || ref.namespace!=='file') rest=name.slice(split)
    }
  }
  if(ref?.failureNotes) {
    failureNotes=ref.failureNotes
    ref=undefined
  }
  if(ref?.differentCase && (kind==='entry-point' || !projectDependency(resolveDir) && Number.isInteger(request?.offset))) {
    const id='different-path-case',level=env.policy?.overrides.get(id)??'warning'
    const parent=env.loading.get(JSON.stringify([args.namespace,args.importer]))
    if((kind==='entry-point' || parent) && (level==='warning' || level==='error')) {
      const pretty=file=>JSON.stringify(o.absPaths?.includes('log')?file:sys.relative(file))
      const {actual,query}=ref.differentCase
      const diagnostic=projectMessage('Use '+pretty(actual)+' instead of '+pretty(query)+
        ' to avoid issues with case-sensitive file systems')
      diagnostic.id=id
      if(kind!=='entry-point') {
        parent.locations??=sourceLocations(encoder.encode(parent.source),displayPath(parent,'log'),parent.css)
        diagnostic.location=parent.locations(request.offset,request.length)
      }
      result[level==='error'?'errors':'warnings'].push(diagnostic)
    }
  }
  if(kind==='require-resolve' && request && !ref?.external) {
    const id='require-resolve-not-external',level=env.policy?.overrides.get(id)??'warning'
    if(!optional && (level==='warning' || level==='error')) {
      const parent=env.loading.get(JSON.stringify([args.namespace,args.importer]))
      const msg=projectProblem(parent,request,JSON.stringify(name)+' should be marked as external for use with "require.resolve"')
      msg.id=id
      result[level==='error'?'errors':'warnings'].push(msg)
    }
    return {path:name,namespace:'',external:true,suffix:'',sideEffects:true,with:args.with}
  }
  if(ref) return projectBuiltin(env,{namespace:ref.external?'':ref.disabled?'disabled':'file',external:false,
    suffix:rest,sideEffects:true,with:args.with,...ref},kind)
  if (kind==='require-resolve' || optional && (kind==='require-call' || kind==='dynamic-import'))
    return {path:name,namespace:'',external:true,suffix:'',sideEffects:true,with:args.with,unresolved:true,failureNotes}
  result.errors.push(projectUnresolved(env,args,request,failureNotes))
}

async function projectAsync(iterator) {
  let step=iterator.next()
  while(!step.done) {
    let response
    try { response=await step.value }
    catch (error) {step=iterator.throw(error);continue}
    step=iterator.next(response)
  }
  return step.value
}

async function projectResolveAPI(env,name,opts={},pluginName) {
  const {sys}=env
  const {importer='',namespace='file',kind,resolveDir='',pluginData}=opts
  if(typeof name!=='string') throw new Error('Expected path to be a string')
  if(!['entry-point','import-statement','require-call','require-resolve','dynamic-import','import-rule','composes-from','url-token'].includes(kind)) throw new Error('Invalid kind: '+JSON.stringify(kind))
  const state={errors:[],warnings:[]}
  const args={path:name,importer,namespace,kind,pluginData,with:{...opts.with},resolveDir:resolveDir?sys.absolute(resolveDir):''}
  let value
  try { value=await projectAsync(projectResolve(env,args,state)) }
  catch(error) {projectError(state,error)}
  const {path='',namespace:ns='',external=false,sideEffects=true,suffix='',pluginData:data}=value??{}
  return {...state,path,namespace:ns,external,sideEffects,suffix,pluginData:data}
}

function projectLoader(o,file) {
  const ext = /\.[^./\\]+$/.exec(file)?.[0] ?? ''
  if(o.loader) {
    let match
    for(const key of Object.keys(o.loader)) {
      if((key?file.endsWith(key):!ext) && (match===undefined || key.length>match.length)) match=key
    }
    if(match!==undefined) return o.loader[match]==='default'?undefined:o.loader[match]
  }
  if(file.endsWith('.module.css')) return 'local-css'
  return ({'':'js','.mjs':'js','.cjs':'js','.mts':tsModuleLoader,'.cts':tsModuleLoader,'.txt':'text'})[ext] ??
    (extensions.includes(ext) ? ext.slice(1) : undefined)
}

function projectTransformOptions(options,loader,sourcefile,config) {
  // The whole output goes through the name pass after linking.
  const result={loader,sourcefile,minifyIdentifiers:false}
  for(const name of [...jsxKeys,'pure','ignoreAnnotations','define','drop','dropLabels','target','supported','charset','keepNames','tsconfigRaw','logOverride',
    'minify','minifySyntax','minifyWhitespace','treeShaking','format','globalName','sourcemap','sourcesContent',
    'sourceRoot','preserveCSSSemantics','preserveFormatting']) {
    if (options[name] !== undefined) result[name]=options[name]
  }
  if(config) result.tsconfigRaw=config
  if(result.sourcemap) result.sourcemap='external'
  return result
}

function projectLabel(sys,node) {
  if(node.disabled) return '(disabled):'+(node.disabledFile?sys.relative(node.path):node.path)+node.suffix
  return (node.namespace==='file' ? sys.relative(node.path) :
    (node.namespace ? node.namespace+':' : '')+node.path) + node.suffix
}

// Path style affects presentation only. Keep module identity, URL bases,
// source map paths and non-file namespaces independent of these choices.
function displayPath(node,channel) {
  if(!node.absPaths?.includes(channel)) return node.label
  return node.path+node.suffix+(node.disambiguated?' with '+projectAttributeText(node.with):'')
}

function metaPath(env,path) {
  return path==='<stdout>' || env.options.absPaths?.includes('metafile')?path:env.sys.relative(path)
}

function projectAttrKey(item) {
  const entries=attrs=>Object.entries(attrs??{}).sort(([a],[b])=>a<b?-1:a>b?1:0)
  return [entries(item.with),item.assert && entries(item.assert)]
}

function projectId(item) {
  return JSON.stringify([item.namespace,item.path,item.suffix,projectAttrKey(item),!!item.external,item.phase])
}

function projectLocalCSS(env,node) {
  const stem=node.path==='<stdin>'?'stdin':node.path.split(/[\\/]/).pop().replace(/(?:\.module\.css|\.[^./\\]+)$/,'')
  const base=stem.replace(/[^a-zA-Z0-9_]/g,'_').replace(/^(?=[0-9])/,'_')||'style'
  const nesting=env.options?(env.cssNesting??=(targetFeatures(env.options,{})&3) | (env.options.preserveCSSSemantics?preserveCSS:0)):0
  const input=inputFor(node.source,'css',false,false,false,base+(env.standalone?'_!\n':'_\n'),'',
    node.label,false,false,false,nesting | (env.options?.sourcemap?262144:0))
  input[input.flagIndex]=node.loader==='global-css'?125:124
  const output=run(env.module,input,env.warnings??env.result?.warnings,displayPath(node,'log')??node.path,env.policy)
  const end=output.indexOf('\n')
  if(end<0) throw new Error('Invalid CSS module record')
  const {prefix:stemName,symbols,properties,imports,uses,edits}=JSON.parse(output.slice(0,end))
  if(edits) {
    node.authored=node.source
    node.originalOffset=originalOffsets(edits)
  }
  node.source=output.slice(end+1)
  if(env.standalone) return
  node.classes=Object.create(null)
  node.exports.set('default',{local:'__rb_styles'})
  const locals=new Map(),globals=new Map()
  const names=symbols.map(([key,local,at,len,refs])=>{
    const name={node,key,at,len,value:local?stemName+key:key,refs,foreign:[],properties:[]}
    if(local) {
      node.classes[key]=name.value
      if(key!=='default') node.exports.set(key,{local:jsQuoted(name.value)})
    }
    const scope=local?locals:globals
    scope.set(key,name)
    return name
  })
  for(const [key,at,len,owners] of properties) {
    const item={key,at,len,node}
    for(const id of owners) names[id].properties.push(item)
  }
  node.sheet={names,locals,globals,imports,uses,bytes:input.subarray(input.sourceOffset)}
}

function cssLocation({node,at,len}) {
  const sheet=node.sheet
  sheet.location??=sourceLocations(sheet.bytes,displayPath(node,'log'),true)
  return sheet.location(at,len,'',node.namespace)
}

// CSS modules share a name space across all entry points. Only edit the
// bound token ranges recorded by the native CSS parser. Identical text in
// a URL, custom property, selector attribute or quoted string is unrelated.
function projectCSSNames(env,sheets) {
  const reserved=new Set(),symbols=[]
  const alphabet='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'
  const freq=Array(alphabet.length).fill(0)
  for(const node of env.graph.values())if(node.cssInfo){
    for(const key of node.cssInfo.globals)reserved.add(key)
    for(const [i,n] of node.cssInfo.freq.entries())freq[i]+=n
  }
  for(const {sheet} of sheets){
    for(const key of sheet.globals.keys())reserved.add(key)
    for(const symbol of sheet.locals.values()){
      symbol.original=symbol.value
      symbol.count=0
      symbols.push(symbol)
    }
    for(const [index] of sheet.uses)sheet.names[index].count++
  }
  if(!symbols.length)return
  const mangle=env.options.minifyIdentifiers??env.options.minify
  let short
  if(mangle){
    for(const symbol of symbols)for(const c of symbol.value) {
      const index=alphabet.indexOf(c)
      if(index>=0)freq[index]=Math.max(0,freq[index]-symbol.count)
    }
    const taken=[...reserved].filter(s=>/^[a-zA-Z_][\w]*$/.test(s))
    const table=freq.join(' ')+'\n'+taken.join(' ')+'\n'+symbols.map(s=>s.count).join(' ')
    if(table.length<=maxInput) {
      const input=inputFor(table,'css',false,false)
      input[0]=245
      short=run(env.module,input).split(' ')
      if(short.length!==symbols.length)throw new Error('Invalid CSS identifier count')
    }
  }
  const counters=new Map()
  for(const [i,s] of symbols.entries()){
    let id=counters.get(s.original)??1
    if(short)s.value=short[i]
    else while(reserved.has(s.value))s.value=s.original+(++id)
    counters.set(s.original,id)
    reserved.add(s.value)
    s.node.classes[s.key]=s.value
  }
  const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  for(const node of sheets) {
    const {names,uses}=node.sheet
    const edits=[]
    const bytes=encoder.encode(node.source)
    let start=0,text='',delta=0,edge=0
    function advance(until){
      while(edge<node.requests.length && node.requests[edge].start<until){
        const request=node.requests[edge++]
        request.start+=delta
        request.end+=delta
      }
    }
    for(const [index,at,len] of uses){
      const s=names[index]
      if(s.original===s.value)continue
      if(at<start || at+len>bytes.length)throw new Error('Invalid CSS symbol span')
      advance(at)
      let value=s.value
      if(!short){
        // Preserve author escapes. A following digit must not become
        // part of an unterminated hex escape in a selector or string.
        const raw=utf8.decode(bytes.subarray(at,at+len))
        value=raw+(/(?:^|[^\\])(?:\\\\)*\\[\da-f]{1,5}$/i.test(raw)?' ':'')+s.value.slice(s.original.length)
      }
      text+=utf8.decode(bytes.subarray(start,at))+value
      const size=encoder.encode(value).length
      if(env.options.sourcemap) edits.push(at,len,size)
      delta+=size-len
      start=at+len
    }
    if(start){
      advance(Infinity)
      if(edits.length){
        const prior=node.originalOffset,offset=originalOffsets(edits)
        node.originalOffset=prior?at=>prior(offset(at)):offset
      }
      node.source=text+utf8.decode(bytes.subarray(start))
      node.code=node.source
    }
  }
}

// Loader validation belongs to scanning, before CSS module linking or
// generation can stop at the first bad reference. Validate each occurrence
// against its resolved target, including references reused by other sheets.
function projectCheckCSSImports(env) {
  for(const node of env.graph.values()) {
    if(!node.css || node.loading || node.external)continue
    for(const edge of node.requests) {
      const {dep,kind}=edge
      if(kind==='import-rule' && edge.eofDiagnostics) {
        const input=inputFor(node.cssRequestSource??node.source,'css',false,false)
        try {
          readDiagnostics(edge.eofDiagnostics,input,displayPath(node,'log'),env.result.warnings,'',env.policy)
        } catch(error) {
          if(!error.errors)throw error
          env.result.errors.push(...error.errors)
        }
      }
      if(!dep || dep.loading || dep.external || !dep.loader || dep.disabled ||
          dep.empty || dep.loader==='copy')continue
      const url=kind==='url-token',compose=kind==='composes-from'
      if(url ? dep.asset || ['file','dataurl','text','base64','binary'].includes(dep.loader)
          : dep.css || !compose && kind!=='import-rule')continue
      const file=JSON.stringify(displayPath(dep,'log')),loader=JSON.stringify(dep.loader)
      const message=projectMessage(url?'Cannot use '+file+' as a URL':compose?
        'Cannot use "composes" with '+file:'Cannot import '+file+' into a CSS file')
      message.location=projectRequestLocation(node,edge)
      const note=url ? dep.css
        ? 'You can\'t use a "url()" token to reference a CSS file, and '+file+' is a CSS file (it was loaded with the '+loader+' loader).'
        : 'You can\'t use a "url()" token to reference the file '+file+' because it was loaded with the '+loader+' loader, which doesn\'t provide a URL to embed in the resulting CSS.'
        : (compose?'You can only use "composes" with CSS files and ':'An "@import" rule can only be used to import another CSS file and ')+
          file+' is not a CSS file (it was loaded with the '+loader+' loader).'
      message.notes.push({location:null,text:note})
      projectErrorDetails.set(message,url?'Expected a file or data URL loader.':compose?
        'Expected a CSS module for "composes".':'A CSS import must resolve to a stylesheet.')
      env.result.errors.push(message)
    }
  }
}

// Plain CSS has no local exports. Ask the CSS parser for its global
// declarations only if another stylesheet actually composes from it.
// Use an isolated symbol table so this lookup cannot rename the source.
function projectCSSGlobal(env,dep,key) {
  if(dep.sheet)return dep.sheet.globals.get(key)
  if(!dep.css)return
  if(!dep.globalDefinitions) {
    const copy={...dep,loader:'global-css',exports:new Map()}
    projectLocalCSS({module:env.module,warnings:[]},copy)
    dep.globalDefinitions=copy.sheet.globals
  }
  return dep.globalDefinitions.get(key)
}

// Path lookup and plugin identity belong to the project graph. Keep class
// identity separate from the generated text, including global names.
function projectLinkCSS(env) {
  const sheets=[]
  for(const node of env.graph.values()) if(node.sheet) {
    sheets.push(node)
    const {imports,names}=node.sheet
    if(!imports.length) continue
    const edges=new Map(node.requests.filter(e=>e.kind==='composes-from').map(e=>[e.start,e]))
    for(const [start,owners,refs] of imports) {
      const dep=edges.get(start)?.dep
      if(!dep) throw new Error('Missing CSS composition request')
      if(dep.external) continue
      for(const [key,at,len] of refs) {
        const target=dep.sheet?.locals.get(key)
        if(!target) {
          const global=projectCSSGlobal(env,dep,key)
          const quoted=JSON.stringify(key)
          const error=projectMessage(!dep.sheet && !dep.css?'Expected a CSS module for "composes"':
            global?'Cannot use global name '+quoted+' with "composes"':
            'The name '+quoted+' never appears in '+JSON.stringify(displayPath(dep,'log')))
          error.location=cssLocation({node,at,len})
          if(global) error.notes.push({text:'The global name '+quoted+' is defined here:',location:cssLocation(global)})
          if(global) error.notes.push({text:dep.sheet?
            'Use the ":local" selector to change '+quoted+' into a local name.':
            'Use the "local-css" loader for '+JSON.stringify(displayPath(dep,'log'))+' to enable local names.',location:null})
          env.result.errors.push(error)
          continue
        }
        for(const id of owners) names[id].foreign.push(target)
      }
    }
  }
  if(env.result.errors.length) return
  if(sheets.length)projectCSSNames(env,sheets)
  // Only symbols participating in compositions need graph indices.
  const symbols=[]
  function index(name) {
    if(name.id===undefined) {
      name.id=symbols.length
      symbols.push(name)
    }
    return name.id
  }
  for(const {sheet} of sheets) for(const name of sheet.locals.values()) {
    if(!name.foreign.length && !name.refs.length) continue
    index(name)
    name.links=name.foreign.map(index).concat(name.refs.map(i=>index(sheet.names[i])))
  }
  if(symbols.length) {
    const input=encoder.encode(' '+symbols.length+'\n'+symbols.map(n=>n.links?.join(' ')??'').join('\n')+'\n')
    input[0]=118
    const rows=run(env.module,input).split('\n')
    if(rows.length!==symbols.length+1) throw new Error('Invalid CSS module graph')
    const id='undefined-composes-from',level=env.policy?.overrides.get(id)??'warning'
    let work=0
    for(const root of symbols) {
      if(!root.links) continue
      const properties=new Map(),parts=[]
      for(const part of rows[root.id].split(' ')) {
        const name=part===''?root:symbols[Number(part)]
        parts.push(name.value)
        root.node.sheet.size=(root.node.sheet.size??0)+name.value.length+1
        if(root.node.sheet.size>1048576) throw new Error('CSS module exports are too large')
        if(level!=='warning' && level!=='error') continue
        for(const item of name.properties) {
          if(++work>4194304) throw new Error('CSS module graph is too large')
          const prior=properties.get(item.key)
          if(prior===undefined) properties.set(item.key,item)
          else if(prior && prior.node!==item.node) {
            properties.set(item.key,null)
            const key=JSON.stringify(item.key)
            const message=projectMessage('The value of '+key+' in the '+JSON.stringify(root.key)+' class is undefined')
            message.id=id
            message.location=cssLocation(root)
            message.notes=[
              {text:'The first definition of '+key+' is here:',location:cssLocation(prior)},
              {text:'The second definition of '+key+' is here:',location:cssLocation(item)},
              {text:'The specification of "composes" does not define an order when class declarations from separate files are composed together. '+
                'The value of the '+key+' property for '+JSON.stringify(root.key)+' may change unpredictably as the code is edited. '+
                'Make sure that all definitions of '+key+' for '+JSON.stringify(root.key)+' are in a single file.',location:null},
            ]
            env.result[level==='error'?'errors':'warnings'].push(message)
          }
        }
      }
      root.node.classes[root.key]=parts.join(' ')
    }
  }
  for(const node of sheets) {
    // The default export is a mutable object. Named exports retain
    // their own initialized values, even in the isolated module loader.
    const entries=Object.entries(node.classes).map(([k,v])=>{
      const value=jsQuoted(v)
      if(k!=='default')node.exports.get(k).local=value
      return '['+jsQuoted(k)+']:'+value
    })
    node.classCode=(env.features&134217728 || env.frame.extra&8?'var ':'const ')+'__rb_styles={'+entries.join(',')+'};'
  }
}

function projectInlineData(url,loader) {
  const i=url.indexOf(','),data=url.slice(i+1)
  try {
    if (!url.slice(0,i).endsWith(';base64')) return decodeURIComponent(data)
    const base64=data.replace(/[\r\n]/g,'')
    if (base64.length%4 || /[^a-zA-Z0-9+/=]/.test(base64)) throw new Error()
    const raw=atob(base64)
    const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0))
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  } catch { throw new Error('Invalid '+loader.toUpperCase()+' data URL') }
}

function projectCSSRequests(module,source,local,node,env) {
  // Modules run the nesting scan when the original edit ranges are available.
  const nesting=env && !local?(env.cssNesting??=(targetFeatures(env.options,{})&3) | (env.options.preserveCSSSemantics?preserveCSS:0)):0
  const input=inputFor(source,'css',false,false,false,'','','',false,false,false,nesting)
  input[input.flagIndex]=local ? 123 : 122
  const response=nesting&1?run(module,input,env.result.warnings,displayPath(node,'log'),env.policy):run(module,input)
  const [info,...requests]=response.split('\n').filter(Boolean).map(line=>JSON.parse(line))
  if(node)node.cssInfo=info
  if(info.map && env?.options.sourcemap && !node.mapChecked) {
    node.mapChecked=true
    projectReadMap(env,node,info.map)
  }
  // CSS module renaming changes byte offsets. Match the original parsed
  // requests by kind, path and occurrence before reusing their diagnostics.
  // Keep start/end on the generated sheet for the linker's URL edits.
  if(local && node?.sheet && requests.length) {
    const bytes=node.sheet.bytes
    const original=new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes)
    if(original!==source) {
      const inputs=projectCSSRequests(module,original,true)
      if(inputs.length===requests.length && inputs.every((r,i)=>
          r.kind===requests[i].kind && r.path===requests[i].path &&
          Number.isInteger(r.offset) && Number.isInteger(r.length))) {
        node.locations=sourceLocations(bytes,displayPath(node,'log'),true)
        for(const [i,r] of inputs.entries()) {
          requests[i].offset=r.offset
          requests[i].length=r.length
          if(r.eofDiagnostics) {
            requests[i].eofDiagnostics=r.eofDiagnostics
            node.cssRequestSource=original
          }
        }
      }
    }
  }
  return requests
}

function projectMime(path) {
  return ({__proto__:null,png:'image/png',svg:'image/svg+xml',gif:'image/gif',jpg:'image/jpeg',jpeg:'image/jpeg',
    webp:'image/webp',txt:'text/plain'})[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream'
}

// Compare lengths in UTF-8 bytes. Keep a base64 fallback for CSS URLs
// with control characters that cannot be emitted verbatim.
const mediaTypes=new Map(Object.entries({
  css:'text/css;charset=utf-8',html:'text/html;charset=utf-8',htm:'text/html;charset=utf-8',
  js:'text/javascript;charset=utf-8',mjs:'text/javascript;charset=utf-8',json:'application/json;charset=utf-8',
  markdown:'text/markdown;charset=utf-8',md:'text/markdown;charset=utf-8',xhtml:'application/xhtml+xml;charset=utf-8',
  xml:'text/xml;charset=utf-8',avif:'image/avif',mp3:'audio/mpeg',eot:'application/vnd.ms-fontobject',
  otf:'font/otf',sfnt:'font/sfnt',ttf:'font/ttf',woff:'font/woff',woff2:'font/woff2',
  pdf:'application/pdf',wasm:'application/wasm',webmanifest:'application/manifest+json'
}))
function projectDataURL(path,bytes,base64) {
  let type=mediaTypes.get(path.split('.').pop().toLowerCase())??projectMime(path)
  if(type==='text/plain' || type==='application/octet-stream') {
    const binary=bytes.subarray(0,512).some(c=>c<9 || c===11 || c>=14 && c<=26 || c>=28 && c<=31)
    type=binary?'application/octet-stream':'text/plain;charset=utf-8'
  }
  const prefix='data:'+type
  const encoded=prefix+';base64,'+base64
  let text
  try {text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch {return encoded}
  // Only a percent followed by two hexadecimal digits would be decoded.
  // A URL parser omits tabs and line breaks and trims trailing C0 controls.
  let end=text.length
  while(end && text.charCodeAt(end-1)<=32 && !/[\t\r\n]/.test(text[end-1])) end--
  const escape=c=>'%'+c.charCodeAt(0).toString(16).padStart(2,'0').toUpperCase()
  const escaped=text.slice(0,end).replace(/[\t\r\n#]|%(?=[\da-fA-F]{2})/g,escape)+
    text.slice(end).replace(/[\x00- ]/g,escape)
  const plain=prefix+','+escaped
  return encoder.encode(plain).length<encoded.length?plain:encoded
}

function projectData(env,item,contents) {
  const {loader}=item
  if (!['file','copy','dataurl','base64','binary'].includes(loader)) return false
  const bytes=typeof contents==='string'?encoder.encode(contents):contents
  if (bytes.length>maxInput) throw new Error('Input exceeds 256 KiB')
  // Reading features initializes the target frame even for a binary entry.
  // Without a target the pre-link printer assumes ESNext. Executable code
  // keeps the portable constructor for runtimes without fromBase64.
  const {features,frame}=env
  const fromBase64=frame.fromBase64??env.omitRuntime
  if (loader==='file' || loader==='copy') {
    const name=item.path.replace(/\\/g,'/').split('/').pop()
    if(!name || name==='.' || name==='..' || name.includes('\0')) throw new Error('Invalid asset name')
    const stem=name.replace(/\.[^.]*$/,'')
    const ext=name.slice(stem.length)
    const pattern=env.options.assetNames ?? '[name]-[hash]'
    if(typeof pattern!=='string' || !/^(?:[a-zA-Z0-9_=\-./]|\[(?:dir|name|ext|hash)\])+$/.test(pattern) ||
      pattern.split('/').includes('..') || pattern.startsWith('/')) throw new Error('Invalid asset path')
    // The implicit outbase depends on every resolved entry. Record
    // the data module now, then finish its path before linking or hashing.
    let dir='/'
    if(pattern.includes('[dir]') && item.namespace==='file' && !item.stdin) {
      if(env.outputBase===undefined) {
        const pending=env.pendingAssets??=[]
        pending.push([item,bytes])
        item.exports.set('default',{local:'__rb_data'})
        item.data=true
        return true
      }
      const logical=projectPortableName(env.sys.relative(item.path,env.outputBase))
      dir=projectPathFields(logical,ext).dir
    }
    const fields={dir,name:stem,hash:pattern.includes('[hash]')?projectAssetHash(bytes):'',ext:ext.slice(1)}
    const file=(pattern.replace(/\[(dir|name|ext|hash)\]/g,(_,key)=>fields[key])+ext).replace(/^\/+/,'')
    if(file.split('/').includes('..') || env.sys.path?.sep==='\\' && file.includes(':')) throw new Error('Invalid asset path')
    // Validate before collapsing redundant separators and dot segments.
    // Public URLs, output files and the linker must use the same path.
    const relative=normalize(file)
    if(!relative || /^[a-z]:/i.test(relative)) throw new Error('Invalid asset path')
    item.asset={name:relative,contents:bytes}
    item.value=(env.options.publicPath?env.options.publicPath.replace(/\/?$/,'/'):'./')+relative
  } else if(loader==='dataurl' || loader==='base64' || loader==='binary' && fromBase64) {
    const base64=bytesBase64(bytes)
    item.value=loader==='dataurl'?'data:'+projectMime(item.path)+';base64,'+base64:base64
    if(loader==='dataurl') {
      item.dataURL=projectDataURL(item.path,bytes,base64)
      item.expression=jsQuoted(item.dataURL)
    }
  }
  if(loader==='binary') {
    item.binary=bytes
    // A byte-for-byte copy also gives a zero-length or short file its own
    // backing store when the native decoder is unavailable.
    item.expression=item.value===undefined?'new Uint8Array(['+bytes.join(',')+'])':
      'Uint8Array.fromBase64('+JSON.stringify(item.value)+')'
  } else if(loader!=='dataurl') item.expression=JSON.stringify(item.value)
  item.code=(features&134217728 || frame.extra&8?'var ':'const ')+'__rb_data='+item.expression+';'
  item.exports.set('default',{local:'__rb_data'})
  item.data=true
  return true
}

// Traverse imports separately for each output. The same sheet can use
// different relative URLs and a different import order in each entry.
function projectCSS(env,roots,output) {
  const {sys,options:o}=env
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const files=new Map(),assetKeys=new Map(),inlineURLs=new Set(),origins=new Map(),notices=new Map()
  let reserved,nextKey=0
  // Keep an emitted file distinct from an external URL until after rule
  // merging. Reserve decoded external paths across all imported sheets.
  function assetKey(dep,target) {
    if(!reserved) {
      reserved=new Set()
      const seen=new Set(roots)
      for(const sheet of seen) for(const edge of sheet.requests) {
        if(edge.dep.external) reserved.add(projectExternalPath(env,edge.dep,output))
        else if(edge.dep.css) seen.add(edge.dep)
      }
    }
    let key=assetKeys.get(dep)
    if(!key) {
      do {key='f:'+nextKey++} while(reserved.has(key))
      assetKeys.set(dep,key)
      const text='url('+quote(target)+')'
      files.set(key,{text,bytes:encoder.encode(text).length,
        path:o.metafile?metaPath(env,dep.assetOutput)+(dep.suffix??''):undefined})
    }
    return key
  }
  function origin(node) {
    if(!origins.has(node)) origins.set(node,{
      inputMap:node.inputMap,
      resolve:item=>item.url??sys.relative(item.path,output==='<stdout>'?sys.cwd:sys.dirname(output)),
      source:node.authored??node.source,originalOffset:node.originalOffset,name:node.namespace==='file' && !node.stdin && output!=='<stdout>'
        ?sys.relative(node.path,sys.dirname(output)):node.label})
    return origins.get(node)
  }
  function quote(path) {
    if (path.includes('\0')) throw new Error('CSS paths cannot contain a null character')
    const bytes=inputFor(path,'css',false,false)
    bytes[0]=o.charset==='ascii'?57:56
    return run(env.module,bytes)
  }
  function print(text,node,part) {
    if (!text) return ''
    if(env.legal!=='inline' && /\/\*!|@license|@preserve/.test(text) && !notices.has(node)) notices.set(node,new Set())
    const result=transformWith(env.module,text,{loader:'css',charset:env.options.charset,preserveCSSSemantics:o.preserveCSSSemantics,
      minifyWhitespace:env.compact,minifySyntax:env.syntax,sourcefile:displayPath(node,'log'),logOverride:env.options.logOverride,
      target:env.options.target,supported:env.options.supported,sourcemap:part && o.sourcemap?'external':false},
      false,'Build',undefined,false,false,part,false,undefined,undefined,false,notices.get(node))
    // Only the scan has the original selector positions. The output
    // pass can see the same input inside multiple conditional wrappers.
    for(const warning of result.warnings)
      if(!(env.cssNesting&1) || warning.id!=='unsupported-css-nesting') env.result.warnings.push(warning)
    return result.code
  }

  // Only substitute URL tokens found by the native parser. Use the same
  // surviving edges for metadata and for shifts in the generated map.
  function finish(part) {
    const {text}=part
    if(!text || !files.size && !o.metafile) return text
    const bytes=files.size?encoder.encode(text):undefined
    let pos=0,code=''
    const edits=[]
    for(const {kind,path,start,end} of projectCSSRequests(env.module,text,false)) {
      const asset=kind==='url-token' && files.get(path)
      if(asset) {
        // Lowering can duplicate a token. Bound the actual substitutions
        // before joining them, even if a single short key occurs many times.
        renderedAssetBytes+=asset.bytes
        if(renderedAssetBytes>maxInput) throw new Error('Expanded CSS exceeds 256 KiB')
        code+=decoder.decode(bytes.subarray(pos,start))+asset.text
        edits.push([start,end,asset.bytes])
        pos=end
      }
      if(o.metafile) {
        const item={path:asset?asset.path:path,kind}
        if(!asset && (kind!=='url-token' || !inlineURLs.has(path))) item.external=true
        references.push(item)
      }
    }
    if(!pos) return text
    if(part.points) shiftPoints(part,edits)
    return code+decoder.decode(bytes.subarray(pos))
  }

  function shiftPoints(part,edits) {
    const points=part.points,output=[]
    let j=0,delta=0
    for(let i=0;i<points.length;i+=2) {
      const at=points[i]
      while(j<edits.length && edits[j][1]<=at) {
        const [start,end,size]=edits[j++]
        delta+=size-(end-start)
      }
      if(j<edits.length && edits[j][0]<=at && (edits[j][0]!==at || !edits[j][2]))continue
      output.push(at+delta,points[i+1])
    }
    part.points=output
  }

  function url(dep,path) {
    const suffix=dep.suffix??''
    if(dep.external) return projectExternalPath(env,dep,output)
    if(dep.asset) {
      let target=dep.value
      if(!o.publicPath) {
        const rel=sys.relative(dep.assetOutput,output==='<stdout>'?sys.cwd:sys.dirname(output))
        target=rel.startsWith('../')?rel:'./'+rel
      }
      return assetKey(dep,target+suffix)
    }
    if(dep.loader==='dataurl') return (/[\0-\x1f\x7f]/.test(dep.dataURL)?dep.value:dep.dataURL)+suffix
    if(dep.loader==='text') return 'data:text/plain;base64,'+inlineBase64(dep.source)+suffix
    if(dep.loader==='base64') return 'data:'+projectMime(dep.path)+';base64,'+dep.value+suffix
    if(dep.loader==='binary') return 'data:application/octet-stream;base64,'+bytesBase64(dep.binary)+suffix
    throw new Error('Expected a file or data URL loader for '+path)
  }

  // CSS Cascade §2.1. Register a layer only if the enclosing media and
  // feature conditions hold. Empty named layers still establish order.
  function wrap(text,{layer,supports,media}) {
    if (layer!==undefined) {
      if (text) text='@layer '+layer+'{'+text+'}'
      else if (layer) text='@layer '+layer+';'
    }
    if (text && supports!==undefined) text='@supports ('+supports+'){'+text+'}'
    if (text && media) text='@media '+media+'{'+text+'}'
    return text
  }

  // An external import has to remain at the top level. Never place it
  // inside a conditional rule or after ordinary style rules.
  function external(url,conditions) {
    return '@import '+quote(url)+(conditions?' '+conditions:'')+';'
  }
  let size=0,visits=0
  function add(text) {
    size+=encoder.encode(text).length
    if (size>maxInput) throw new Error('Expanded CSS exceeds 256 KiB')
    return text
  }
  function wrapAll(text,frames) {
    for(let i=frames.length-1;i>=0;i--)text=wrap(text,frames[i])
    return text
  }
  // A qualifier wraps verbatim contents with an opening prefix and a
  // closing brace. Nested anonymous layers may contain several origins.
  function wrappedSpans({frames,spans},base=0) {
    if(!o.sourcemap || !spans?.length)return []
    if(frames.length) {
      const close=frames.reduce((n,f)=>n+Number(f.layer!==undefined)+Number(f.supports!==undefined)+Number(!!f.media),0)
      base+=encoder.encode(wrapAll(' ',frames)).length-1-close
    }
    return base?spans.map(s=>({...s,start:s.start+base,end:s.end+base})):spans
  }
  // All text and URLs stay in the host. Pass numeric identities to the
  // Rattle linker so a filename, string or selector cannot break the frame.
  function order(entries) {
    if(entries.length<2)return 'K'.repeat(entries.length)
    const files=new Map(),groups=new Map(),names=new Map([['',1]])
    function id(map,key) {
      if(key===undefined)return 0
      if(!map.has(key))map.set(key,map.size+1)
      return map.get(key)
    }
    let plan=''
    for(const {node,frames=[],original,opaque,layerText} of entries) {
      const info=node?.cssInfo
      const anonymous=frames.some(f=>f.layer==='')
      const unique=opaque || info?.keep || (original!==undefined && anonymous) ||
        (info?.sensitive && (info.anonymous || anonymous))
      const key=unique?undefined:node??original
      const marker=layerText!==undefined && !anonymous
      const group=marker?'L'+layerText:info?.layers.length?JSON.stringify(info.layers):undefined
      if(marker)plan+='L '
      plan+=id(files,key)+' '+id(groups,group)
      for(const f of frames)plan+=' '+id(names,f.layer)+' '+id(names,f.supports)+' '+id(names,f.media)
      plan+='\n'
      // Do not let pathological graphs make the optional optimization
      // exceed the compiler's input limit.
      if(plan.length>maxInput || entries.length>16384)return 'K'.repeat(entries.length)
    }
    const bytes=inputFor(plan,'css',false,false)
    bytes[0]=247
    const actions=run(env.module,bytes)
    if(actions.length!==entries.length || /[^KAD]/.test(actions))throw new Error('Invalid CSS order')
    return actions
  }

  // CSS Cascade 5 §6.4.3 orders explicit sublayers before a final
  // implicit one. Distinct anonymous child layers cannot be reopened.
  // Keep their file labels when each nonempty piece occupies a separate
  // rank. Never split two sets of rules competing within the same rank.
  function separateLayers(edge,child) {
    if(env.compact || edge.media || edge.supports!==undefined || child.imports.length) return false
    let nested=false,tail=false
    for(const c of child.chunks) {
      if(c.opaque || !c.node?.cssInfo?.plainSheet) return false
      if(!c.text.trim()) continue
      if(tail) return false
      if(!c.frames.length) {tail=true;continue}
      const [f]=c.frames
      if(c.frames.length!==1 || f.layer!=='' || f.media || f.supports!==undefined) return false
      nested=true
    }
    return nested
  }

  function hoist(imports,item,outer) {
    const {layerText}=item
    const frames=outer?.conditions?[outer,...item.frames]:item.frames
    if (item.raw!==undefined) {
      // A conditional group before @import would invalidate later imports.
      if(outer?.conditions && item.hasRules) {
        const url='data:text/css;base64,'+inlineBase64(item.raw)
        imports.push({url,layerText,frames,before:item.before,conditions:outer.conditions,text:add(external(url,outer.conditions))})
      } else imports.push({raw:add(item.raw),layerText,hasRules:item.hasRules,frames,before:item.before})
      return
    }
    let {url,conditions,original}=item
    if (outer?.conditions) {
      if (conditions) {
        // Relative URLs would lose their base in a data URL. Encode
        // fragments, percent escapes and control characters losslessly.
        if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) throw new Error('Nested conditional CSS imports require an absolute external URL')
        const inner=external(url,conditions)
        url=!env.compact && !/[^\x20-\x7e]|#|%[\da-f]{2}/i.test(inner)
          ?'data:text/css,'+inner:'data:text/css;base64,'+inlineBase64(inner)
      }
      conditions=outer.conditions
    }
    imports.push({url,original,layerText,frames,conditions,text:add(external(url,conditions))})
  }

  // Only materialize registrations when an external import has to
  // cross them. A conditional block cannot precede a later @import,
  // so guard the request itself and put any deeper guards in the sheet.
  function register(imports,deferred) {
    for(const {raw,frames,grouped} of deferred) {
      if(!frames.length && !grouped) {
        imports.push({raw:add(raw),layerText:raw,hasRules:true,frames})
        continue
      }
      const payload=wrapAll(raw,frames.slice(1))
      const url=payload?'data:text/css;base64,'+inlineBase64(payload):'data:text/css,'
      const conditions=frames[0]?.conditions??''
      imports.push({url,frames,conditions,text:add(external(url,conditions))})
    }
    deferred.length=0
  }

  let encoding=''
  const active=new Set()
  function visit(node) {
    if (++visits>16384 || active.size>=64) throw new Error('CSS import graph limit exceeded')
    active.add(node)
    const input=encoder.encode(node.source)
    const slice=(a,b)=>decoder.decode(input.subarray(a,b))
    let offset=node.source.startsWith('\uFEFF')?3:0
    let prefix='',body=''
    const imports=[],chunks=[],spans=[],deferred=[]
    let bodyBytes=0
    function append(text,original,fixed=false) {
      if(o.sourcemap && text) {
        const start=bodyBytes
        bodyBytes+=encoder.encode(text).length
        spans.push({start,end:bodyBytes,original,fixed,node:origin(node)})
      }
      body+=add(text)
    }
    if(node.cssInfo.charset){
      const [start,end]=node.cssInfo.charset
      // Check the original spelling and location once, then emit just
      // one encoding declaration for the complete UTF-8 output.
      if(!node.checkedCharset){print(slice(offset,end),node);node.checkedCharset=true}
      encoding='@charset "UTF-8";'
      append(slice(offset,start),offset)
      offset=end
    }
    for (const edge of node.requests) {
      const {start,end,dep,kind,path}=edge
      if (!Number.isInteger(start) || !Number.isInteger(end) || start<offset || end<=start || end>input.length) {
        throw new Error('Invalid CSS dependency range')
      }
      const before=slice(offset,start)
      if (edge===node.requests[0] && kind==='import-rule') prefix=before
      else append(before,offset)
      offset=end
      const suffix=dep.suffix ?? ''
      if (kind==='composes-from' && dep.external) {
        if (dep.path+suffix!==path) throw new Error('Cannot rewrite an external composes path')
        append(slice(start,end),start)
      } else if (kind==='url-token') {
        if(dep.empty) {append('url()',start,true);continue}
        const target=url(dep,path)
        if(o.metafile && !dep.external && !dep.asset)inlineURLs.add(target)
        const token='url('+quote(target)+')'
        // Charge the expanded URL even while the printer holds a short key.
        if(dep.asset) size+=Math.max(0,files.get(target).bytes-token.length)
        append(token,start,true)
      } else if (kind!=='import-rule' && kind!=='composes-from') {
        throw new Error('Unknown CSS dependency kind')
      } else if (dep.external) {
        const path=projectExternalPath(env,dep,output)
        register(imports,deferred)
        hoist(imports,{url:path,original:path,conditions:edge.conditions,frames:edge.conditions?[edge]:[]})
      } else {
        if (dep.empty || active.has(dep)) continue
        if (!dep.css) throw new Error('A CSS import must resolve to a stylesheet')
        const child=visit(dep)
        if (edge.layer==='' && child.imports.length && (child.chunks.some(c=>c.text.trim()) || child.imports.length>1)) {
          throw new Error('Cannot split an anonymous layer across external CSS imports')
        }
        if(child.imports.length) register(imports,deferred)
        for (const item of child.imports) hoist(imports,item,edge)
        // A hoisted import with this qualifier already establishes
        // its layer. Otherwise reserve its position before subsequent
        // external imports, even if the local sheet is empty.
        if(edge.layer!=='' && child.deferred.length) {
          for(const marker of child.deferred) {
            if(edge.conditions)marker.frames.unshift(edge)
            deferred.push(marker)
          }
        } else if(edge.layer && !child.imports.length) {
          deferred.push(edge.media || edge.supports!==undefined
            ?{raw:'',frames:[edge]}:{raw:'@layer '+edge.layer+';',frames:[]})
        }
        if(edge.layer==='' && child.chunks.length>1 && !separateLayers(edge,child)) {
          // Keep every shared anonymous layer in a single block.
          const parts=child.chunks.map(c=>wrapAll(c.text,c.frames)),raw=parts.join('\n')
          const nested=[]
          if(o.sourcemap) {
            let base=-encoder.encode(raw.slice(0,raw.length-raw.trimStart().length)).length
            for(const [i,c] of child.chunks.entries()) {
              for(const span of wrappedSpans(c,base))nested.push(span)
              base+=encoder.encode(parts[i]).length+1
            }
          }
          chunks.push({node:dep,text:add(raw.trim()),frames:[edge],opaque:true,spans:nested})
        } else {
          for(const chunk of child.chunks){
            // Keep the split pieces as distinct import occurrences.
            if(edge.layer==='' && child.chunks.length>1) chunk.opaque=true
            if(edge.conditions)chunk.frames.unshift(edge)
            chunks.push(chunk)
          }
        }
      }
    }
    append(slice(offset),offset)
    const tail={node,text:body,frames:[],spans}
    if (prefix.trim()) {
      if (imports.length) {
        const kind=node.cssInfo.prefixEnd===node.requests[0].start?node.cssInfo.prefix:'other'
        imports.unshift({raw:add(prefix),frames:[],hasRules:!!kind,layerText:kind==='named'?prefix:undefined,
          before:chunks[0]??tail})
      } else {
        if(node.cssInfo.prefix==='named' && node.cssInfo.prefixEnd===node.requests[0].start)
          deferred.unshift({raw:prefix,frames:[]})
        chunks.unshift({text:add(prefix),frames:[]})
      }
    }
    if(node.cssInfo.registration)deferred.push({raw:node.cssInfo.registration,grouped:node.cssInfo.grouped,frames:[]})
    chunks.push(tail)
    active.delete(node)
    return {imports,chunks,deferred}
  }

  const chunks=[],imports=[],deferred=[]
  for(const root of roots) {
    const sheet=visit(root)
    if(sheet.imports.length)register(imports,deferred)
    for(const item of sheet.imports) imports.push(item)
    for(const chunk of sheet.chunks) chunks.push(chunk)
    for(const marker of sheet.deferred)deferred.push(marker)
  }
  const importActions=order(imports)
  // esbuild lifts the leading layer declaration with external imports.
  // Later declarations stay at their sheet's original position, even
  // when a duplicate of that sheet's body wins the reverse order pass.
  // Conservative mode keeps conditional registrations in data URLs so
  // browsers won't ignore an import following a conditional block.
  const registrations=new Map(), retained=[], headerParts=[]
  let leading=''
  for(const [i,item] of imports.entries()) {
    if(importActions[i]==='D') continue
    if(!o.preserveCSSSemantics && item.before && item.layerText!==undefined &&
        item.frames.length===1 && item.frames[0].layer!=='') {
      if(i===0) leading=add(wrapAll(item.layerText,item.frames))
      else {
        const sheet={}
        projectCSSRequests(env.module,item.layerText,false,sheet)
        const entries=registrations.get(item.before)??[]
        entries.push({frames:item.frames,layers:sheet.cssInfo.layers})
        registrations.set(item.before,entries)
      }
    } else retained.push(item)
  }
  let imported=false
  for(let i=0;i<retained.length;i++) {
    const item=retained[i]
    if(item.raw!==undefined) {
      // CSS Cascade 5 §2 also forbids a layer statement *between*
      // imports. Keep it at its original position via a stylesheet URL.
      headerParts.push(imported && item.hasRules?
        external('data:text/css;base64,'+inlineBase64(item.raw),''):item.raw)
      continue
    }
    imported=true
    if(item.layerText!==undefined && item.frames.length===1 && item.frames[0].layer!=='') {
      let payload=item.layerText
      while(i+1<retained.length) {
        const next=retained[i+1]
        if(next.layerText===undefined || next.frames.length!==1 || next.conditions!==item.conditions)break
        payload+=next.layerText
        i++
      }
      if(payload!==item.layerText) {
        headerParts.push(external('data:text/css;base64,'+inlineBase64(payload),item.conditions))
        continue
      }
    }
    headerParts.push(item.text)
  }
  const outputParts=[]
  if(leading)outputParts.push({text:print(encoding+leading,roots[0])})
  const header=print((leading?'':encoding)+headerParts.join(''),roots[0])
  if(header)outputParts.push({text:header})
  const actions=order(chunks)
  let pending=[]
  function flush(){
    if(!pending.length)return
    const text=pending.map(({frames,layers})=>wrapAll(layers.length?'@layer '+layers.join(',')+';':'',frames)).join('')
    if(text)outputParts.push({text:print(add(text),roots[0])})
    pending=[]
  }
  function registerLayers(frames,layers) {
    const prior=pending.at(-1)
    if(prior && prior.frames.length===frames.length && prior.frames.every((f,j)=>f.conditions===frames[j].conditions)){
      for(const layer of layers)prior.layers.push(layer)
    } else pending.push({frames,layers:layers.slice()})
  }
  for(const [i,c] of chunks.entries()) {
    for(const {frames,layers} of registrations.get(c)??[])registerLayers(frames,layers)
    if(actions[i]==='D')continue
    if(actions[i]==='A'){
      let frames=c.frames,layers=c.node.cssInfo.layers
      const anon=frames.findIndex(f=>f.layer==='')
      if(anon>=0){frames=frames.slice(0,anon);layers=[]}
      if(!layers.length) {
        let end=frames.length
        while(end && frames[end-1].layer===undefined)end--
        frames=frames.slice(0,end)
      }
      registerLayers(frames,layers)
      continue
    }
    flush()
    const raw=wrapAll(/^[\t\n\f\r ]*$/.test(c.text)?'':c.text,c.frames)
    if(c.frames.length) add(wrapAll(' ',c.frames))
    const part={spans:wrappedSpans(c)}
    const text=print(raw,c.node??roots[0],c.node?part:undefined)
    let label=''
    if(c.node && !env.compact) {
      const path=displayPath(c.node,'code').replace(/\*\//g,'*\\/').replace(/<\/style/gi,'<\\/style').replace(/[\r\n\f]/g,' ')
      label='/* '+path+' */\n'
    }
    outputParts.push({...part,label,text,node:c.node})
  }
  flush()

  if(env.syntax) {
    const seen=new Set()
    for(let i=outputParts.length-1;i>=0;i--){
      const part=outputParts[i]
      if(!part.node || !part.text || encoder.encode(part.text).length>maxInput)continue
      const input=inputFor(part.text,'css',false,false)
      input[0]=246
      const ranges=run(env.module,input).trim()
      if(!ranges)continue
      const bytes=input.subarray(1)
      let end=bytes.length
      const tail=[],edits=[]
      for(const range of ranges.split('\n').reverse()){
        const [a,b]=range.split(' ').map(Number)
        const rule=decoder.decode(bytes.subarray(a,b))
        if(!seen.has(rule)){seen.add(rule);continue}
        const stop=b+(bytes[b]===10?1:0)
        tail.push(decoder.decode(bytes.subarray(stop,end)))
        edits.push([a,stop,0])
        end=a
      }
      if(tail.length)part.text=decoder.decode(bytes.subarray(0,end))+tail.reverse().join('')
      if(part.points && edits.length)shiftPoints(part,edits.reverse())
    }
  }
  let result='',hasRules=false,pos=0,renderedAssetBytes=0
  const contributions=new Map(),references=[]
  for(const part of outputParts) {
    const {label,node}=part
    const text=finish(part)
    part.text=text
    if(label) {
      const comment=(hasRules?'\n':'')+label
      result+=comment
      if(o.sourcemap)pos+=encoder.encode(comment).length
    }
    part.base=pos
    if(text) {result+=text;hasRules=true}
    const size=o.sourcemap || o.metafile?encoder.encode(text).length:0
    pos+=size
    if(o.metafile && node)contributions.set(node,(contributions.get(node)??0)+size)
  }
  return {notices,code:result,map:o.sourcemap?cssSourceMap(result,outputParts,o):undefined,contributions,imports:references}
}

// Parse a flat ECMA-426 map before using any of its segments. Only map
// metadata is consumed. Source names never cause another file lookup.
function projectMapLines(mappings,sources,names,invalid) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let file=0,row=0,col=0,name=0
  return mappings.split(';').map(line=>{
    if(!line) return []
    let generated=0
    return line.split(',').map(segment=>{
      const fields=[]
      let scale=1,bits=0
      for(const ch of segment){
        const digit=alphabet.indexOf(ch)
        if(digit<0 || scale>2**30 || fields.length>=5) invalid()
        bits+=(digit&31)*scale
        if(bits>0xffffffff) invalid()
        if(digit>=32) scale*=32
        else {
          fields.push(bits&1?-(bits-1)/2:bits/2)
          scale=1
          bits=0
        }
      }
      if(scale!==1 || ![1,4,5].includes(fields.length) || fields[0]<0) invalid()
      generated+=fields[0]
      if(fields.length===1) return {generated}
      file+=fields[1]
      row+=fields[2]
      col+=fields[3]
      if(file<0 || file>=sources.length || row<0 || col<0 || row>0x7fffffff || col>0x7fffffff) invalid()
      const entry={generated,file,row,col}
      if(fields.length===5) {
        name+=fields[4]
        if(name<0 || name>=names.length) invalid()
        entry.name=name
      }
      return entry
    })
  })
}

function projectNativeLines(mappings) {
  return projectMapLines(mappings,[0],[],()=>{throw new Error('Invalid native source map')})
}

function projectInputMap(text,dir,sys) {
  const {version,sources,sourcesContent,sourceRoot='',names=[],mappings}=JSON.parse(text)
  const invalid=()=>{throw new Error('Invalid input source map')}
  if(version!==3 || !Array.isArray(sources) || sources.some(x=>typeof x!=='string') ||
      sourcesContent!=null && (!Array.isArray(sourcesContent) || sourcesContent.some(s=>s!==null && typeof s!=='string')) ||
      !Array.isArray(names) || names.some(x=>typeof x!=='string') ||
      typeof sourceRoot!=='string' || typeof mappings!=='string') invalid()
  if(sourceRoot.length*sources.length>maxInput*4) invalid()
  // The upstream input map reader counts single-field column deltas
  // but omits those entries from its original-position lookup.
  const lines=projectMapLines(mappings,sources,names,invalid).map(line=>line.filter(entry=>entry.file!==undefined))
  return {
    sources:sources.map(s=>{
      const root=sourceRoot?sourceRoot.replace(/\/?$/,'/'):''
      // Source identifiers are metadata, never filesystem read requests.
      // Rebase local file URLs, leaving remote authorities and opaque
      // or malformed URLs verbatim. Do not decode escaped separators.
      if(/^file:\/\/\//i.test(s) && !/[?#\\]|%2f|%5c|%00/i.test(s)) {
        try {
          const url=new URL(s)
          if(!url.host && !url.pathname.startsWith('//'))return {path:sys.absolute(decodeURIComponent(url.pathname),dir)}
        } catch {}
      }
      if(/^[a-z][a-z0-9+.-]*:|^\/\//i.test(s))return {url:s}
      if(/^[a-z][a-z0-9+.-]*:|^\/\//i.test(root)) return {url:root+s}
      return {path:sys.absolute(root+s,dir)}
    }),
    names,sourcesContent,
    lookup(row,col){
      const line=lines[row]
      let a=0,b=line?.length??0
      while(a<b){
        const i=(a+b)>>>1
        if(line[i].generated<=col) a=i+1
        else b=i
      }
      return a?line[a-1]:undefined
    }
  }
}

function projectReadMap(env,node,record) {
  const {sys}=env
  const [start,len]=Array.isArray(record)?record:record.split(' ').slice(1).map(Number)
  const bytes=encoder.encode(node.source)
  const url=new TextDecoder().decode(bytes.subarray(start,start+len))
  function warn(id,text) {
    const level=env.policy?.overrides.get(id)??'warning'
    if(level!=='warning' && level!=='error')return
    const m=projectMessage(text)
    m.id=id
    m.location=sourceLocations(bytes,displayPath(node,'log'))(start,len)
    env.result[level==='error'?'errors':'warnings'].push(m)
  }
  let dir=sys.dirname(node.path),text
  try {
    if(/^data:application\/json[;,]/i.test(url)) text=projectInlineData(url,'json')
    else {
      if(node.stdin || node.namespace!=='file') return
      const name=decodeURIComponent(url.split(/[?#]/,1)[0])
      if(!name || /^[a-z][a-z0-9+.-]*:|^[/\\]|[\\\0]/i.test(name)) return
      // Test parent segments before absolute resolution can collapse
      // excess ".." components at a virtual root.
      let depth=0
      for(const part of (sys.relative(dir)+'/'+name).split('/')){
        if(!part || part==='.') continue
        if(part==='..') {
          if(depth===0) return
          depth--
        } else depth++
      }
      const file=sys.absolute(name,dir),relative=sys.relative(file)
      if(relative==='..' || relative.startsWith('../') || sys.path?.isAbsolute(relative)) return
      const label=JSON.stringify(node.absPaths?.includes('log')?file:relative)
      if(!sys.has(file,true)) {
        const directory=sys.fs?sys.fs.statSync(file,{throwIfNoEntry:false})?.isDirectory():
          Object.hasOwn(env.options.readFile??{},'isDirectory') && env.options.readFile.isDirectory?.(relative)
        if(directory) warn('missing-source-map','Cannot read file '+label+': is a directory')
        return
      }
      dir=sys.dirname(file)
      text=sys.read(file,false,true)
      if(typeof text!=='string') text=new TextDecoder('utf-8',{fatal:true}).decode(text)
      if(encoder.encode(text).length>maxInput) throw new RangeError()
    }
  } catch {warn('missing-source-map','Cannot read the referenced source map');return}
  try {node.inputMap=projectInputMap(text,dir,sys)}
  catch {warn('invalid-source-mappings','Invalid input source map')}
}

function projectRecords(env,node,roots='',live=true,hint='') {
  // Liveness runs on declarations before target lowering has renamed
  // bindings that shadow constructors needed for private storage.
  if(roots && node.storageNames) {
    const end=roots.indexOf('\n')
    const keep=roots.slice(0,end).split(' ').map(name=>node.storageNames.get(name)??name)
    roots=keep.join(' ')+roots.slice(end)
  }
  const config=node.config
  const features=config?(config.features??=compilerFeatures(env.options,'Build',config.compilerOptions,env.frame)):env.features
  const jsx=config?(config.jsx??=jsxHeader(jsxConfig(env.options,config.compilerOptions),'Build')):env.jsx
  const extra=env.frame.extra | (node.tsModule?noAmbiguousLessThan:0) | (env.format==='esm'?0:1<<29) | (node.nodeMode?1<<27:0)
  let annotations=env.annotations
  if(node.hostRequire && env.hostRequire) {
    const paths=annotations||'0\0'
    annotations=(paths[0]==='1'?'3':'2')+env.hostRequire+'\0'+paths.slice(1)
  }
  const definitions=env.injected?.providers.has(node.id)?env.injected.original:env.definitions
  const notices=collectNotices(env,node)
  const input=inputFor(node.source,node.loader,env.compact,true,!!roots,hint?hint+'\n':roots,jsx,node.label,env.syntax,false,
    env.options.charset==='ascii' && !node.loader.endsWith('x'),features | 67108864 | (live?268435456:0),definitions,extra,annotations,env.frame.compat | (hint?2048:0) | (notices?256:0) | (env.omitRuntime?omitLinkedHelpers:0) | (env.format==='cjs'?bundleCommonJS:0) | (env.renamer?.filter?preservePropertyKeys:0),mangleEnumHeader(env.module,node.source,node.loader,env.renamer))
  if(node.loader==='json' && !node.standardJSON) input[input.flagIndex]|=1
  const mapped=!!env.options.sourcemap && !dataLoaders.includes(node.loader)
  if(mapped) input[input.flagIndex]|=64
  const mappedJSON=env.options.sourcemap && node.loader==='json'
  if(mappedJSON) input[input.flagIndex]|=128
  const file=displayPath(node,'log')
  let result=runPass(env.module,input,roots||!live||node.hostRequire?undefined:env.result.warnings,file,
    moduleDiagnostics(env.result.debugMessages && live && !roots && !node.hostRequire?
      {overrides:new Map(),...env.policy,debugMessages:env.result.debugMessages}:env.policy,
      file,node.loader,node.typePoint,env.omitRuntime?'go':'js',config?.strictNote))
  if(notices) result=takeNotices(result,notices)
  const split=result.indexOf('\n\n')
  if (split<0) throw new Error('Missing module header')
  const lines=result.slice(0,split).split('\n').filter(Boolean)
  node.code=result.slice(split+2)
  if(mapped || mappedJSON) {
    const next=node.code.indexOf('\n')
    if(next<0) throw new Error('Missing source map')
    if(mappedJSON) node.jsonPoints=JSON.parse(node.code.slice(0,next))
    else node.mappings=node.code.slice(0,next)
    node.code=node.code.slice(next+1)
    const record=lines.findIndex(line=>line.startsWith('@map '))
    if(record!==-1) {
      const [link]=lines.splice(record,1)
      if(!node.mapChecked) {
        node.mapChecked=true
        projectReadMap(env,node,link)
      }
    }
  }
  if (lines.includes('M') && env.format!=='esm') throw new Error('import.meta is only supported with ESM output')
  if(!live && env.renamer?.filter) node.code=renameJS(env.module,env.renamer,node.code,false,true)
  let storageNames
  const records=lines.filter(line=>{
    if(line.startsWith('@flat ')) {
      const [root,imports,reads,code]=JSON.parse(line.slice(6))
      node.flat={roots:root+'\n'+imports+'\n',lines:reads.split('\n'),code}
      return false
    }
    if(line==='@direct-exports') {node.directExports=true;return false}
    if(line==='@pruned-host') {node.prunedHost=true;return false}
    if(!line.startsWith('@storage '))return line!=='M'
    const [,alias,local]=line.split(' ')
    ;(storageNames??=new Map()).set(alias,local)
    return false
  })
  node.storageNames=storageNames
  return records
}

function projectBindings(node,lines) {
  let edge,site,aliasSite
  const explicit=new Set()
  for (const line of lines) {
    const [type,key,name]=/^[BEX] /.test(line)?moduleBinding(line):line.split(' ')
    if (type==='S') node.esm=true
    else if(type==='@no-exports') node.noExports=true
    else if(type==='D') {
      if(line==='D multiline') {node.jsonMultiline=true;continue}
      const [key,value,stem,offset]=JSON.parse(line.slice(2))
      // Retain every property for the default object, including keys
      // that cannot be exported individually. Duplicate keys keep their
      // insertion order and take their last value.
      const fields=node.jsonFields??=new Map()
      fields.set(key,value)
      if(key==='default' || /[\uD800-\uDFFF]/u.test(key)) continue
      // Escaped aliases denote the same property. Retain its original
      // order, but use the last value even when only this key is live.
      const members=node.jsonMembers??=new Map()
      const local=members.get(key)?.local??'__rb_member'+members.size
      members.set(key,{local,value,stem,offset})
      node.exports.set(key,{local})
    } else if(type==='W') (node.indirect??=[]).push({request:{local:key}})
    else if(type==='T') {
      node.topLevelAwait=true
      if(key!==undefined) node.awaitSite={offset:Number(key),length:5}
    }
    else if(type==='G') node.generatedDefault=key
    else if(type==='H') node.hostRequire=true
    else if(type==='Q') node.conditional=true
    else if(type==='R') node.moduleLoader=node.hostRequire=true
    else if(type==='Y') node.wrapperConflict=true
    else if(type==='U') (node.hostBindings??=new Set()).add(key)
    else if(type==='V') node.importValues=true
    else if(type==='F') (node.inlineFunctions??=new Map()).set(key,name)
    else if(type==='J') node.imports.get(key).unread=true
    else if(type==='Z') (node.namespaceReads??=[]).push(JSON.parse(line.slice(2)))
    else if(type==='P') node.scriptSafe=true
    else if(type==='L') node.literal=JSON.parse(line.slice(2))
    else if(type==='N') (node.injected??=[]).push([Number(key),name])
    else if (type==='C') node.common=true
    else if(type==='@binding') site={offset:Number(key),length:Number(name)}
    else if(type==='@alias') aliasSite={offset:Number(key),length:Number(name)}
    else if (type==='I') {
      edge=JSON.parse(line.slice(2))
      node.requests.push(edge)
    } else if (type==='B') {
      if(node.imports.has(name)) throw new Error('Duplicate binding '+name)
      edge.hint=!edge.bound && key && key.length<=256 && /^[a-zA-Z_$][\w$]*$/.test(key)?key:''
      edge.bound=true
      node.imports.set(name,{edge,key,importedAs:name,site})
      site=undefined
    } else if (type==='E'||type==='X') {
      if(explicit.has(name)) throw new Error('Duplicate export '+name)
      explicit.add(name)
      if(aliasSite) {
        ;(node.aliasSites??=new Map()).set(name,aliasSite)
        aliasSite=undefined
      }
      if(type==='X') edge.bound=true
      node.exports.set(name,type==='E'?{local:key,site}:{edge,key,site})
      site=undefined
    } else if (type==='A') edge.star=true
    else throw new Error('Invalid module record')
  }
  // The transform inserts JSX helpers at the top for standalone output.
  // The bundled module evaluates its own requests first. Keep explicit
  // imports of the runtime at the authored position, even on a cache hit.
  if(node.requests.some(e=>e.jsxRuntime)) node.requests.sort((a,b)=>Number(!!a.jsxRuntime)-Number(!!b.jsxRuntime))
  // Direct eval can access the CommonJS wrapper even when the module
  // never refers to exports or module through a static identifier.
  if(node.importValues && !node.esm && !node.nodeMode && !node.exports.size) node.common=true
  for(const [name,binding] of node.exports) {
    if(node.imports.has(binding.local)) node.exports.set(name,node.imports.get(binding.local))
  }
}

// Each gap matches a path component, or any number of components if
// preceded by '/'. Keep candidate offsets instead of backtracking through
// a regular expression generated from user-controlled source text.
function projectMatchPath(path,parts,deep) {
  if(!path.startsWith(parts[0]) || !path.endsWith(parts.at(-1))) return false
  let at=new Set([parts[0].length])
  for(let i=1;i<parts.length;i++){
    const next=new Set(), recursive=deep[i-1]
    let available=false
    for(let j=0;j+parts[i].length<=path.length;j++){
      if(!recursive && path[j-1]==='/') available=false
      if(at.has(j)) available=true
      if(available && (recursive!==2 || !j || path[j-1]==='/') && path.startsWith(parts[i],j)) next.add(j+parts[i].length)
    }
    if(!next.size) return false
    at=next
  }
  return at.has(path.length)
}

function projectPaths(env,resolveDir,parts,deep) {
  const {sys,options:o}=env
  const prefix=parts[0].slice(0,parts[0].lastIndexOf('/')+1)
  const folder=sys.absolute(prefix,resolveDir)
  const recurse=deep.some(Boolean) || parts.slice(1).some(s=>s.includes('/'))
  const paths=[]
  function consider(name) {
    if(name && !name.includes('\\') && projectMatchPath(prefix+name,parts,deep)) paths.push(prefix+name)
  }
  if(sys.virtual && !(o.readFile && Object.hasOwn(o.readFile,'readDir') && typeof o.readFile.readDir==='function')) {
    // The internal resolver infers directories from an exhaustive map
    // of file names. Public virtual inputs can have empty directories
    // even if no file in the map has that prefix.
    let exists=!env.closedFileMap || folder===sys.cwd
    for(const file of Object.keys(o.files??{})){
      const name=sys.relative(sys.absolute(file),folder)
      if(name && name!=='..' && !name.startsWith('../')) {
        exists=true
        consider(name)
      }
    }
    if(!exists) return
  } else {
    const directories=['']
    for(const relative of directories) {
      projectCheck(env.state)
      const dir=sys.absolute(relative,folder)
      let entries
      try {
        if(sys.fs) {
          sys.watch(dir,true)
          entries=sys.fs.readdirSync(dir,{withFileTypes:true})
        } else {
          const name=sys.relative(dir)
          if(name==='..' || name.startsWith('../') || sys.path?.isAbsolute(name))
            throw new Error('Input escapes working directory')
          entries=o.readFile.readDir(name)
        }
      } catch(e) {
        if(e?.code!=='ENOENT' && e?.code!=='ENOTDIR') throw e
      }
      // An absent starting directory is a resolution error. A child
      // which disappeared during traversal simply has no candidates.
      if(entries===undefined) {
        if(!relative) return
        continue
      }
      for(const entry of entries) {
        if(++env.globVisits>65536) throw new Error('Import pattern traversal limit exceeded')
        if(!entry.name || /[\\/\0]/.test(entry.name) || entry.name==='.' || entry.name==='..') continue
        const name=relative+entry.name
        if(entry.isFile()) consider(name)
        else if(recurse && entry.isDirectory() && !entry.isSymbolicLink()) {
          if(name.split('/').length>64) throw new Error('Import pattern nesting limit exceeded')
          directories.push(name+'/')
        }
      }
    }
  }
  return paths.sort()
}

function projectGlobPattern(parts) {
  let pattern=parts[0]
  for(let i=1;i<parts.length;i++)pattern+=(parts[i-1].endsWith('/')?'**/*':'*')+parts[i]
  return pattern
}

function projectGlob(env,node,request) {
  const parts=request.segments
  if(!node.resolveDir) throw new Error('Relative import pattern needs a resolve directory')
  const key=JSON.stringify([request.kind,request.phase,parts,projectAttrKey(request)])
  const groups=node.patterns??=new Map()
  if(groups.has(key)){
    node.indirect.push({request,matches:groups.get(key)})
    return []
  }
  const paths=projectPaths(env,node.resolveDir,parts,parts.slice(0,-1).map(s=>s.endsWith('/')))
  const matches=(paths??[]).map(path=>({kind:request.kind,phase:request.phase,with:request.with,assert:request.assert,
    local:request.local,glob:true,pattern:request,offset:request.offset,length:request.length,path}))
  groups.set(key,matches)
  ;(node.indirect??=[]).push({request,matches})
  if(!matches.length) {
    const pattern=JSON.stringify(projectGlobPattern(parts))
    const call=request.kind==='dynamic-import'?projectImportCall(request,pattern):'require('+pattern+')'
    if(!paths) {
      env.result.errors.push(projectProblem(node,request,'Could not resolve '+call))
      return matches
    }
    const id='empty-glob', level=env.policy?.overrides.get(id)??'warning'
    if(level==='error'||level==='warning') {
      const message=projectProblem(node,request,'The glob pattern '+call+' did not match any files')
      message.id=id
      env.result[level==='error'?'errors':'warnings'].push(message)
    }
  }
  return matches
}

function projectAttributeText(attrs,dynamic=false,layout) {
  if(!dynamic && layout) return layout
  const quote=s=>"'"+JSON.stringify(s).slice(1,-1).replaceAll("'","\\'").replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')+"'"
  return '{ '+Object.entries(attrs).map(([k,v])=>(dynamic && k==='__proto__'?"['__proto__']":/^[$a-zA-Z_][$\w]*$/.test(k)?k:quote(k))+': '+quote(v)).join(', ')+' }'
}

// Resolve inject files like entry points, using the same hooks, module
// cache and watch list. An injected module never imports itself.
function* projectInject(env) {
  const {options:o,sys,result,bundle}=env
  const providers=new Set(), seen=new Set(), items=[]
  const linker=bundle?env:{...env,bundle:true,format:'iife',passInject:!o.format||o.format==='esm',compact:true,graph:new Map(),labels:new Map(),loading:new Map(),
    options:{...o,sourcemap:false,globalName:undefined}}
  for(let path of o.inject) {
    const namespace=sys.has(sys.absolute(path))?'file':''
    if(namespace && !/^(?:\.{1,2}[/\\]|[/\\]|[a-z]:[/\\])/i.test(path)) path='./'+path
    const ref=yield* projectResolve(linker,{path,namespace,kind:'entry-point',with:{},
      importer:'',resolveDir:sys.cwd,pluginData:undefined},result)
    if(!ref || result.errors.length) return
    if(ref.external) throw new Error('The injected path '+JSON.stringify(path)+' cannot be marked as external')
    const dep=yield* projectVisit(linker,ref)
    if(result.errors.length) return
    if(dep.css) throw new Error('Invalid inject loader: '+dep.loader)
    if(dep.loader==='copy' && !bundle) throw new Error('Cannot inject '+JSON.stringify(displayPath(dep,'log'))+
      ' with the "copy" loader without bundling enabled')
    providers.add(dep)
  }
  // Injection needs export names before parsing the entries. If a later
  // require can still switch a package entry, retain the unlinked records
  // so the final graph resolves star exports and live bindings together.
  const provisional=bundle && linker.pendingLinks?.some(n=>n.requests.some(e=>e.fallback))
  const records=provisional?linker.pendingLinks.map(node=>({node,imports:new Map(node.imports),exports:new Map(node.exports)})):[]
  projectLinkModules(linker)
  for(const dep of providers) {
    for(const [key,binding] of dep.exports) {
      if(!binding || key==='default' || seen.has(key)) continue
      seen.add(key)
      items.push({dep,key})
    }
  }
  for(const {node,imports,exports} of records) {
    node.imports=imports
    node.exports=exports
    delete node.origins
    delete node.dynamicStar
    linker.pendingLinks.push(node)
  }
  const edges=new Map()
  for(const dep of providers) edges.set(dep,{path:dep.path,dep,kind:'import-statement',with:{},bound:true})
  // Replaying an injected provider or any dependency of that provider
  // must use the original defines, before injection was installed.
  const injected={edges,items,providers:new Set(linker.graph.keys()),original:env.definitions}
  // Both pass-through and bundled scans can report writes to injected
  // bindings. Keep the declaration site in its original source file.
  env.injectedSites=new Map()
  for(const {dep,key} of items) {
    const binding=dep.exports.get(key)
    const site=dep.aliasSites?.get(key)??(binding?.local?binding.site:undefined)
    if(site) env.injectedSites.set(key,{dep,site})
  }
  let initializer=''
  // A sole literal with no other statements cannot change after the
  // module is initialized. All other reads go through live getters.
  const literals=!bundle && [...providers].every(dep=>dep.literal && !dep.requests.length) &&
    items.every(({dep,key})=>dep.exports.get(key).local===dep.literal.name)
  // A direct re-export contributes a native import. Keep any
  // independent local statements in the original provider's position.
  // A separate edge view avoids mutating the linked graph or triggering
  // an extra load when several entries use the same provider.
  const forwarded=new Set(),locals=new Map()
  if(!bundle) {
    const exportedEdges=new Set(items.map(({dep,key})=>dep.exports.get(key).edge))
    for(const [dep,edge] of edges) {
      if(!dep.passInject || !dep.requests.every(e=>e.dep.external && !e.dep.namespace && exportedEdges.has(e))) {
        locals.set(dep,edge)
        continue
      }
      forwarded.add(dep)
      if(dep.code.trim()) {
        const exports=new Map([...dep.exports].filter(([,binding])=>binding.local))
        const local={...dep,requests:[],exports,origins:new Map()}
        for(const [key,{local:name}] of exports) local.origins.set(key,{node:local,name})
        locals.set(dep,{...edge,dep:local})
      }
    }
  }
  const pass=!bundle && forwarded.size>0 && !locals.size
  if(bundle) env.injected=injected
  else if(!pass && !literals) {
    const root={label:'<inject>',code:'',esm:true,requests:[...locals.values()],imports:new Map(),exports:new Map()}
    // Slot numbers belong to the whole injection list, so a skipped
    // re-export cannot shift the live getters for local declarations.
    for(const [i,{key,dep}] of items.entries()) if(!forwarded.has(dep) || dep.exports.get(key).local)
      root.exports.set('v'+i,{edge:locals.get(dep),key})
    initializer=projectJS(linker,root,'<stdout>',projectReachable(root,o.treeShaking!==false,o.ignoreAnnotations)).trimEnd()
  }
  if(forwarded.size) initializer='@imports\n'+initializer
  const header=env.definitions || '0\0'
  if(initializer.includes('\0')) throw new Error('Invalid null byte in injected code')
  let text=initializer+'\0'
  for(const {dep,key} of items) {
    const forward=forwarded.has(dep) && dep.exports.get(key).edge?dep.exports.get(key):undefined
    const value=forward?JSON.stringify(forward.key)+'\n'+forward.edge.dep.path+forward.edge.dep.suffix:literals?dep.literal.value:''
    if(key.includes('\0') || value.includes('\0')) throw new Error('Invalid null byte in injected code')
    text+=key+'\0'+value+'\0'
    if(text.length>maxInput) throw new Error('Too much inject data')
  }
  if(encoder.encode(text).length>maxInput) throw new Error('Too much inject data')
  const prefix=String.fromCharCode(header.charCodeAt(0)+4)
  const rest='\0'+header.slice(1)
  env.definitions=prefix+text+rest
  if(bundle) injected.direct=prefix+'@links'+text+rest
  else if(!pass && !literals && (!o.format || o.format==='esm') &&
      !o.keepNames && !o.sourcemap && !o.metafile && !o.preserveFormatting &&
      !env.renamer?.pairs && !env.renamer?.identifiers &&
      [...providers].every(dep=>forwarded.has(dep) || !dep.requests.length && !dep.common && !dep.topLevelAwait &&
        !dep.data && !dep.css && !dep.indirect && !dep.importValues)) {
    injected.forwarded=forwarded
    injected.direct=prefix+'@links\0'+items.map(({key})=>key+'\0\0').join('')+rest
    env.localInject=injected
  }
}

// Pass-through injection can share the native scope linker for local
// leaves and native re-exports. Never resolve the entry's own dependencies.
// A refusal to share scope keeps the isolated provider initializer.
function projectLocalInject(env,node) {
  const injected=env.localInject
  if(!injected || injected.providers.has(node.id) || !['js','jsx','ts','tsx'].includes(node.loader) || node.source.startsWith('#!')) return
  const entry={...node,requests:[],imports:new Map(),exports:new Map(),origins:new Map()}
  const context={...env,bundle:true,format:'esm',injected,definitions:injected.direct,
    options:{...env.options,treeShaking:env.options.treeShaking===true}}
  try {
    projectBindings(entry,projectRecords(context,entry,'',false))
    if(entry.requests.length || entry.exports.size || entry.common || entry.esm || entry.topLevelAwait ||
        entry.indirect || entry.importValues || projectPrologue(env.module,entry.code).directives.length) return
    projectInjectBindings(injected,entry)
    const graph=projectReachable(entry,env.options.treeShaking===true,env.options.ignoreAnnotations)
    const modules=[...injected.edges.keys()].filter(dep=>graph.needed.has(dep))
    // A retained static import puts an otherwise plain entry in module
    // scope. Preserve the entry's own lexical declarations and names.
    if(modules.some(dep=>injected.forwarded.has(dep) && dep.requests.some(edge=>graph.edges.has(edge)))) {
      entry.esm=true
      context.injectedAliases=new Map()
      for(const [alias,{key,edge}] of entry.imports) {
        let aliases=context.injectedAliases.get(edge.dep)
        if(!aliases) context.injectedAliases.set(edge.dep,aliases=new Map())
        aliases.set(key,alias)
      }
    }
    modules.push(entry)
    return projectScopeBundle(context,entry,modules,graph,'<stdout>',dep=>jsQuoted(dep.path+dep.suffix))
  } catch(error) {
    if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
  }
}

function projectInjectBindings({edges,items},node) {
  node.requests=[...edges.values(),...node.requests]
  for(const [slot,name] of node.injected??[]) {
    const {key,dep}=items[slot]
    node.imports.set(name,{edge:edges.get(dep),key,injected:true})
  }
}

// Isolated factories still need entry-specific tree shaking. Resolve the
// used public names to actual declarations before asking the native parser
// to prune a leaf. Never replace the shared provider's original body.
function projectInjectedBody(env,node,keys) {
  const o=env.options
  if(!env.injected?.edges.has(node) || o.treeShaking===false || o.sourcemap || o.metafile ||
      o.preserveFormatting || !node.esm || node.common || node.data || node.css ||
      node.indirect || node.importValues || node.requests.length || node.topLevelAwait) return node
  const keep=new Set()
  for(const name of keys) {
    const local=node.exports.get(name)?.local
    if(!local) return node
    keep.add(local)
  }
  const copy={...node}
  projectRecords(env,copy,[...keep].join(' ')+'\n\n')
  return copy
}

// Keys are decoded for matching, but diagnostics need the original
// spelling, including quotes and any escapes in either token.
function projectAttributeSite(edge,key,part) {
  const sites=(edge?.pattern??edge)?.attributeSites
  if(!sites || !Object.hasOwn(sites,key)) return edge
  const [offset,length,start,size]=sites[key]
  if(part==='value') return {offset:start,length:size}
  return {offset,length:part==='key'?length:start+size-offset}
}

// Assertions validate a request after loading. Checking only a cache miss
// would skip assertions following an ordinary import of the same module.
// TypeScript's erased bindings have already been discarded by the parser.
function projectCheckAssertions(env) {
  const id='assert-type-json'
  for(const node of env.graph.values()) {
    if(!node.requests.some(edge=>edge.assert?.type==='json')) continue
    function check(binding,name,site,warning) {
      const edge=binding?.edge
      if(edge?.assert?.type!=='json' || name===null || name==='default') return
      const level=warning?env.policy?.overrides.get(id)??(projectDependency(node.path)?'debug':'warning'):'error'
      const list=projectLogList(env.result,level)
      if(!list) return
      const key=JSON.stringify(name)
      const message=projectProblem(node,site??edge,warning?
        'Non-default import '+key+' is undefined with a JSON import assertion':
        'Cannot use non-default import '+key+' with a JSON import assertion')
      if(warning) message.id=id
      message.notes.push({text:'The JSON import assertion is here:',
        location:projectRequestLocation(node,projectAttributeSite(edge,'type'))},
        {location:null,text:'You can either keep the import assertion and only use the "default" import, or you can remove the import assertion and use the '+key+' import.'})
      list.push(message)
    }
    for(const binding of new Set([...node.imports.values(),...node.exports.values()]))
      check(binding,binding.key,binding.site,false)
    for(const [local,name,offset,length] of node.namespaceReads??[])
      check(node.imports.get(local),name,{offset,length},true)
    for(const edge of node.requests) {
      const dep=edge.dep
      if(edge.assert?.type!=='json' || dep.external || dep.loader==='json' || dep.loader==='copy') continue
      const message=projectProblem(node,edge,'The file '+JSON.stringify(displayPath(dep,'log'))+
        ' was loaded with the '+JSON.stringify(dep.loader)+' loader')
      message.notes.push({text:'This import assertion requires the loader to be "json" instead:',
        location:projectRequestLocation(node,projectAttributeSite(edge,'type'))},
        {location:null,text:'You need to either reconfigure esbuild to ensure that the loader for this file is "json" or you need to remove this import assertion.'})
      env.result.errors.push(message)
    }
  }
}

// A native parser error belongs to one module. Let sibling scans finish
// before returning the diagnostics, without running more file callbacks.
function projectParseError(env,node,error) {
  if(!(error instanceof SyntaxError) || !error.errors?.length) throw error
  if(env.injectedSites) for(const item of error.errors) {
    const key=injectionDiagnostics.get(item),origin=env.injectedSites.get(key)
    if(!origin) continue
    const {dep,site}=origin
    const text='The symbol '+JSON.stringify(key)+' was exported from '+JSON.stringify(displayPath(dep,'log'))+' here:'
    item.notes.push({text,location:projectRequestLocation(dep,site)})
  }
  projectError(env.result,error)
  node.loading=false
}

function* projectVisit(env,ref,depth=0,kind,importer,request) {
  const {sys,hooks,result,options:o,state}=env
  projectCheck(state)
  const id=projectId(ref)
  if (env.graph.has(id)) {
    const existing=env.graph.get(id)
    if(existing.loading && existing.css && kind!=='import-rule' && kind!=='composes-from') throw new Error('Circular CSS import at '+ref.path)
    return existing
  }
  if (depth>=64 || env.graph.size>=4096) throw new Error('Module graph limit exceeded')
  const node={...ref,id,requests:[],imports:new Map(),exports:new Map(),loading:true,code:''}
  node.label=projectLabel(sys,node)
  if(node.namespace==='file' && !node.stdin && !node.inline) node.absPaths=o.absPaths
  if(ref.inline) {
    const label=ref.path.replace(/\n/g,'\\n')
    node.label='<'+(label.length>64?label.slice(0,64)+'...':label)+'>'
  }
  const prior=env.labels.get(node.label)
  if(prior) {
    for(const item of [prior,node]) if(!item.disambiguated && Object.keys(item.with??{}).length) {
      item.label+=' with '+projectAttributeText(item.with)
      item.disambiguated=true
    }
  } else env.labels.set(node.label,node)
  env.graph.set(id,node)
  if(node.external) {
    node.loading=false
    return node
  }
  if (ref.namespace==='file' && !ref.stdin) sys.watch(ref.path)
  // A disabled dependency is an empty CommonJS factory. Its cached
  // exports object is shared by require and the default ES import.
  if(ref.disabled) {
    node.loader='js'
    node.source=''
    node.common=true
    node.bytes=0
    node.loading=false
    return node
  }
  const supplied=ref.stdin ?? (hooks ? yield hooks.onLoad(ref,result) : undefined)
  const custom=supplied ?? (ref.inline?{contents:projectInlineData(ref.path,ref.inline),loader:ref.inline}:undefined)
  projectCheck(state)
  sys.watchPlugin(custom)
  if (result.errors.length) return
  let contents=custom?.contents
  const fromFile=contents===undefined && ref.namespace==='file' && !ref.stdin
  if (fromFile) {
    contents=sys.read(ref.path)
    // Editors may truncate before writing. Retry recent empty disk inputs
    // with the usual size, path and descriptor checks. Bound the wait so
    // intentional empty files still replace the previous output.
    for(let i=0;state.watching && i<emptyReadRetries && sys.freshEmpty.has(contents);i++) {
      yield new Promise(resolve=>setTimeout(resolve,watchInterval))
      projectCheck(state)
      contents=sys.read(ref.path,true)
    }
  }
  if (contents===undefined) throw new Error('No loader is configured for "'+displayPath(node,'log')+'"')
  if (typeof contents!=='string' && !(contents instanceof Uint8Array)) throw new Error('Expected text or bytes for '+displayPath(node,'log'))
  node.loader=custom?.loader ?? (fromFile ? projectLoader(o,ref.path) : 'js')
  if(node.loader==='default') node.loader=projectLoader(o,ref.path)
  function invalidLoad(text,detail,site=request) {
    env.graph.delete(id)
    result.errors.push(projectProblem(importer,site,text,detail))
  }
  // Built-in file and data URL loaders honor import attributes.
  // Plugin-provided contents and runtime copy imports are independent.
  // Data URL load failures remain attached to the inline source literal.
  if((fromFile || ref.inline && !supplied) && node.loader!=='copy') for(const [key,value] of Object.entries(ref.with??{})) {
    if(key!=='type') return invalidLoad('Importing with the '+JSON.stringify(key)+' attribute is not supported',
      undefined,ref.inline?request:projectAttributeSite(request,key,'key'))
    if(value==='json') {node.loader='json';node.standardJSON=true}
    else if(value==='text') node.loader='text'
    else if(value==='bytes') node.loader='binary'
    else return invalidLoad('Importing with a type attribute of '+JSON.stringify(value)+' is not supported',
      undefined,ref.inline?request:projectAttributeSite(request,key,'value'))
  }
  if(node.loader===tsModuleLoader) {node.tsModule=true;node.loader='ts'}
  if(!node.loader) {
    const path=displayPath(node,'log'),ext=/\.[^./\\]*$/.exec(node.path)?.[0]
    if(!ext) return invalidLoad('Do not know how to load path: '+path)
    return invalidLoad('No loader is configured for '+JSON.stringify(ext)+' files: '+path,
      'Do not know how to load path: '+path)
  }
  node.resolveDir=custom?.resolveDir ? sys.absolute(custom.resolveDir) :
    ref.namespace==='file' && !ref.stdin ? sys.dirname(ref.path) : ''
  node.pluginData=custom?.pluginData
  node.pluginName=custom?.pluginName??ref.pluginName
  // Empty inputs have the same bindings as an empty JS script. Retain
  // the loader identity for CSS imports and discard bytes before decoding.
  if(node.loader==='empty') {
    node.empty=true
    node.loader='js'
    contents=''
  }
  node.bytes=typeof contents==='string'?encoder.encode(contents).length:contents.length
  if (projectData(env,node,contents)) {
    node.loading=false
    return node
  }
  // TextDecoder consumes a leading UTF-8 BOM when reading bytes. Apply
  // the same rule exactly once when a virtual file supplies a string.
  node.source=typeof contents==='string'?
    node.loader==='text' && contents.startsWith('\uFEFF')?contents.slice(1):contents:
    new TextDecoder('utf-8',{fatal:true}).decode(contents)
  node.css=['css','local-css','global-css'].includes(node.loader)
  if (node.loader==='local-css'||node.loader==='global-css') projectLocalCSS(env,node)
  if(!node.css) node.config=env.configFor(ref.namespace==='file' && !ref.stdin ? sys.dirname(ref.path) : '')
  if (!env.bundle) {
    const loader=node.css?'css':node.loader
    let transformed
    try {
      transformed=transformWith(env.module,node.source,projectTransformOptions(o,loader,displayPath(node,'log'),node.config),false,'Build',env.definitions,node.tsModule,node.nodeMode,node.sheet && o.sourcemap?{local:node}:undefined,env.omitRuntime,node.typePoint,node.config?.strictNote,env.renamer.filter && env.renamer,collectNotices(env,node))
    } catch(error) {
      // A pass-through transform performs its own output checks. Keep
      // these separate until all entry files have parsed successfully.
      if(!error.errors?.length || !error.errors.every(item=>linkDiagnostics.has(item)))
        return projectParseError(env,node,error)
      ;(env.linkErrors??=[]).push(...error.errors)
      result.warnings.push(...error.warnings)
      node.loading=false
      return node
    }
    node.code=projectLocalInject(env,node)??projectReexports(env,node)??transformed.code
    node.map=transformed.map
    if(env.convertPreserve && !node.css && !dataLoaders.includes(loader) && node.code.includes('export'))
      node.code=projectExternalEdit(env,(env.compact?'strip 1':'strip 0')+node.code)
    if(result.metafile && node.css) {
      // The printer emits @import rules in the output prelude. The
      // remaining rules contribute to the input's bytesInOutput count.
      const requests=projectCSSRequests(env.module,node.code,false)
      const bytes=encoder.encode(node.code)
      let count=bytes.length
      node.outputImports=requests.map(({path,kind,start,end})=>{
        if(kind==='import-rule') count-=end-start+(bytes[end]===10?1:0)
        return {path,kind,external:true}
      })
      node.ruleBytes=count
    }
    const nodeCJS=o.format==='cjs' && o.platform==='node'
    if((result.metafile || nodeCJS) && !node.css && !dataLoaders.includes(loader)) {
      // Keep the input's format separate from conversion of the output.
      // Discovery never resolves or loads dependencies in pass-through mode.
      const input={...node,requests:[],imports:new Map(),exports:new Map()}
      try {
        projectBindings(input,projectRecords({...env,format:'esm'},input,'',false))
        node.esm=input.esm
        node.common=input.common
        if(nodeCJS && input.esm && !input.common) node.nodeHint=projectNodeAnnotation(env,input)
        if(!o.format || o.format==='esm') {
          node.outputExports=input.common?(o.format==='esm'?['default']:[]):[...input.exports.keys()].sort()
          node.outputImports=input.requests.filter(e=>e.path!==undefined).map(({path,kind,with:attrs})=>({
            path,kind,external:true,...(attrs && Object.keys(attrs).length?{with:attrs}:{})
          }))
        }
      } catch(error) {
        // A valid transform may require syntax unsupported by the bundler.
        if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
      }
    }
    result.warnings.push(...transformed.warnings)
  } else {
    if(node.css) node.requests=projectCSSRequests(env.module,node.source,!!node.sheet,node,env)
    else {
      // A single named import can predict the flat linker's roots. The
      // complete graph still decides liveness and resolves every edge.
      const hint=request?.hint && env.bundle && o.treeShaking!==false && !o.sourcemap &&
        !env.compact && !env.syntax && !env.omitRuntime && !env.injected && !env.definitions &&
        !env.renamer?.filter && !env.renamer?.identifiers && !env.renamer?.pairs &&
        node.source.length<=16384 && (node.loader==='tsx' || node.loader==='ts')?request.hint:''
      try {projectBindings(node,projectRecords(env,node,'',true,hint))}
      catch(error) {return projectParseError(env,node,error)}
      if(node.requests.some(e=>e.segments)) node.requests=node.requests.flatMap(e=>e.segments?projectGlob(env,node,e):[e])
      if(result.errors.length) return
      node.data=dataLoaders.includes(node.loader)
    }
    if(env.passInject && depth===0 && !node.css && node.requests.length && node.exports.size &&
        !node.common && !node.indirect && !node.topLevelAwait && (!node.code.trim() || !node.imports.size)) {
      const bindings=[...node.exports.values()]
      const reexports=new Set(bindings.filter(b=>b.edge && typeof b.key==='string').map(b=>b.edge))
      if(bindings.every(b=>b.local || reexports.has(b.edge) && typeof b.key==='string') &&
          node.requests.every(e=>reexports.has(e) && e.kind==='import-statement' && !e.star && !e.assert && !e.phase &&
            !Object.keys(e.with??{}).length)) node.passInject=true
    }
    env.loading.set(JSON.stringify([ref.namespace,ref.path]),node)
    // Resolve once per importer. Legacy assertions affect the spelling of
    // external imports, but only "with" attributes affect plugin resolution.
    const resolutions=new Map()
    // A failed reference does not invalidate independent requests in this
    // module. Hold their diagnostics until this scan finishes. Never link
    // an incomplete graph or continue through a failed plugin invocation.
    const issues=[],reported=new Set()
    // An async context has a hooks object even with no file callbacks.
    // Only active resolvers or loaders can observe extra requests.
    const stopOnFailure=hooks?.hasFileHooks || !!o.readFile
    try {
      for(const edge of node.requests) {
        const key=JSON.stringify([edge.kind,edge.path,projectAttrKey(edge)[0]])
        let resolved=resolutions.get(key)
        if(resolved===null) continue
        if(!resolved || resolved.unresolved && !edge.optional) {
          const args={kind:edge.kind,path:edge.path,with:edge.with??{},namespace:ref.namespace,
            importer:ref.path,resolveDir:node.resolveDir,pluginData:node.pluginData}
          // Cache the lookup independently of error handling at a call
          // site. Report a missing dependency at its first mandatory use.
          if(resolved) result.errors.push(projectUnresolved(env,args,edge,resolved.failureNotes))
          else resolved=yield* projectResolve(env,args,result,edge.optional,edge)
          if(!resolved || result.errors.length) {
            if(stopOnFailure || !result.errors.length || issues.length+result.errors.length>4096) return
            resolutions.set(key,null)
            issues.push(...result.errors.splice(0))
            continue
          }
          resolutions.set(key,resolved)
        }
        if(edge.phase) {
          if(env.format!=='esm' || !resolved.external) {
            if(issues.length>=4096) return
            const site=edge.pattern??edge
            if(!reported.has(site)) {
              reported.add(site)
              const name=edge.phase==='source'?'source phase imports':'deferred imports'
              const text=env.format==='esm'?'Bundling with '+name+' is not supported unless they are external':
                'Bundling '+name+' with the '+JSON.stringify(env.format)+' output format is not supported'
              issues.push(projectProblem(node,site,text,'Import phase '+JSON.stringify(edge.phase)+' requires an external path and ESM output'))
            }
            continue
          }
          resolved={...resolved,phase:edge.phase}
        }
        if(resolved.external && edge.assert) resolved={...resolved,assert:edge.assert}
        if(resolved.secondary) {
          const main=resolved.secondary
          edge.fallback=projectId({...resolved,...main,namespace:main.disabled?'disabled':'file'})
        }
        edge.dep=yield* projectVisit(env,resolved,depth+1,edge.kind,node,edge)
        if(result.errors.length) {
          if(stopOnFailure || result.errors.length+issues.length>4096) return
          issues.push(...result.errors.splice(0))
          continue
        }
        // Copy assets are loaded once, but each distinct assertion needs
        // its own host import. Never attach it to the cached loader node.
        if(edge.assert && edge.dep.loader==='copy') {
          const variants=edge.dep.assertions??=new Map()
          const key=JSON.stringify(projectAttrKey(edge)[1])
          if(!variants.has(key)) variants.set(key,{...edge.dep,assert:edge.assert})
          edge.dep=variants.get(key)
        }
        if(!node.css && edge.dep.css && !o.outfile && !o.outdir) {
          const path=displayPath(edge.dep,'log')
          const message='Cannot import '+JSON.stringify(path)+' into a JavaScript file without an output path configured'
          issues.push(projectProblem(node,edge,message))
          continue
        }
        if(!node.css && edge.dep.css && !edge.dep.classes && (edge.local || edge.bound)) {
          edge.dep.styleStub=true
          if(edge.kind==='import-statement') {
            // Plain CSS exports an empty default object. Named selectors
            // only exist for stylesheets with local CSS modules.
            edge.dep.styleNamespace=true
            edge.dep.exports.set('default',{local:'__rb_styles'})
            edge.dep.classCode='var __rb_styles={};'
          }else edge.dep.classCode??=''
        }
      }
    } finally {
      if(issues.length) {
        // Static bindings and calls are recorded in separate passes.
        // Restore their order within the importing file.
        const first=issues[0].location
        if(first && issues.every(m=>m.location?.file===first.file))
          issues.sort((a,b)=>a.location.line-b.location.line || a.location.column-b.location.column)
        result.errors.unshift(...issues)
      }
    }
    if(result.errors.length) return
    if(node.css) node.code=node.source
    else {
      if(env.injected && !node.data) projectInjectBindings(env.injected,node)
      ;(env.pendingLinks??=[]).push(node)
    }
  }
  node.loading=false
  return node
}

// Wait for all entries before selecting the fallback. Keep this decision
// on the request, not the shared module, so an explicit file import still
// refers to its own file. The graph key includes suffix and attributes.
// Keep CSS source locations on the decoded local names. Bound the size of
// the typo index independently of the number of namespace property reads.
function cssNameSuggestion(sheet,name) {
  return sheet.locals.get(projectNameSuggestion(sheet,name,sheet.locals))
}

function projectNameSuggestion(sheet,name,entries) {
  if(name.length>128) return
  if(!sheet.typos) {
    const index=sheet.typos=new Map()
    for(const key of [...entries.keys()].sort()) {
      if(key.length>128 || encoder.encode(key).length<=3) continue
      if(index.size>32768) break
      const chars=Array.from(key)
      for(let i=0;i<chars.length;i++) index.set(chars.slice(0,i).concat(chars.slice(i+1)).join(''),key)
    }
  }
  let match=sheet.typos.get(name)
  const chars=Array.from(name)
  for(let i=0;!match && i<chars.length;i++) match=sheet.typos.get(chars.slice(0,i).concat(chars.slice(i+1)).join(''))
  if(match) return match
}

// Error locations use source tokens, not the regenerated module body.
// The two origins of a star conflict can belong to different files.
function projectConflictNotes(dep,name) {
  return (dep.conflicts?.get(name)??[]).map(({node,name:local},i)=>{
    const binding=[...node.exports.values()].find(b=>b?.local===local)
    return {text:i?'Another matching export is here:':'One matching export is here:',
      location:projectRequestLocation(node,binding?.site)}
  })
}

function projectSuggestExport(message,dep,key) {
  const suggestion=projectNameSuggestion(dep,key,dep.exports)
  if(!suggestion || !dep.exports.get(suggestion)) return
  // A star forwards the declaration's location. An explicit re-export
  // introduces its own name, even when its source is in a different file.
  const seen=new Set()
  while(dep.exports.get(suggestion)?.edge?.star) {
    if(seen.has(dep)) return
    seen.add(dep)
    dep=dep.exports.get(suggestion).edge.dep
  }
  const location=projectRequestLocation(dep,dep.exports.get(suggestion)?.site)
  message.notes.push({text:'Did you mean to import '+JSON.stringify(suggestion)+' instead?',location})
  if(message.location) message.location.suggestion=suggestion
}

function projectMissingExport(node,binding) {
  const {key,edge:{dep}}=binding
  const path=JSON.stringify(displayPath(dep,'log'))
  const message=projectProblem(node,binding.site??binding.edge,
    'No matching export in '+path+' for import '+JSON.stringify(key),
    dep.css && !dep.classes?'CSS supports side-effect imports only':'Missing export '+key+' in '+dep.path)
  if(!dep.sheet) projectSuggestExport(message,dep,key)
  return message
}

function projectNoExports(dep) {
  return (!dep.esm || dep.noExports) && !dep.exports.size && !dep.css && !dep.data
}

function projectMissingValue(env,node,dep,name,site) {
  const id='import-is-undefined'
  const level=env.policy?.overrides.get(id)??(projectDependency(node.path)?'debug':'warning')
  const list=projectLogList(env.result,level)
  if(!list) return
  const ambiguous=dep.exports.get(name)===null
  const empty=projectNoExports(dep)
  if(empty && name==='default' && !dep.esm && !dep.nodeMode) return
  const path=JSON.stringify(displayPath(dep,'log'))
  const reason=ambiguous?'there are multiple matching exports':
    empty && name!=='default'?'the file '+path+' has no exports':'there is no matching export in '+path
  const message=projectProblem(node,site,'Import '+JSON.stringify(name)+' will always be undefined because '+reason)
  message.id=id
  if(ambiguous) message.notes.push(...projectConflictNotes(dep,name))
  if(!dep.sheet && !ambiguous && !empty) projectSuggestExport(message,dep,name)
  const symbol=dep.sheet && cssNameSuggestion(dep.sheet,name)
  if(symbol) {
    if(message.location) message.location.suggestion=symbol.key
    message.notes.push({text:'Did you mean to import '+JSON.stringify(symbol.key)+' instead?',location:cssLocation(symbol)})
  }
  list.push(message)
}

// An invalid explicit re-export has no resolved origin. Preserve the
// failing binding through star edges so every independent importer can
// report it at its original token, including static namespace properties.
function projectBrokenExports(nodes,parents) {
  const invalid=new Map(),pending=new Set()
  function remember(node,key,entry) {
    if(!invalid.has(node)) invalid.set(node,new Map())
    const names=invalid.get(node)
    if(names.has(key)) return
    names.set(key,entry)
    pending.add(node)
  }
  for(const node of nodes) for(const [key,binding] of node.explicit) {
    if(binding.edge && !node.origins.has(key)) remember(node,key,{node,binding})
  }
  for(const node of pending) {
    pending.delete(node)
    for(const parent of parents.get(node)??[]) {
      if(!parent.requests.some(edge=>edge.star && edge.dep===node)) continue
      for(const [key,entry] of invalid.get(node))
        if(key!=='default' && !parent.exports.has(key)) remember(parent,key,entry)
    }
  }
  return (dep,key)=>{
    let entry=invalid.get(dep)?.get(key)
    if(!entry) return
    const path=new Set()
    let result
    while(entry && !path.has(entry)) {
      if('failure' in entry) {result=entry.failure;break}
      path.add(entry)
      const {binding:{edge:{dep:target},key:name}}=entry
      const next=invalid.get(target)?.get(name)
      if(!next && !target.exports.has(name) && !target.dynamicStar && !target.common &&
          !target.external && !target.disabled && !projectNoExports(target)) result=entry
      entry=next
    }
    for(const item of path) item.failure=result
    return result && projectMissingExport(result.node,result.binding)
  }
}

function projectNamespaceWarnings(env,node,broken) {
  if(!node.namespaceReads) return
  const seen=new Map()
  for(const [local,name,offset,length] of node.namespaceReads) {
    const binding=node.imports.get(local)
    if(binding?.key!==null || binding.edge.assert?.type==='json') continue
    const dep=binding.edge.dep
    if(dep.external || dep.common || dep.disabled || dep.dynamicStar) continue
    if(!seen.has(local)) seen.set(local,new Set())
    if(seen.get(local).has(name)) continue
    seen.get(local).add(name)
    const failure=broken(dep,name)
    if(failure) env.result.errors.push(failure)
    else if(!dep.exports.get(name)) projectMissingValue(env,node,dep,name,{offset,length})
  }
}

// ResolveExport can leave a missing leaf or a cycle of named re-exports.
// Cache both outcomes and report the failing edges at their own source sites.
function projectCyclicBinding(binding,cycles) {
  const path=new Set()
  let cyclic=false
  while(binding?.edge) {
    if(cycles.has(binding)) {cyclic=cycles.get(binding);break}
    if(path.has(binding)) {cyclic=true;break}
    path.add(binding)
    binding=binding.edge.dep.explicit?.get(binding.key)
  }
  for(const item of path) cycles.set(item,cyclic)
  return cyclic
}

// String-valued ModuleExportNames are legal syntax. A target without
// this feature only rejects keys that must be printed in the final ESM.
// Follow star exports to the declaring alias, stopping at an explicit
// re-export or a conflict. Cycles cannot create new public names.
function projectCheckNames(env,entries) {
  if(env.format!=='esm' || !(env.features&16384)) return
  const seen=new Set()
  const report=(node,site,key,kind)=>{
    if(!site || seen.has(site)) return
    seen.add(site)
    const target=env.frame.environment?' ('+env.frame.environment+')':''
    env.result.errors.push(projectProblem(node,site,'Using the string '+JSON.stringify(key)+
      ' as an '+kind+' name is not supported in the configured target environment'+target))
  }
  for(const node of env.graph.values()) {
    if(node.external || node.css || node.data) continue
    for(const binding of new Set([...node.imports.values(),...node.exports.values()])) {
      if(binding?.edge?.dep?.external && !binding.edge.star && binding.key!==null &&
          !/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(binding.key))
        report(node,binding.site,binding.key,'import')
    }
  }
  for(const entry of entries) for(const [key,binding] of entry.node.exports) {
    if(!binding || /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(key)) continue
    let node=entry.node
    const visited=new Set()
    while(node.exports.get(key)?.edge?.star && !visited.has(node)) {
      visited.add(node)
      node=node.exports.get(key).edge.dep
    }
    report(node,node.aliasSites?.get(key),key,'export')
  }
}

function projectLinkModules(env) {
  const nodes=env.pendingLinks
  if(!nodes?.length) return
  for(const node of nodes) for(const edge of node.requests) {
    if(edge.fallback) edge.dep=env.graph.get(edge.fallback)??edge.dep
  }
  const parents=new Map(), pending=new Set(nodes)
  for(const node of nodes) {
    node.explicit=new Map(node.exports)
    node.origins=new Map()
    for(const edge of node.requests) {
      if(!pending.has(edge.dep)) continue
      if(!parents.has(edge.dep)) parents.set(edge.dep,new Set())
      parents.get(edge.dep).add(node)
    }
  }
  // A name can transition from unknown to one binding, then to ambiguous.
  // Keep the first edge to reach that binding so a star cycle cannot create
  // two getters that just forward to each other.
  for(const node of pending) {
    pending.delete(node)
    let changed=false
    function offer(key,binding,origin) {
      if(origin===undefined) return
      const old=node.origins.get(key)
      if(old===null) return
      if(old && old.node===origin?.node && old.name===origin.name) {
        // Keep one forwarding binding, but remember every other path to
        // that same live export. Each intermediate module can still run.
        if(binding.edge?.star && binding.edge!==node.exports.get(key)?.edge) {
          const paths=node.starPaths??=new Map()
          if(!paths.has(key)) paths.set(key,new Set())
          paths.get(key).add(binding.edge)
        }
        return
      }
      const result=old?null:origin
      if(!result) {
        const pair=old && origin?[old,origin]:binding.edge?.dep.conflicts?.get(key)
        if(pair) (node.conflicts??=new Map()).set(key,pair)
      }
      node.origins.set(key,result)
      node.exports.set(key,result?binding:null)
      changed=true
    }
    for(const [name,binding] of node.explicit) {
      if(!binding.edge) {
        offer(name,binding,{node,name:binding.local})
        continue
      }
      const {edge:{dep},key}=binding
      if(key===null || !dep.origins || dep.common || dep.dynamicStar && !dep.exports.has(key) ||
          !dep.esm && !dep.exports.size) offer(name,binding,{node:dep,name:key})
      else offer(name,binding,dep.origins.get(key))
    }
    for(const edge of node.requests) if(edge.star) {
      const dep=edge.dep
      // esbuild creates CSS module bindings after expanding export stars.
      // Direct and explicit named imports still resolve against the sheet.
      if(dep.sheet)continue
      if(!node.dynamicStar && (dep.common || dep.external || dep.dynamicStar)) node.dynamicStar=changed=true
      for(const [key,binding] of dep.exports) {
        if(key==='default' || node.explicit.has(key)) continue
        const origin=dep.origins?dep.origins.get(key):{node:dep,name:binding?.local??key}
        offer(key,{edge,key},origin)
      }
    }
    if(changed) for(const parent of parents.get(node)??[]) pending.add(parent)
  }
  const id='ambiguous-reexport'
  const list=projectLogList(env.result,env.policy?.overrides.get(id)??'debug')
  if(list) for(const node of nodes) for(const [name,pair] of node.conflicts??[]) {
    if(node.explicit.has(name) || node.exports.get(name)!==null) continue
    const key=JSON.stringify(name)
    const text='Re-export of '+key+' in '+JSON.stringify(displayPath(node,'log'))+' is ambiguous and has been removed'
    const notes=pair.map(({node:source,name:local},i)=>{
      const binding=source.exports.get(name)??[...source.exports.values()].find(b=>b?.local===local)
      return {text:(i?'Another':'One')+' definition of '+key+' comes from '+JSON.stringify(displayPath(source,'log'))+' here:',
        location:projectRequestLocation(source,source.aliasSites?.get(name)??binding?.site)}
    })
    list.push({...projectMessage(text),id,notes})
  }
  // A TS barrel can re-export an erased type without a "type" modifier.
  // Wait until star resolution settles, then propagate only known absences
  // up the graph. A cycle, an ambiguous name or a runtime read still fails.
  for(const node of nodes) if(node.loader==='ts' || node.loader==='tsx') pending.add(node)
  for(const node of pending) {
    pending.delete(node)
    let changed=false
    for(const [name,binding] of node.explicit) {
      const dep=binding.edge?.dep
      if(!dep?.esm || dep.common || dep.dynamicStar || binding.key===null ||
          dep.exports.has(binding.key) || binding.importedAs && !binding.unread) continue
      if(binding.importedAs) node.imports.delete(binding.importedAs)
      node.explicit.delete(name)
      node.exports.delete(name)
      changed=true
    }
    if(changed) for(const parent of parents.get(node)??[]) {
      if(parent.loader==='ts' || parent.loader==='tsx') pending.add(parent)
    }
  }
  const cycles=new Map(),broken=projectBrokenExports(nodes,parents)
  for(const node of nodes) {
    const unique=new Set([...node.imports.values(),...node.explicit.values()])
    for(const binding of unique) {
      const dep=binding?.edge?.dep,key=binding?.key
      if(!dep || key===null || dep.common || dep.external || dep.loader==='copy') continue
      if(dep.dynamicStar && !dep.exports.has(key)) continue
      const site=binding.site??binding.edge
      const failure=broken(dep,key)
      if(failure) env.result.errors.push(failure)
      else if(projectNoExports(dep) && (!dep.esm || key!=='default')) {
        if(!dep.disabled) projectMissingValue(env,node,dep,key,site)
      } else if(!dep.exports.has(key)) {
        env.result.errors.push(projectMissingExport(node,binding))
      } else if(dep.exports.get(key)===null) {
        const message=projectProblem(node,site,'Ambiguous import '+JSON.stringify(key)+' has multiple matching exports',
          'Ambiguous export '+key+' in '+dep.path)
        message.notes.push(...projectConflictNotes(dep,key))
        env.result.errors.push(message)
      } else if(dep.origins && !dep.origins.has(key) && projectCyclicBinding(binding,cycles)) {
        env.result.errors.push(projectProblem(node,site,'Detected cycle while resolving import '+JSON.stringify(key),
          'Circular re-export of '+key+' in '+node.path))
      }
    }
    projectNamespaceWarnings(env,node,broken)
  }
  for(const node of nodes) delete node.explicit
  nodes.length=0
}

// Convert native byte offsets at import sites to ECMA-426 UTF-16
// positions in one forward walk, even for multiple imports on one line.
function projectImportLines(node,calls) {
  const result=[]
  if(!calls.length) return result
  const bytes=encoder.encode(node.source),decoder=new TextDecoder('utf-8',{ignoreBOM:true})
  let cursor=0,row=0,col=0
  for(const {edge,column} of calls) {
    const line=[]
    for(const offset of [edge.statementOffset,edge.offset]) {
      if(!Number.isInteger(offset) || offset<cursor || offset>bytes.length) return
      const lines=decoder.decode(bytes.subarray(cursor,offset)).split(/\r\n?|\n|\u2028|\u2029/)
      row+=lines.length-1
      col=(lines.length===1?col:0)+lines.at(-1).length
      cursor=offset
      line.push({generated:line.length?column:0,row,col})
    }
    result.push(line)
  }
  return result
}

// The scope and CommonJS linkers may change the width of an imported
// identifier. Accept a relocation only at a native token boundary, and
// verify all other printed text. When a rewrite changes syntax or line
// layout, retain the isolated module linker and its original map.
function projectRelocateMap({node,body,record,aliases,calls=[]}) {
  if(node.empty) return []
  if(node.loader==='text') return [[{generated:0,row:0,col:0}]]
  if(!record?.mappings) return
  const result=projectImportLines(node,calls)
  if(!result) return
  const newline=/\r\n?|\n|\u2028|\u2029/
  const original=record.code.trimEnd().split(newline),target=body.trimEnd().split(newline)
  if(calls.some(({text},i)=>target[i]!==text)) return
  if(original.length+calls.length!==target.length) return
  const lines=projectNativeLines(record.mappings)
  const word=/[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy
  for(const [i,from] of original.entries()) {
    const to=target[i+calls.length],line=[]
    let a=0,b=0
    for(const point of lines[i]??[]) {
      const pos=point.generated
      if(pos<a || pos>from.length || !to.startsWith(from.slice(a,pos),b)) return
      b+=pos-a
      a=pos
      const column=!line.length && /^ *$/.test(to.slice(0,b))?0:b
      line.push({...point,generated:column})
      if(!aliases?.size) continue
      word.lastIndex=a
      const local=word.exec(from)?.[0],alias=aliases.get(local)
      if(!alias || alias===local) continue
      word.lastIndex=b
      if(word.exec(to)?.[0]===local) continue
      if(!to.startsWith(alias,b)) return
      const dot=alias.indexOf('.')
      if(dot>0) line.push({...point,generated:b+dot+1,name:local})
      a+=local.length
      b+=alias.length
    }
    if(from.slice(a)!==to.slice(b)) return
    result.push(line)
  }
  return result
}

function projectMappedBundle(env,root,graph,out,output,units,prefix='') {
  const chunks=[],sizes=new Map()
  for(const unit of units) {
    const {node,body}=unit
    const linkedLines=env.options.sourcemap?projectRelocateMap(unit):[]
    if(!linkedLines) return
    const before=(chunks.length?'':prefix)+projectComment(node)
    chunks.push({node:{...node,code:body,linkedLines},before,after:''})
    sizes.set(node,encoder.encode(body).length)
  }
  // Never publish a speculative map. Registration order is output
  // order, excluding modules which contributed no generated bytes.
  const mapped={}
  const code=projectJoin(env,mapped,out,chunks,'\n')
  if(output!==code) return
  graph.sizes=sizes
  graph.emittedInputs=[...sizes.keys()]
  if(env.options.sourcemap) root.map=mapped.map
  return code
}

// Join the token maps generated by the native JS/TS printer. Generated
// columns restart on each line. The three original fields carry over
// across line and file boundaries, including compact single-line chunks.
function projectJoin(env,root,out,chunks,nl) {
  const parts=[],sources=[],sourcesContent=[],names=[]
  let originalName=0
  const renamed=new Map()
  let mappings='',line=0,column=0,lastLine=0,lastColumn=0,source=0,originalLine=0,originalColumn=0
  function encode(delta) {mappings+=mapVLQ(delta)}
  function append(text) {
    parts.push(text)
    if (!env.options.sourcemap) return
    const lines=text.split(/\r\n?|\n|\u2028|\u2029/)
    line+=lines.length-1
    column=lines.length===1 ? column+text.length : lines.at(-1).length
  }
  function merge(node) {
    const lines=node.linkedLines??(node.jsonPoints?jsonLines(node,node.code):node.mappings && projectNativeLines(node.mappings))
    if(!lines?.length) return
    const index=sources.length
    const name=node.namespace==='file' && !node.stdin && out!=='<stdout>' ?
      env.sys.relative(node.path,env.sys.dirname(out)) : node.label
    const input=node.inputMap,base=names.length
    if(input) {
      for(const [i,item] of input.sources.entries()){
        sources.push(item.url??env.sys.relative(item.path,out==='<stdout>'?env.sys.cwd:env.sys.dirname(out)))
        sourcesContent.push(input.sourcesContent?.[i]??null)
      }
      for(const item of input.names) names.push(item)
    } else {
      sources.push(name)
      sourcesContent.push(node.source)
    }
    let generated=line
    for(const segmentLine of lines) {
      for(const {generated:start,row,col,name:local} of segmentLine) {
        if(row===undefined) throw new Error('Invalid native source map')
        const offset=start+(generated===line?column:0)
        if(generated!==lastLine) {
          mappings+=';'.repeat(generated-lastLine)
          lastLine=generated
          lastColumn=0
        } else if(mappings) mappings+=','
        encode(offset-lastColumn)
        lastColumn=offset
        const trace=input?.lookup(row,col)
        if(input && trace?.file===undefined) continue
        const at=index+(trace?.file??0)
        encode(at-source)
        encode((trace?.row??row)-originalLine)
        encode((trace?.col??col)-originalColumn)
        source=at
        originalLine=trace?.row??row
        originalColumn=trace?.col??col
        if(trace?.name!==undefined) {
          encode(base+trace.name-originalName)
          originalName=base+trace.name
        } else if(!input && local!==undefined) {
          if(!renamed.has(local)) {
            renamed.set(local,names.length)
            names.push(local)
          }
          const index=renamed.get(local)
          encode(index-originalName)
          originalName=index
        }
      }
      generated++
    }
  }
  let first=true
  for (const chunk of chunks) {
    if(!first) append(nl)
    first=false
    if(typeof chunk==='string') append(chunk)
    else {
      append(chunk.before)
      merge(chunk.node)
      append(chunk.node.classCode??chunk.node.code)
      append(chunk.after)
    }
  }
  if(env.options.sourcemap) root.map=JSON.stringify({version:3,sourceRoot:env.options.sourceRoot,
    sources,sourcesContent:env.options.sourcesContent===false?undefined:sourcesContent,names,
    mappings:mappings+';'.repeat(line-lastLine)})
  return parts.join('')
}

// Track module evaluation separately from export use. A require or
// dynamic import is reachable at link time but evaluated only at its call.
function projectReachable(root,shake,ignoreAnnotations) {
  const needed=new Map(), edges=new Set(), queue=[], views=new Set(), open=new Set()
  function visit(node,key) {
    let keys=needed.get(node)
    if (!keys) {
      needed.set(node,keys=new Set())
      queue.push(node)
    }
    if (key===null) {
      // A star can contribute keys which are only known at runtime.
      // Keep those dependencies even for side-effect-free built-ins.
      if(node.dynamicStar && !open.has(node)) {
        open.add(node)
        for(const edge of node.requests) if(edge.star && (edge.dep.external || edge.dep.dynamicStar)) follow(edge,null)
      }
      for (const [name,binding] of node.exports) if (binding) visit(node,name)
    } else if (key!==undefined && !keys.has(key)) {
      keys.add(key)
      const binding=node.exports.get(key)
      if(binding?.edge) {
        follow(binding.edge,binding.key)
        if(binding.edge.star) for(const path of node.starPaths?.get(key)??[]) follow(path,key)
      }
    }
  }
  function follow(edge,key) {
    if(key===null && (edge.kind==='import-statement' || edge.kind==='dynamic-import')) views.add(edge.dep)
    edges.add(edge)
    visit(edge.dep,key)
  }
  for(const item of Array.isArray(root)?root:[root]) visit(item,null)
  for (const node of queue) {
    for (const {edge,key,unread} of node.imports.values()) if(!shake || !unread) follow(edge,key)
    for (const edge of node.requests) {
      // CSS edges load stylesheets without reading their JS namespaces.
      if (node.css) follow(edge)
      else if (edge.local || !shake) follow(edge,null)
      else if (edge.kind!=='import-statement' || edge.dep.loader==='copy' || !edge.dep.data && (ignoreAnnotations || edge.dep.sideEffects!==false)) follow(edge)
    }
  }
  return {needed,edges,queue,views}
}

function projectExternalPath(env,dep,out) {
  let name=dep.path
  if (dep.namespace==='file') {
    name=env.sys.relative(name,out==='<stdout>'?env.sys.cwd:env.sys.dirname(out))
    if (!name.startsWith('../') && !name.startsWith('./')) name='./'+name
  }
  return name+dep.suffix
}

function projectComment(node) {
  return '// '+displayPath(node,'code').replace(/[\n\r\u2028\u2029]/g,' ')+'\n'
}

// Form an ASCII symbol stem from the filename, ignoring the URL suffix.
// For an index module the enclosing directory carries the useful name.
function projectDefaultName(env,node) {
  // Do not put a directory above the output base into an identifier.
  const path=node.namespace==='file'?env.sys.relative(node.path,env.outputBase):node.path
  return sourceDefaultName(path,node.sheet)
}

function sourceDefaultName(path,sheet) {
  const parts=path.replaceAll('\\','/').split('/')
  let base=parts.pop().replace(/\.[^.]*$/,'')
  if(sheet) base=base.replace(/\.module$/,'')
  if(base==='index' && parts.at(-1) && parts.at(-1)!=='..') base=parts.at(-1).replace(/\.[^.]*$/,'')||base
  const words=base.replace(/^[^a-zA-Z]+/,'').match(/[a-zA-Z0-9]+/g)
  return (words?words.join('_'):'_')+'_default'
}

// Only immutable, declarative leaves can be lifted this way. JS import
// reads and captures still go through the native scope linker. Keep the
// namespace, file suffix and import attribute identity on the graph node.
function projectStaticValue(env,node,out,needed) {
  if(node.sheet && needed.size===1 && needed.has('default')) {
    const fields=Object.entries(node.classes).map(([k,v])=>
      (k==='__proto__'?'["__proto__"]':exportName(k))+':'+jsQuoted(v))
    return fields.length?'{\n'+fields.join(',\n')+'\n}':'{}'
  }
  if(node.requests.length || node.common || node.injected || node.indirect ||
      !node.exports.has('default') || node.exports.size!==1 &&
      !(node.jsonMembers && needed.size===1 && needed.has('default'))) return
  if(node.literal && node.exports.get('default').local===node.literal.name) return node.literal.value
  if(!node.data) return
  switch(node.loader) {
    case 'json': {
      // The expression printer groups an object at statement start.
      // Its object keys, numbers and surrogate escapes are already JS.
      const input=inputFor(node.source,'json',false,false)
      input[input.flagIndex]=127
      const value=run(env.module,input)
      if(env.frame.extra&4096 && value.includes('["__proto__"]:')) {
        // An ES5 object literal has no computed keys. A quoted
        // __proto__ would invoke the prototype setter on newer engines.
        return jsonParsed(node.source)
      }
      return value.startsWith('({')?value.slice(1,-1):value
    }
    case 'text':return JSON.stringify(node.source)
    case 'binary':case 'base64':case 'dataurl':return node.expression
    case 'file':return JSON.stringify(projectAssetURL(env,node,out))
  }
}

// Lift primitive-only dependencies into an ESM entry when all references
// are ordinary reads. The native define pass rewrites bindings (including
// shorthand properties) without modifying strings or member names.
function projectFlat(env,root,modules) {
  if(!root.scriptSafe || root.importValues || !root.imports.size || root.exports.size || root.common || root.indirect ||
      [...root.imports.values()].some(b=>b.injected) ||
      root.requests.some(e=>e.local||e.dep.external||e.dep.common||!e.dep.literal||e.dep.requests.length) ||
      root.code.includes('\\u') || root.code.startsWith('#!')) return
  const define=Object.create(null),bindings=new Map(),names=new Set()
  const lines=[],compact=env.compact
  for(const dep of modules){
    if(dep===root) continue
    if(!dep.literal || dep.requests.length || dep.common || !dep.esm) return
    const {name,value}=dep.literal
    const base=projectDefaultName(env,dep)
    let local=base,i=1
    while(names.has(local)||root.code.includes(local)) local=base+(++i)
    names.add(local)
    bindings.set(dep,{name,local})
    lines.push((compact?'':projectComment(dep))+'var '+local+(compact?'=':' = ')+value+';')
  }
  for(const [local,{edge:{dep},key}] of root.imports){
    const symbol=bindings.get(dep)
    if(!symbol || key!=='default' || dep.exports.get(key)?.local!==symbol.name) return
    define[local]=symbol.local
  }
  // This fast path substitutes constant declarations directly. Reprint
  // without import getters and without emitting duplicate diagnostics.
  const flat={...root}
  projectRecords(env,flat,'',false)
  const code=transformWith(env.module,flat.code,{define,loader:'js',minifyWhitespace:compact,charset:env.options.charset},false,'Build').code
  lines.push((compact?'':projectComment(root))+code)
  return lines.join(compact?'':'\n\n')
}

// Split only the generated directive statements identified by the
// native lexer. Quoted text inside expressions stays in the body.
function projectPrologue(module,code) {
  if(code[0]!=='"' && code[0]!=="'") return {directives:[],body:code}
  const directives=JSON.parse(run(module,encoder.encode('w#directives\n'+code)))
  let length=0
  for(const item of directives) length+=item.length
  return {directives,body:code.slice(length)}
}
const strictDirective=text=>text.trimEnd()==='"use strict";' || text.trimEnd()==="'use strict';"

function projectNamespaceRuntime(env,helper,register='') {
  return run(env.module,encoder.encode('w#namespace\n'+helper+'\n'+register))
}

// Reuse the bundle's live getters for static re-exports and Node
// entry declarations. Keep every specifier verbatim during conversion.
// No module resolution, loader or plugin runs here.
function projectReexports(env,node) {
  const {options:o}=env
  const named=env.format==='iife' && !!o.globalName
  const preview=env.omitRuntime && o.format==='cjs' && !o.keepNames && !o.treeShaking
  if((!named && o.format!=='cjs') || node.css || dataLoaders.includes(node.loader) || o.metafile || o.sourcemap ||
      o.preserveFormatting || o.inject || o.legalComments || !node.source.includes('export') && !(preview && node.source.includes('import')) ||
      node.source.startsWith('#!') || env.renamer?.filter || env.renamer?.identifiers) return
  const root={...node,requests:[],exports:new Map(),imports:new Map(),origins:new Map()}
  try {
    projectBindings(root,projectRecords(env,root,'',false))
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
  if(!root.esm || root.topLevelAwait || root.importValues || root.wrapperConflict) return
  if(root.common) {
    // An import-only CommonJS conversion still has the host's module
    // and exports. Reuse native import references without resolving paths.
    if(!preview || root.exports.size || root.hostRequire || root.requests.some(edge=>edge.kind!=='import-statement')) return
    for(const edge of root.requests) edge.dep={external:true,path:edge.path,namespace:'external'}
    return projectNativeImports(env,root,dep=>jsQuoted(dep.path),new Set(root.requests))
  }
  const imports=root.imports.size && !o.keepNames && (!o.treeShaking || !root.code) && !root.hostRequire &&
    !/\\u|\b(?:module|exports|require|eval)\b/.test(root.code)
  if(root.imports.size && !imports) return
  const local=!root.requests.length && !named && (o.platform==='node' || preview) && root.exports.size && !root.generatedDefault
  if(!local && (!imports && root.code || !root.requests.length)) return
  const deps=new Map()
  for(const edge of root.requests) {
    const deferred=imports && edge.kind==='dynamic-import' && edge.local && env.frame.extra&(1<<26) &&
      !(env.features&134217728) && !root.imports.has('Promise') && !/\bPromise\b/.test(root.code)
    if(!deferred && (edge.kind!=='import-statement' || !imports && !edge.star && !edge.bound) ||
        edge.phase || edge.assert || Object.keys(edge.with??{}).length) return
    // The unlinked printer retains one declaration per import. At run
    // time repeated specifiers share their initial load and namespace.
    const identity=imports && env.omitRuntime?edge:edge.path
    if(!deps.has(identity))deps.set(identity,{external:true,path:edge.path,namespace:'external'})
    edge.dep=deps.get(identity)
    if(edge.star)root.dynamicStar=true
  }
  for(const [name,binding] of root.exports) {
    if(name==='__esModule') return
    if(local) root.origins.set(name,{node:root,name:binding.local})
    else if(binding.edge) root.origins.set(name,{node:binding.edge.dep,name:binding.key})
    else return
  }
  const graph={edges:new Set(root.requests),needed:new Map([[root,new Set(root.exports.keys())]])}
  return projectScopeBundle(env,root,[root],graph,'',dep=>jsQuoted(dep.path))
}

// Include identifiers introduced by transforms as well as authored names.
const projectIdentifierPattern=/[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu
function projectReserveNames(names,source) {
  for(const match of source.matchAll(projectIdentifierPattern)) names.add(match[0])
}

function projectNameAllocator(names) {
  return base=>{
    let name=base,i=1
    while(names.has(name)) name=base+(++i)
    names.add(name)
    return name
  }
}

// A local require or import() makes its ESM dependencies lazy too. Keep
// the initialization call at each evaluation site, including an earlier
// static import of the same leaf. Only acyclic graphs with proven-safe
// declaration lifting can share this scope.
function projectLazyScope(env,root,modules,graph) {
  const {options:o}=env
  const self=env.format==='cjs' && root.esm && root.exports.size && !root.wrapperConflict && modules.length===1 &&
    root.requests.length && root.requests.every(e=>e.kind==='require-call' && e.dep===root)
  const cjs=env.format==='cjs' && (!root.esm || self) && !root.wrapperConflict
  const iife=env.format==='iife' && root.esm && !o.globalName && !root.exports.size &&
    modules.every(node=>node.esm) && root.requests.some(e=>e.kind==='require-call' && e.dep===root)
  if(env.format!=='esm' && !cjs && !iife || env.compact || env.renamer?.pairs || o.keepNames ||
      o.minifyIdentifiers || o.charset==='ascii' || env.features&134217728 || env.frame.extra&4096) return
  // Static cycles can contain a later asynchronous dependency. The
  // pre-link helper printer needs the complete set of affected modules
  // before emitting the first initializer. Use the scheduler's native
  // graph analysis. Executable cycles still use the scheduler itself.
  const planned=env.omitRuntime && env.format==='esm' && modules.some(node=>node.topLevelAwait) &&
    modules.every(node=>node.requests.every(e=>!graph.edges.has(e) || e.kind==='dynamic-import' || e.kind==='import-statement'))
    ?projectAsyncPlan(env,modules,graph.edges,'__rb0_'):undefined
  const parts=new Map(),reserved=new Set(),lazy=new Set(),dynamic=new Set(),required=new Set()
  const fresh=projectNameAllocator(reserved)
  for(const node of modules) {
    if(node.data || node.css || node.common || node.dynamicStar || node.injected ||
        node.indirect || node.importValues || node.hostRequire || !node.origins || typeof node.source!=='string' ||
        node.source.startsWith('#!') || node.source.includes('\\u')) return
    // A define or JSX transform can introduce names absent from the source.
    for(const text of [node.source,node.code]) projectReserveNames(reserved,text)
    const edges=node.requests.filter(e=>graph.edges.has(e))
    for(const e of edges) {
      if(e.phase || e.glob || e.assert || Object.keys(e.with??{}).length) return
      // A dynamic edge to the entry runs after the importing body.
      // Only static edges participate in the dependency order here.
      if(!parts.has(e.dep) && !self && !(iife && node===root && e.dep===root && e.kind==='require-call') &&
          !(planned && e.kind==='import-statement' && modules.includes(e.dep)) &&
          !(e.kind==='dynamic-import' && e.dep===root)) return
      if(e.kind==='import-statement') continue
      if(!e.local || !e.dep.esm || !['require-call','dynamic-import'].includes(e.kind)) return
      lazy.add(e.dep)
      ;(e.kind==='require-call'?required:dynamic).add(e.dep)
    }
    const deps=edges.filter(e=>!e.local)
    const async=planned?planned.active(node):node.topLevelAwait || deps.some(e=>parts.get(e.dep).async)
    // Sibling async dependencies must start independently. Leave those
    // graphs and true static cycles to the asynchronous scheduler.
    if(async && !planned && deps.length>1) return
    parts.set(node,{edges,refs:new Map(),async})
  }
  if(!lazy.size || root.exports.size && !self && !dynamic.has(root)) return
  const asynchronous=modules.some(node=>node.topLevelAwait)
  if(asynchronous && (required.size || cjs || env.format!=='esm')) return
  if(asynchronous && !lazy.has(root) && parts.get(root).edges.some(e=>!e.local)) return
  const needsPromise=dynamic.size && (!env.omitRuntime || [...dynamic].some(node=>!parts.get(node).async))
  const promise=needsPromise && reserved.has('Promise')?fresh('__promise'):'Promise'
  for(const node of lazy) {
    if(!node.esm) return
    for(const e of parts.get(node).edges) {
      if(e.local) {
        if(!self && !(iife && e.kind==='require-call') && (e.kind!=='dynamic-import' || required.size)) return
      } else lazy.add(e.dep)
    }
  }
  if(cjs && !self && lazy.size!==modules.length-1) return
  const initialize=fresh('__esm'),register=fresh('__export'),convert=fresh('__toCommonJS'),view=fresh('__namespace')
  const owners=new Map(),namespaces=new Set()
  for(const node of lazy) for(const origin of node.origins.values()) {
    if(origin?.name===null) {
      if(!lazy.has(origin.node)) return
      namespaces.add(origin.node)
    }
  }
  for(const [node,part] of parts) {
    if(node.generatedDefault) part.defaultName=fresh(projectDefaultName(env,node))
    if(!lazy.has(node)) continue
    const base=projectDefaultName(env,node).slice(0,-8)
    part.init=fresh('init_'+base)
    if(required.has(node) || dynamic.has(node) || namespaces.has(node)) part.table=fresh(base+'_exports')
    if(dynamic.has(node) || namespaces.has(node)) part.view=fresh(base+'_view')
    if(required.has(node)) part.cache=fresh(base+'_cjs')
  }
  function symbol(origin) {
    const part=parts.get(origin?.node)
    if(!part) return
    if(origin.name===null) return env.omitRuntime?part.table:part.view
    return origin.name===origin.node.generatedDefault?part.defaultName:part.renamed?.get(origin.name)??origin.name
  }
  function scope(header,body) {
    const bytes=encoder.encode('w'+header+'\n'+body)
    return bytes.length>maxInput?'':run(env.module,bytes)
  }
  try {
    for(const [node,part] of parts) {
      const keep=[]
      for(const key of graph.needed.get(node)) {
        const b=node.exports.get(key)
        if(b?.local) keep.push(b.local)
      }
      const copy={...node}
      const roots=o.treeShaking===false?'':keep.join(' ')+'\n'+[...node.imports.keys()].join(' ')+'\n'
      const lines=projectRecords(env,copy,roots,false)
      const used=new Set(lines.filter(line=>line.startsWith('U ')).map(line=>line.slice(2)))
      const aliases=[],stars=[]
      if(node.generatedDefault) aliases.push('~'+node.generatedDefault+'='+part.defaultName)
      for(const [local,{edge,key}] of node.imports) {
        if(roots && !used.has(local)) continue
        if(key===null) {
          if(!graph.edges.has(edge)) return
          stars.push(local+'=*')
          continue
        }
        const target=symbol(edge.dep.origins?.get(key))
        if(!target || !graph.edges.has(edge)) return
        aliases.push(local+'='+target)
        part.refs.set(local,target)
      }
      // Only plain value reads can use the defining local. Methods,
      // tags and computed keys need a namespace object and its receiver.
      if(stars.length) {
        if(copy.code.includes('__rb_ns_') || copy.code.includes('\\u')) return
        const plan=scope('@'+stars.join(' '),copy.code)
        const split=plan.indexOf('\n')
        if(plan[0]!=='Q' || split<0) return
        copy.code=plan.slice(split+1)
        for(const item of plan.slice(0,split).split(' ').slice(1)) {
          const [path,index]=item.split('='),[local,key]=path.split('.')
          if(key==='*') return
          const target=symbol(node.imports.get(local).edge.dep.origins?.get(key))
          const temp='__rb_ns_'+index
          if(!target || node.imports.has(temp) || target.startsWith('__rb_ns_')) return
          aliases.push(temp+'='+target)
          part.refs.set(temp,target)
        }
      }
      // A script can destructure the same names exported by its lazy
      // dependencies. Rename only top-level bindings proven safe by the
      // parser, preserving shorthand keys and nested shadowing.
      // Executable ESM declarations retain their observable names in
      // isolated scopes when a second module declares the same name.
      const renameLazy=env.omitRuntime && part.init && !self
      if((renameLazy || !node.esm && node===root) && owners.size && copy.code.includes('{')) {
        const names=scope('?',copy.code)
        if(!names.startsWith('D')) return
        const changes=[]
        for(const name of new Set(names.split(' ').slice(1))) if(owners.has(name) && name!==node.generatedDefault) {
          const next=fresh(name)
          changes.push(name+'='+next)
          if(renameLazy) (part.renamed??=new Map()).set(name,next)
        }
        if(changes.length) {
          const renamed=scope((renameLazy?'@:before ':'@')+changes.join(' '),copy.code)
          if(!renamed.startsWith('Q\n')) return
          copy.code=renamed.slice(2)
        }
      }
      if(self) for(const name of keep) aliases.push('!'+(name===node.generatedDefault?part.defaultName:name))
      if(env.omitRuntime && part.init) aliases.push(':before')
      const plan=scope(aliases.join(' '),copy.code)
      if(!plan) return
      const [decls,reads,flags,...body]=plan.split('\n')
      if(!decls.startsWith('D') || !reads.startsWith('R') || !flags.startsWith('F') || /S|T/.test(flags)) return
      // Several var declarations in one module denote the same binding.
      // The initializer retains their order, even across for-in/of loops.
      part.names=[...new Set(decls.split(' ').slice(1))]
      part.reads=reads.split(' ').slice(1)
      for(const name of part.names) {
        if(owners.has(name) || cjs && ['exports','module','require','__filename','__dirname'].includes(name) ||
            (dynamic.size || namespaces.size) && ['Object','Proxy','Reflect','Symbol','Promise'].includes(name)) return
        owners.set(name,node)
      }
      const split=scope(part.init?'#initialize':env.omitRuntime?'#evaluate-var':'#evaluate',body.join('\n'))
      if(!split) return
      const [discarded,slots,hoisted,...linesOut]=split.split('\n')
      part.unused=new Set(discarded.split(' '))
      part.slots=slots?slots.split(' '):[]
      part.hoisted=JSON.parse(hoisted)
      part.body=linesOut.join('\n').trim()
    }
    function request(edits,part,e) {
      const dep=parts.get(e.dep)
      if(!dep?.init) return false
      let call=dep.init+'()'
      if(e.kind==='dynamic-import') {
        const table=env.omitRuntime?dep.table:dep.view
        // The pre-link printer can discard an unused namespace. At run
        // time, start evaluation in a new job even for a self import.
        if(env.omitRuntime && dep.async) {
          if(!part.unused.has(e.local)) call+='.then(() => '+table+')'
        } else {
          const value=dep.async?call+'.then(() => '+table+')':'('+call+', '+table+')'
          call=promise+'.resolve().then(() => '+value+')'
        }
      } else if(!part.unused.has(e.local)) {
        const value=convert+'('+dep.table+')'
        call='('+call+', '+(env.omitRuntime?value:dep.cache+' || ('+dep.cache+' = '+value+')')+')'
      }
      edits.push('call '+e.local+' '+call)
      return true
    }
    function rewrite(code,edits) {
      if(!edits.length || !code) return code
      const input=edits.join('\n')+'\n\n'+code
      if(encoder.encode(input).length>maxInput) return
      const linked=projectExternalEdit(env,input)
      if(linked) return linked.slice(1)
    }
    const blocks=[]
    for(const [node,part] of parts) {
      for(const name of part.reads) if(owners.has(name) && owners.get(name)!==node && part.refs.get(name)!==name) return
      for(const target of part.refs.values()) if(!owners.has(target)) return
      if(!part.init) continue
      let text=projectComment(node)
      if(part.table) {
        const getters=[]
        for(const [key,origin] of node.origins) {
          if(!origin) continue
          const local=symbol(origin)
          if(!local || origin.name!==null && owners.get(local)!==origin.node || key==='__esModule') return
          getters.push('  '+(key==='__proto__'?'["__proto__"]':exportName(key))+': () => '+local)
        }
        text+='var '+part.table+' = {};\n'
        if(getters.length) text+=register+'('+part.table+', {\n'+getters.sort().join(',\n')+'\n});\n'
        if(!env.omitRuntime && part.view) text+='var '+part.view+' = '+view+'('+part.table+');\n'
        if(self) {
          const exposed=convert+'('+part.table+');\n'
          if(env.omitRuntime) text+='module.exports = '+exposed
          else text+='var '+part.cache+' = '+exposed+'if(typeof module!=="undefined")module.exports='+part.cache+';\n'
        } else if(!env.omitRuntime && part.cache) text+='var '+part.cache+';\n'
      }
      const edits=[]
      for(const edge of part.edges) if(edge.local && !request(edits,part,edge)) return
      const hoisted=rewrite(part.hoisted,edits),body=rewrite(part.body,edits)
      if(hoisted===undefined || body===undefined || cjs && hoisted) return
      text+=hoisted
      if(part.slots.length) text+='var '+part.slots.join(', ')+';\n'
      text+='var '+part.init+' = '+initialize+'({\n  '+(part.async?'async ':'')+jsQuoted(displayPath(node,'code'))+'() {\n'
      if(cjs && !env.omitRuntime) text+='    "use strict";\n'
      for(const edge of part.edges) if(!edge.local) {
        const dep=parts.get(edge.dep)
        text+='    '+(dep.async?'await ':'')+dep.init+'();\n'
      }
      if(body) text+=body.split('\n').map(s=>s?'    '+s:s).join('\n')+'\n'
      blocks.push(text+'  }\n});\n')
    }
    const visited=new Set()
    let previous
    function append(node,code) {
      if(!code) return
      if(previous!==node) blocks.push(projectComment(node))
      blocks[blocks.length-1]+=code+'\n'
      previous=node
    }
    function visit(node) {
      if(visited.has(node)) return true
      visited.add(node)
      const part=parts.get(node),edits=[]
      for(const e of part.edges) {
        const dep=parts.get(e.dep)
        if(!e.local) {
          if(dep.init) append(node,dep.init+'();')
          else if(!visit(e.dep)) return false
          continue
        }
        if(!request(edits,part,e)) return false
      }
      const code=rewrite(part.body,edits)
      if(code===undefined) return false
      append(node,code)
      return true
    }
    const entry=parts.get(root)
    if(entry.init) {
      blocks[blocks.length-1]+=(entry.async?'await ':'')+entry.init+'();\n'
      const exposed=[]
      if(!self) for(const key of [...graph.needed.get(root)].sort()) {
        const origin=root.origins.get(key),local=symbol(origin)
        if(!local || owners.get(local)!==origin.node) return
        exposed.push(projectAlias(local,exportName(key)))
      }
      if(exposed.length) blocks[blocks.length-1]+='export {\n  '+exposed.join(',\n  ')+'\n};\n'
    } else if(!visit(root)) return
    if(promise!=='Promise') blocks.unshift('var '+promise+' = Promise;\n')
    if(!env.omitRuntime) {
      const runtime=projectExternalEdit(env,'esm '+initialize+' ')+projectNamespaceRuntime(env,dynamic.size || namespaces.size?view:'',register)+
        (required.size?projectFactory(env,(self?'facade ':'isolated ')+convert+' '):'')
      blocks.unshift(runtime+'\n')
    }
    const code=blocks.join('\n')
    if(iife) return '(() => {\n'+(env.omitRuntime?'':'  "use strict";\n')+
      code.trimEnd().split('\n').map(line=>line?'  '+line:line).join('\n')+'\n})();\n'
    return code
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
}

// Resolve constants after re-exports and namespace projections, before
// reserving shared names. No module is edited until all consumers have been
// checked: an escaped object can be changed by an entirely different module.
function projectLinkedConstants(env,schedule,exports,captured) {
  if(env.options.define || env.options.splitting) return
  const candidates=new Map()
  for(const [node,part] of schedule) {
    if(node.requests.some(edge=>edge.dep===node)) return
    if(env.syntax && node.esm && node.loader==='js' && part.source?.includes('const ') && !candidates.has(node))
      candidates.set(node,new Map())
    for(const origin of part.references.values()) {
      if(!origin.node || !(origin.node.loader==='ts' && origin.node.source?.includes('enum') ||
          env.syntax && schedule.get(origin.node)?.source?.includes('const '))) continue
      let names=candidates.get(origin.node)
      if(!names) candidates.set(origin.node,names=new Map())
      if(!names.has(origin.name)) names.set(origin.name,{values:new Map(),edits:[]})
    }
  }
  if(!candidates.size) return
  function analyze(header,source) {
    const input=encoder.encode('w#'+header+'\n'+source)
    if(input.length>maxInput) return ''
    return run(env.module,input)
  }
  const sites=new Map()
  try {
    for(const [node,names] of candidates) {
      const source=schedule.get(node)?.source
      if(!source) return
      if(env.syntax && source.includes('const ')){
        for(const line of analyze('constants',source).split('\n')) if(line){
          const [name,value,prefix]=JSON.parse(line)
          if(prefix && node.esm && node.loader==='js') {
            if(!names.has(name)) names.set(name,{values:new Map(),edits:[]})
            names.get(name).local=true
          }
          names.get(name)?.values.set(null,value)
        }
      }
      // Enum member names can be changed by property renaming. Primitive
      // reads below are resolved against the already-renamed source.
      const result=!env.renamer?.pairs && node.loader==='ts' && node.source.includes('enum')?
        analyze(env.compact?'enums!':'enums',node.source):''
      for(const line of result.split('\n')) if(line) {
        const [name,key,literal]=JSON.parse(line)
        const entry=names.get(name)
        if(!entry) continue
        if(entry.values.has(null) || entry.values.has(key)) entry.blocked=true
        if(literal===undefined) entry.runtime=true
        else if(literal.includes('<') || env.options.charset==='ascii' && /[^\x00-\x7f]/.test(literal)) entry.blocked=true
        entry.values.set(key,literal)
      }
      for(const [name,item] of names) if(!item.values.size || item.blocked) names.delete(name)
    }
    // Exported constants still need storage for outside importers.
    for(const {node,local} of exports) {
      const entry=candidates.get(node)?.get(local)
      if(entry?.values.has(null)) entry.runtime=true
      else candidates.get(node)?.delete(local)
    }
    for(const ns of captured.values()) for(const {origin} of ns.members)
      candidates.get(origin.node)?.delete(origin.name)
    for(const [node,part] of schedule) {
      const table=new Map(candidates.get(node)),keys=[...table].map(([name,item])=>(item.local?'+*':'+')+name)
      for(const [name,origin] of part.references) {
        const entry=candidates.get(origin.node)?.get(origin.name)
        if(!entry) continue
        if(table.has(name)) return
        keys.push(entry.values.has(null)?'*'+name:name)
        table.set(name,entry)
      }
      if(!keys.length) continue
      if(!part.source) return
      const result=analyze('enum-sites '+keys.join(' '),part.source)
      if(!result.startsWith('S\n')) return
      for(const line of result.slice(2).split('\n')) if(line) {
        const [name,start,end,key,shorthand,close]=JSON.parse(line)
        const entry=table.get(name)
        if(start===undefined) entry.blocked=true
        else if(key===undefined) entry.declaration={part,name,start,end,value:''}
        else if(!entry.values.has(key)) entry.blocked=true
        else if(shorthand==='decorator' && entry.values.get(key)!==undefined) {
          const literal=entry.values.get(key)
          const value=close===end?'('+literal+')':'('+(literal.startsWith('-')?'('+literal+')':literal)
          entry.edits.push({part,name,start,end,value})
          if(close!==end) entry.edits.push({part,name,start:close,end:close,value:')'})
        } else if(entry.values.get(key)!==undefined) {
          let value=entry.values.get(key)
          if(shorthand===true) value=(name==='__proto__'?'["__proto__"]':name)+(env.compact?':':': ')+value
          else if(shorthand===false && value.startsWith('-')) value='('+value+')'
          entry.edits.push({part,name,start,end,value,runtime:entry.runtime})
        }
      }
    }
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
  for(const names of candidates.values()) for(const entry of names.values()) {
    if(entry.blocked || !entry.declaration || !entry.edits.length) continue
    // Computed enum members may run code even if every consumer reads
    // a constant. Keep the declaration and its import aliases intact.
    if(!entry.runtime) entry.edits.push(entry.declaration)
    for(const edit of entry.edits) {
      if(!sites.has(edit.part)) sites.set(edit.part,[])
      sites.get(edit.part).push(edit)
    }
  }
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const linked=new Map()
  for(const [part,edits] of sites) {
    const bytes=encoder.encode(part.source)
    const spans=[]
    let source='',cursor=0,position=0
    for(const {start,end,value} of edits.sort((a,b)=>a.start-b.start)) {
      if(start<cursor || end>bytes.length || source.length+value.length>maxInput) return
      source+=decoder.decode(bytes.subarray(cursor,start))+value
      position+=start-cursor
      if(value) {
        const next=position+encoder.encode(value).length
        spans.push(position+'-'+next)
        position=next
      }
      cursor=end
    }
    source+=decoder.decode(bytes.subarray(cursor))
    if(encoder.encode(source).length>maxInput) return
    if(env.syntax && spans.length &&
        !/\/\*!|\/\/!|@license|@preserve/.test(source)) {
      try {source=analyze('linked-syntax '+spans.join(' '),source)||source}
      catch(error) {if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error}
    }
    linked.set(part,source)
  }
  for(const [part,source] of linked) {
    part.source=source
    for(const {value,name,runtime} of sites.get(part)) {
      if(runtime) continue
      if(value) part.references.delete(name)
      else part.keep.delete(name)
    }
  }
}

// Keep the assignment at its evaluation site. The parser decides which
// declarations belong to this module, including in nested statements.
function projectHoist(env,source) {
  if(env.compact || !source.includes('var ') || !/[{(]/.test(source)) return
  const bytes=encoder.encode('w#hoist\n'+source)
  if(bytes.length>maxInput) return
  // A script can contain valid sloppy operations which the module
  // parser rejects. In that case leave its original declarations alone.
  try {
    const text=runPass(env.module,bytes)
    if(text.startsWith('=')) return text.slice(1)
  } catch(error) {
    if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
  }
}

// Link static modules in dependency order. Fall back to isolated scopes
// unless every binding is safe to share.
function projectScopeBundle(env,root,modules,graph,out,spec,mapped=false) {
  const {format,compact,options}=env
  const named=format==='iife' && !!options.globalName
  const common=(format==='cjs' || named) && root.esm && (root.exports.size || root.dynamicStar)
  // Static data modules need only per-file byte counts for a metafile.
  // Keep the same scope-aware binding rewrites as a build without metadata.
  const countBytes=options.metafile && !options.sourcemap && format==='esm' && !compact &&
    !options.lineLimit && !env.renamer?.pairs && !env.renamer?.identifiers && !options.keepNames && !root.exports.size &&
    modules.some(n=>n.data) && modules.every(n=>!n.common && !n.css && !n.injected && !n.topLevelAwait &&
      n.requests.every(e=>e.kind==='import-statement' && !e.dep.external && !e.star && !e.phase))
  if((!mapped && (options.sourcemap || options.metafile && !countBytes)) || options.globalName && !(named && common) || options.preserveFormatting ||
      named && (env.features&134217728)) return
  if(modules.some(node=>node.requests.some(e=>e.local && e.dep.esm && graph.edges.has(e)))) {
    const lazy=projectLazyScope(env,root,modules,graph)
    if(lazy!==undefined) return lazy
  }
  if(!root.esm && format==='cjs') return
  // In a host CommonJS entry, an ES import may coexist with reads of
  // the real module and exports. Never move this entry into a factory.
  const hostEntry=format==='cjs' && root.common && root.esm && !common &&
    root.requests.every(edge=>edge.kind==='import-statement' && edge.dep!==root && edge.dep.esm)
  let cyclic=false
  const conversion=!env.bundle && common && root.imports.size
  // A CommonJS entry with no exports needs no namespace facade.
  // Bind ordinary named imports to live reads of one require result.
  const namedHost=env.bundle && format==='cjs' && !common && root.esm && !root.common && !root.exports.size
  const bridges=new Map(),hostEdits=[]
  const schedule=new Map(),externals=new Map(),hostImports=new Map(),styleBindings=new Set()
  const requiredJSON=new Set(),importedJSON=new Set()
  for(const item of modules) for(const edge of item.requests) if(edge.dep?.loader==='json') {
    if(edge.kind==='require-call' && edge.local) requiredJSON.add(edge.dep)
    else importedJSON.add(edge.dep)
  }
  // Lazy JSON factories do not run until the original require call.
  // Declare these before eager data values. A shared import and require
  // must instead keep one cached object in the isolated module loader.
  const jsonFactories=new Set([...requiredJSON].filter(node=>!importedJSON.has(node)))
  if(jsonFactories.size) modules=[...modules.filter(node=>jsonFactories.has(node)),...modules.filter(node=>!jsonFactories.has(node))]
  const styleCounts=new Map(),indirectImports=new Map(),forwarded=new Map(),relayed=new Set()
  const counters=new Map(),factories=new Map()
  let reserved,factoryHelper
  function allocate(node,hint,restricted=false,prefer=false) {
    if(!reserved) {
      // Reserve a superset, including nested parameters and free globals.
      // The native pass separately validates every shared-scope read.
      reserved=new Set(common?['module','exports','require']:[])
      for(const item of modules) if(!item.data) {
        if(!factories.size || item.code.trim()) for(const local of item.imports.keys()) reserved.add(local)
        for(const m of item.code.matchAll(/[a-zA-Z_$][\w$]*/g)) reserved.add(m[0])
      }
    }
    const base=hint??projectDefaultName(env,node)
    // A forwarded namespace may take the original local spelling. The
    // declaration pass moves colliding bindings, and subsequent scope
    // validation still rejects any capture of a free reference.
    if(prefer && !restricted && !forwarded.has(base) && !counters.has(base)) {
      reserved.add(base)
      return base
    }
    let local=base,n=counters.get(base)??1
    if(restricted) reserved.add(base)
    while(reserved.has(local)) local=base+(++n)
    counters.set(base,n)
    reserved.add(local)
    return local
  }
  // A chain of static re-exports may end in a CommonJS leaf. Declare
  // its factory up front, then call it at the first dependency visit.
  // Keep executable or strict barrels isolated from sloppy factories.
  const hasCommon=modules.some(n=>n.common)
  const facade=format==='esm' && root.esm && hasCommon
  if((common || facade) && hasCommon) {
    if(compact || options.keepNames || env.renamer?.pairs || env.features&134217728 ||
        env.frame.extra&4096 || options.charset==='ascii') return
    for(const node of modules) {
      if(!node.common && (!facade || node.esm)) {
        if(!node.esm || node.data || node.css ||
            node.code.trim() && (!facade || node!==root || node.requests.some(e=>e.dep.common)) ||
            facade && node.requests.some(e=>e.dep.external || e.star || e.local)) return
        continue
      }
      if(node===root || node.esm || node.data || node.css || node.requests.length || node.indirect ||
          node.importValues || node.injected || node.source?.startsWith('#!')) return
      factories.set(node,{})
    }
    factoryHelper=allocate(root,'__commonJS')
    for(const [node,factory] of factories) {
      factory.name=allocate(node,'require_'+projectDefaultName(env,node).slice(0,-8))
      const flat={...node}
      projectRecords(env,flat,'',false)
      const code=projectFactory(env,factoryHelper+' '+factory.name+' '+jsQuoted(displayPath(node,'code'))+'\n'+flat.code)
      if(!code) return
      factory.code=projectComment(node)+code.slice(1).trimEnd()
    }
    modules=modules.filter(node=>!factories.has(node))
  }
  for(const node of modules) {
    if(node!==root) {
      if(node.styleNamespace && !node.requests.length && !env.renamer?.pairs) {
        schedule.set(node,{local:allocate(node),value:'{}',keep:new Set(),references:new Map(),names:[]})
        continue
      }
      const jsonFactory=jsonFactories.has(node)
      if((jsonFactory || node.css && node.styleStub && !node.classes) && !compact && !(env.features&134217728) &&
          !env.renamer?.pairs && options.charset!=='ascii') {
        // CSS has an empty CommonJS value. JSON factories retain their
        // full payload and never expose the ESM namespace to require.
        factoryHelper??=allocate(node,'__commonJS')
        const local=allocate(node,'require_'+projectDefaultName(env,node).slice(0,-8))
        const body=jsonFactory?transformWith(env.module,node.source,{loader:'json',format:'cjs',charset:'utf8'}).code:'module.exports = {};\n'
        const factory=projectFactory(env,factoryHelper+' '+local+' '+jsQuoted(displayPath(node,'code'))+'\n'+body)
        if(!factory) return
        schedule.set(node,{local,factory:true,code:factory.slice(1).trimEnd(),keep:new Set(),references:new Map(),names:[]})
        continue
      }
      if(node.sheet && !node.requests.length && !env.renamer?.pairs) {
        const local=allocate(node)
        styleBindings.add(local)
        // Reserve names in evaluation order. Actual use is discovered
        // in reverse order during tree shaking.
        const candidates=new Map()
        for(const key of graph.needed.get(node)){
          if(key==='default' || !/^[a-zA-Z_$][\w$]*$/.test(key))continue
          let name=key,n=styleCounts.get(key)??1
          while(styleBindings.has(name))name=key+(++n)
          styleCounts.set(key,n)
          styleBindings.add(name)
          reserved.add(name)
          candidates.set(key,name)
        }
        schedule.set(node,{local,candidates,classes:new Map(),keep:new Set(),references:new Map(),names:[]})
        continue
      }
      if(node.jsonFields && !requiredJSON.has(node) && !env.renamer?.pairs && !(env.frame.extra&4096)) {
        const local=allocate(node),json=new Map()
        for(const [key,member] of node.jsonMembers??[]) if(graph.needed.get(node).has(key)) {
          // The entry's identical import binding already reserves this
          // spelling. The scope pass still checks shadowing and captures.
          const direct=root.imports.get(key)
          const hint=options.charset==='ascii' && /[^\x00-\x7f]/.test(member.stem)?'_':member.stem
          const reuse=direct?.edge.dep===node && direct.key===key && key===hint
          json.set(member.local,reuse?key:allocate(node,hint))
        }
        schedule.set(node,{local,json,keep:new Set(),references:new Map(),names:[]})
        continue
      }
      if(node.loader==='binary' && modules.some(item=>!item.data && (item.code.includes('\\u') ||
          /\bUint8Array\b/.test(item.code)))) return
      const value=projectStaticValue(env,node,out,graph.needed.get(node))
      if(node.loader==='json' && value?.startsWith('JSON.parse(') &&
          modules.some(item=>!item.data && /\bJSON\b/.test(item.code))) return
      if(value!==undefined) {
        const local=allocate(node)
        schedule.set(node,{local,value,keep:new Set(),references:new Map(),names:[]})
        continue
      }
    }
    if(node.requests.some(e=>e.phase) || node.common && !(node===root && hostEntry) ||
        node.importValues || node.indirect || node.injected && !env.injected?.direct ||
        node.css || node.data || !node.origins) return
    for(const edge of node.requests) {
      // A self re-export doesn't advance the evaluation order.
      if(edge.dep===node && edge.kind==='import-statement' && !edge.local) continue
      if(conversion && edge.kind==='dynamic-import') {
        if(!bridges.has(node.nodeMode)) bridges.set(node.nodeMode,allocate(node,'__toESM'))
        const load=bridges.get(node.nodeMode)+'(require('+spec(edge.dep)+'))'
        hostEdits.push('call '+edge.local+' Promise.resolve().then(()=>'+load+')')
        continue
      }
      if(namedHost && node===root && edge.dep.external && edge.kind==='import-statement' &&
          !edge.star && !edge.assert && !Object.keys(edge.with??{}).length) {
        if(!graph.edges.has(edge)) continue
        const bindings=[...node.imports].filter(([,b])=>b.edge===edge)
        if(bindings.some(([,b])=>b.key===null || b.key==='default' || b.key==='__esModule')) return
        let item=hostImports.get(edge.dep)
        if(!item) hostImports.set(edge.dep,item={host:true})
        if(bindings.length) item.local??=allocate(root,'import_'+projectDefaultName(env,edge.dep).slice(0,-8))
        for(const [local,{key}] of bindings)
          hostEdits.push('read '+local+' '+item.local+(exportName(key)===key?'.'+key:'['+jsQuoted(key)+']'))
        externals.set(edge,item)
        continue
      }
      if((common && edge.dep.external || (common || facade) && factories.has(edge.dep)) &&
          edge.kind==='import-statement' && !edge.assert &&
          !Object.keys(edge.with??{}).length) {
        if(!graph.edges.has(edge)) continue
        // The host's require is a synchronous evaluation boundary. A
        // forwarded binding may be read long after this call returns.
        if(!conversion && !factories.size && [...node.imports.values()].some(b=>b.edge===edge)) return
        let item=hostImports.get(edge.dep)
        if(!item) hostImports.set(edge.dep,item={nodeMode:node.nodeMode})
        if(item.nodeMode!==node.nodeMode) return
        if(item.seen && (edge.star || item.star)) item.raw??=allocate(root,'__external')
        item.seen=true
        if(edge.star) item.star=true
        if(conversion && !edge.star) {
          const bindings=[...node.imports].filter(([,b])=>b.edge===edge)
          if(!item.local && (bindings.length || !edge.bound && env.omitRuntime)) {
            const star=bindings.find(([,b])=>b.key===null)?.[0]
            item.local=star && projectFactory(env,'local '+star) || allocate(root,'import_'+projectDefaultName(env,edge.dep).slice(0,-8))
          }
          for(const [local,{key}] of bindings) {
            if(key===null || key==='default' || key==='__esModule') item.bridge=true
            const field=key===null?'':exportName(key)===key?'.'+key:'['+jsQuoted(key)+']'
            hostEdits.push('read '+local+' '+item.local+field)
          }
        }
        externals.set(edge,item)
        continue
      }
      if(format==='esm' && edge.kind==='import-statement' && (!edge.star || node===root) &&
          (edge.dep.loader==='copy' || edge.dep.external && !edge.assert && !Object.keys(edge.with??{}).length)) {
        if(!graph.edges.has(edge)) continue
        const items=[]
        externals.set(edge,items)
        // Keep indirect bindings native. Reading a namespace property
        // would lose instantiation errors and snapshot mutable exports.
        for(const [key,b] of node.exports) {
          if(b?.edge!==edge || !graph.needed.get(node).has(key)) continue
          const occupied=node.imports.size || node.code.trim()
          if(!b.importedAs && occupied && b.key!==null && !env.localInject?.forwarded.has(node)) return
          let bindings=indirectImports.get(edge.dep)
          if(!bindings) indirectImports.set(edge.dep,bindings=new Map())
          if(bindings.has(b.key)) continue
          // ECMA-262 ResolveExport identifies the original binding. An
          // imported name can also be used locally, so retain its original
          // import clause even when the only live use is in another file.
          if(b.importedAs) {
            if(!edge.dep.external || b.key===null) continue
            const local=b.importedAs
            if(forwarded.has(local) || counters.has(local)) return
            bindings.set(b.key,local)
            forwarded.set(local,edge.dep)
            relayed.add(b)
            continue
          }
          const hint=b.key??key
          const stem=env.localInject?hint.replaceAll('.','_'):hint
          const base=/^[$A-Z_a-z][$\w]*$/.test(stem)?stem:'imported'
          const alias=b.key===key && hint===stem?env.injectedAliases?.get(node)?.get(key):undefined
          const local=alias??allocate(node,base,!projectFactory(env,'local '+base),occupied && !options.keepNames && !env.localInject)
          if(b.key===null || env.localInject) forwarded.set(local,edge.dep)
          bindings.set(b.key,local)
          items.push({local,key:b.key,indirect:true})
        }
        continue
      }
      // A side-effect stylesheet is emitted separately by projectStyles.
      if(edge.dep.css && !edge.dep.classes && !edge.dep.styleStub && !edge.bound && !edge.local) continue
      if(schedule.get(edge.dep)?.factory) {
        if(edge.local && edge.kind==='require-call' || edge.kind==='import-statement' && !edge.bound) continue
        return
      }
      if(edge.kind!=='import-statement' || edge.dep.external) return
      if(graph.edges.has(edge) && !schedule.has(edge.dep)) cyclic=true
    }
    schedule.set(node,{keep:new Set(),references:new Map(),renames:new Map()})
  }
  // The DFS order is already the module evaluation order. On a back
  // edge a later producer would otherwise be shaken before its consumer
  // requested the binding. Seed all named reads in the cycle first.
  if(cyclic) {
    if(externals.size || factories.size || graph.views.size) return
    for(const node of modules) {
      if(!node.esm || node.common || node.data || node.css || node.dynamicStar) return
      for(const {edge,key,unread} of node.imports.values()) {
        if(!graph.edges.has(edge) || unread && options.treeShaking!==false) continue
        const origin=edge.dep.origins?.get(key)
        if(!origin?.name || !schedule.has(origin.node)) return
        schedule.get(origin.node).keep.add(origin.name)
      }
    }
  }
  // Publish the identity before resolving members. A module that exports
  // its own namespace reaches this record again through its own getters.
  const captured=new Map()
  let entry
  if(common) {
    const name=allocate(root,projectDefaultName(env,root).slice(0,-8)+'_exports')
    entry={node:root,name,members:[]}
    captured.set(root,entry)
  }
  function capture(node) {
    const part=schedule.get(node)
    if(!part || !node.esm && !part.json) return
    // An inner star can be sealed only after enumeration. A cycle or
    // a further dependency needs the isolated module loader instead.
    if(node.dynamicStar && (!common || node===root || node.requests.some(e=>!e.dep.external || !e.star))) return
    if(captured.has(node)) {
      if(entry && node===root) entry.view=true
      return captured.get(node)
    }
    const name=allocate(node,projectDefaultName(env,node).slice(0,-8)+'_exports')
    const ns={node,name,members:[]}
    captured.set(node,ns)
    for(const [key,binding] of node.exports) {
      if(!binding) continue
      const origin=resolve(node,key)
      if(!origin?.name || !schedule.has(origin.node)) return
      schedule.get(origin.node).keep.add(origin.name)
      ns.members.push({key,origin})
    }
    ns.members.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
    return ns
  }
  function resolve(node,key) {
    const origin=node.origins?.get(key)??(!node.origins && (key==='default'||node.sheet)?{node,name:key}:undefined)
    const name=origin && indirectImports.get(origin.node)?.get(origin.name)
    if(name && forwarded.get(name)===origin.node) return {name,node:origin.node,forwarded:true}
    if(origin?.name===null) return capture(origin.node)
    const leaf=origin && schedule.get(origin.node)
    if(leaf?.json?.has(origin.name)) return {node:origin.node,name:leaf.json.get(origin.name)}
    if(leaf?.classes && origin.name!=='default') {
      const key=origin.name
      if(!Object.hasOwn(origin.node.classes,key))return
      if(!leaf.classes.has(key)){
        const name=leaf.candidates.get(key)
        leaf.classes.set(key,name && projectFactory(env,'local '+name)?name:allocate(origin.node,'style'))
      }
      return {node:origin.node,name:leaf.classes.get(key)}
    }
    if(leaf?.local && (origin.name==='default' || origin.name===origin.node.exports.get('default').local)) {
      return {node:origin.node,name:leaf.local}
    }
    return origin
  }
  const exports=[],snapshots=[]
  for(const key of [...graph.needed.get(root)].sort()) {
    const binding=root.origins.get(key)
    const imported=indirectImports.get(binding?.node)?.get(binding.name)
    if(imported) {
      exports.push({local:imported,key})
      continue
    }
    const item=hostImports.get(binding?.node)
    if(item) {
      const prop=binding.name
      if(!item.local) {
        const stem=key.replace(/[^A-Za-z0-9_$]+/g,'_')
        const hint=prop===null && /^[$A-Z_a-z][$\w]*$/.test(stem) && projectFactory(env,'local '+stem)?stem:
          'import_'+projectDefaultName(env,binding.node).slice(0,-8)
        item.local=allocate(root,hint)
      }
      if(prop===null || prop==='default' || factories.has(binding.node)) item.bridge=true
      const field=prop===null?'':exportName(prop)===prop?'.'+prop:'['+jsQuoted(prop)+']'
      if(facade) {
        // An ES export clause needs an identifier. Evaluate the property
        // once, after all forwarded modules have finished loading.
        let local=item.local
        if(field) {
          const stem=/^[$A-Z_a-z][$\w]*$/.test(key)?key:'value'
          local=allocate(root,'export_'+stem)
          snapshots.push('var '+local+' = '+item.local+field+';')
        }
        exports.push({key,local})
      }else entry.members.push({key,origin:{external:item.local+field}})
      continue
    }
    const origin=resolve(root,key)
    if(!origin?.name || !schedule.has(origin.node)) return
    if(entry) {
      entry.members.push({key,origin})
      if(origin===entry) entry.self=true
    }
    schedule.get(origin.node).keep.add(origin.name)
    exports.push({local:origin.name,key,node:origin.node})
  }
  const publicNames=new Set(exports.map(e=>e.local))
  // Reserve generated default names before allocating shared locals.
  if(!compact && !options.keepNames && !env.renamer?.pairs) for(const [node,part] of schedule) {
    if(!part.local && node.generatedDefault)
      part.allocated=allocate(node)
  }
  function emitted(node,name) {
    if(node.external) return name
    const part=schedule.get(node)
    return part.allocated && name===node.generatedDefault?part.allocated:part.renames?.get(name)??name
  }
  // Propagate demand backwards, including through export stars. A binding
  // used by two importers must survive pruning in their shared dependency.
  const shake=env.options.treeShaking!==false && (env.bundle || !!env.options.treeShaking),owners=new Map(forwarded)
  for(let i=modules.length-1;i>=0;i--) {
    const node=modules[i],part=schedule.get(node)
    if(part.local) {
      if(part.factory) {
        owners.set(part.local,node)
        continue
      }
      if(!part.keep.size && shake) continue
      if(owners.has(part.local)) return
      owners.set(part.local,node)
      let source=''
      if(part.json) {
        // Shared values are evaluated once. Reading a named import does
        // not read back through the mutable default object.
        const fields=[]
        for(const [key,value] of node.jsonFields) {
          const local=part.json.get(node.jsonMembers?.get(key)?.local)
          const name=part.keep.has(local)?local:undefined
          if(name) {
            if(owners.has(name)) return
            owners.set(name,node)
            source+='var '+name+'='+value+';'
          }
          const label=key==='__proto__'?'["__proto__"]':exportName(key)
          fields.push(label===name?name:label+':'+(name??value))
        }
        if(part.keep.has(part.local) || !shake) {
          const object=node.jsonMultiline?'{\n'+fields.join(',\n')+'\n}':'{'+fields.join(',')+'}'
          source+='var '+part.local+'='+object+';'
        }
      }else if(part.classes){
        // Named imports are separate values. Mutating the default object
        // must never mutate an imported binding (or another module).
        // Class export declaration order comes from the sheet. Importers
        // can request the same names in different orders.
        for(const key of node.sheet.locals.keys()){
          const name=part.classes.get(key)
          if(!name) continue
          if(owners.has(name))return
          owners.set(name,node)
          source+='var '+name+'='+jsQuoted(node.classes[key])+';'
        }
        if(part.keep.has(part.local) || !shake){
          const fields=Object.entries(node.classes).map(([key,value])=>{
            const name=part.classes.get(key)
            if(key==='__proto__')return '["__proto__"]:'+(name??jsQuoted(value))
            if(name===key && !(env.frame.extra&8))return name
            return exportName(key)+':'+(name??jsQuoted(value))
          })
          const object=fields.length?'{\n'+fields.join(',\n')+'\n}':'{}'
          source+='var '+part.local+'='+object+';'
        }
      }else source='var '+part.local+'='+part.value+';'
      if(encoder.encode(source).length>maxInput) return
      try {
        part.code=transformWith(env.module,source,{loader:'js',minifyWhitespace:compact,charset:options.charset},false,'Build').code.trimEnd()
      } catch(error) {
        if(error instanceof SyntaxError || error instanceof RangeError) return
        throw error
      }
      continue
    }
    // A direct ESM binding can receive an optimizer hint from the
    // producer. Do not propagate through re-exports or dynamic namespaces.
    const keep=[...part.keep]
    if(shake && env.syntax && !node.common && !options.keepNames) {
      for(const [local,{edge,key,injected}] of node.imports) {
        const dep=edge.dep
        if(injected || key===null || edge.phase || dep?.common || !dep?.esm || dep.requests.length) continue
        const kind=dep.inlineFunctions?.get(dep.exports.get(key)?.local)
        if(kind==='1' || kind==='2') keep.push('~'+kind+local)
      }
    }
    const roots=shake?keep.join(' ')+'\n'+[...node.imports.keys()].join(' ')+'\n':''
    const copy={...node}
    try {
      // Resolve injected reads through the same native binding checks as
      // ordinary imports. No getters or namespace objects escape this pass.
      const context=env.injected?{...env,definitions:env.injected.direct}:env
      const reusable=shake && !mapped &&
        !env.syntax && !env.renamer?.filter && !env.renamer?.identifiers && !env.renamer?.pairs &&
        !env.injected && !env.definitions && !env.omitRuntime &&
        !node.hostRequire && !node.common && !node.storageNames
      // Plain JS can reuse the full output only when every declaration
      // is retained. Typed candidates also carry their import read set.
      const retained=reusable && node.directExports && node.loader==='js' && !node.requests.length &&
        node.exports.size && [...node.exports.values()].every(binding=>part.keep.has(binding.local))
      const flat=reusable && node.flat?.roots===roots && node.flat
      if(flat) copy.code=flat.code
      const lines=retained?[]:flat?flat.lines:projectRecords(context,copy,roots,false)
      if(mapped) part.record={code:copy.code,mappings:copy.mappings}
      const readsForNode=node===root && (conversion || namedHost)?hostEdits.slice():[]
      const emptyReads=new Set()
      for(const [local,{key,edge}] of node.imports) {
        const dep=edge.dep
        // Empty scripts have no named exports. A namespace or default
        // import can still observe the CommonJS object's identity.
        if(key===null || key==='default' || dep.external || !schedule.has(dep) || dep.common ||
            !projectNoExports(dep) || dep.requests.length || dep.code.trim()) continue
        emptyReads.add(local)
        readsForNode.push('read '+local+' (void 0)')
      }
      if(readsForNode.length && copy.code) {
        const input=readsForNode.join('\n')+'\n\n'+copy.code
        if(encoder.encode(input).length>=maxInput) return
        const linked=projectExternalEdit(env,input)
        if(!linked) return
        copy.code=transformWith(env.module,linked.slice(1),{loader:'js',minifyWhitespace:compact,charset:options.charset},false,'Build').code
      }
      if(factoryHelper) {
        const calls=[]
        for(const edge of node.requests) if(edge.local && schedule.get(edge.dep)?.factory) {
          const name=schedule.get(edge.dep).local
          part.references.set(name,{node:edge.dep,name})
          calls.push('call '+edge.local+' '+name+'()')
        }
        if(calls.length) {
          const input=calls.join('\n')+'\n\n'+copy.code
          if(encoder.encode(input).length>=maxInput) return
          const linked=projectExternalEdit(env,input)
          if(!linked) return
          copy.code=linked.slice(1)
        }
      }
      const used=new Set(lines.filter(line=>line.startsWith('U ')).map(line=>line.slice(2)))
      const edits=[]
      part.externalNames=[]
      for(const [local,binding] of node.imports) {
        const {edge,key}=binding
        if(relayed.has(binding)) {
          externals.get(edge).push({local,key})
          part.references.set(local,{name:local,node:edge.dep,forwarded:true})
          continue
        }
        if(shake && !used.has(local) || emptyReads.has(local)) continue
        if(externals.has(edge)) {
          if(common || facade || externals.get(edge).host) continue
          if(owners.has(local)) return
          owners.set(local,node)
          externals.get(edge).push({local,key})
          part.externalNames.push(local)
          continue
        }
        if(edge.dep===node && key===null) {
          const ns=capture(node)
          if(!ns) return
          part.references.set(local,ns)
          continue
        }
        if(key===null) {
          const leaf=schedule.get(edge.dep)
          if(!leaf || edge.dep.dynamicStar || !edge.dep.esm && !leaf.classes && !leaf.json &&
              !edge.dep.styleNamespace && edge.assert?.type!=='json') return
          edits.push(local+(leaf.json || edge.assert?.type==='json'?'=@':'=*'))
          continue
        }
        const origin=resolve(edge.dep,key)
        if(!origin?.name || !origin.forwarded && !schedule.has(origin.node)) return
        schedule.get(origin.node)?.keep.add(origin.name)
        part.references.set(local,origin)
      }
      if(edits.length) {
        if(copy.code.includes('__rb_ns_') || copy.code.includes('\\u')) return
        const request=encoder.encode('w@'+edits.join(' ')+'\n'+copy.code)
        if(request.length>maxInput) return
        const plan=runPass(env.module,request)
        if(!plan) return
        const split=plan.indexOf('\n')
        if(plan[0]!=='Q' || split<0) throw new Error('Invalid module rewrite plan')
        copy.code=plan.slice(split+1)
        const reads=[]
        let argumentsOnly
        for(const item of plan.slice(0,split).split(' ').slice(1)) {
          const [path,index]=item.split('='),[local,key]=path.split('.')
          const {edge}=node.imports.get(local),dep=edge.dep
          const asserted=edge.assert?.type==='json'
          if(key==='*') {
            if(asserted) return
            const ns=capture(dep)
            if(!ns) return
            part.references.set(local,ns)
            continue
          }
          const origin=resolve(dep,key)
          const temp='__rb_ns_'+index
          if(node.imports.has(temp)) return
          // A closed ES namespace has no fallback prototype or dynamic
          // exports. Keep its side effects, but don't keep all its named
          // exports alive just to read a missing property.
          if(asserted && key!=='default' || !origin && (dep.esm || dep.css) && !dep.common && !dep.dynamicStar &&
              !dep.external && !dep.data && !dep.exports.get(key)) {
            // prepare() reserved this prefix and already checked scope,
            // receivers and writes. Only an isolated argument or element
            // can omit parentheses around the unary expression.
            argumentsOnly??=new Set(Array.from(copy.code.matchAll(/[(,\[]\s*(__rb_ns_\d+)\s*(?=[,)\]])/g),m=>m[1]))
            reads.push('read '+temp+(argumentsOnly.has(temp)?' void 0':' (void 0)'))
            continue
          }
          // An internal relay can forward a CommonJS property. Keep the
          // read at its use site so getters run only when actually read.
          const host=facade && hostImports.get(origin?.node)
          if(host && origin.name!==null) {
            host.local??=allocate(root,'import_'+projectDefaultName(env,origin.node).slice(0,-8))
            host.bridge=true
            const prop=origin.name
            const field=exportName(prop)===prop?'.'+prop:'['+jsQuoted(prop)+']'
            reads.push('read '+temp+' '+host.local+field)
            continue
          }
          if(!origin?.name || !origin.forwarded && !schedule.has(origin.node) || origin.name.startsWith('__rb_ns_')) return
          schedule.get(origin.node)?.keep.add(origin.name)
          part.references.set(temp,origin)
        }
        if(reads.length) {
          const input=reads.join('\n')+'\n\n'+copy.code
          if(encoder.encode(input).length>=maxInput) return
          const linked=projectExternalEdit(env,input)
          if(!linked) return
          copy.code=linked.slice(1)
        }
      }
      const {directives,body}=projectPrologue(env.module,copy.code)
      part.directives=directives
      part.source=body
    } catch(error) {
      if(error instanceof SyntaxError || error instanceof RangeError) return
      throw error
    }
  }
  if(cyclic && captured.size) return
  if(shake && env.bundle && !cyclic) projectLinkedConstants(env,schedule,exports,captured)
  const legacyNames=env.omitRuntime && !compact && !options.keepNames && !env.renamer.identifiers &&
    modules.some(n=>n.config?.compilerOptions?.experimentalDecorators && n.source.includes('@'))
  // Only declarations surviving tree shaking can reserve a name.
  // Allocate them in dependency order before resolving any aliases.
  if((modules.length>1 || forwarded.size) && !options.keepNames && !env.renamer?.pairs) {
    const claimed=new Set(forwarded.keys()),declarations=new Map(),namespaces=new Map()
    const typed=!compact && !cyclic && modules.some(n=>n.loader==='ts' || n.loader==='tsx')
    const fixed=new Set(),components=new Map()
    for(const [node,part] of schedule) {
      if(part.local || !node.esm || !part.source) continue
      const markup=options.jsx==='preserve' && (node.loader==='jsx' || node.loader==='tsx')
      // For a plain module with no import edits, the linker already
      // returns the declaration inventory on its first line. Retain the
      // rest for emission if allocating names leaves the header empty.
      const prepare=!typed && !markup && !env.syntax && !env.omitRuntime && !cyclic &&
        !env.localInject && !env.injected && !common && !part.references.size &&
        !part.externalNames.length && !part.allocated
      const input=encoder.encode((markup?'w?x\n':typed?'w?+\n':prepare?'w\n':'w?\n')+part.source)
      if(input.length>maxInput) return
      let result
      try {
        result=runPass(env.module,input)
        if(prepare) {
          if(result.startsWith('D')) {
            part.prepared=result
            result=result.slice(0,result.indexOf('\n'))
          } else {
            const fallback=encoder.encode('w?\n'+part.source)
            if(fallback.length>maxInput) return
            result=runPass(env.module,fallback)
          }
        }
      }
      catch(error) {
        if(error instanceof SyntaxError || error instanceof RangeError) return
        throw error
      }
      if(!result.startsWith('D')) return
      const locals=new Set()
      if(typed && legacyNames && !markup) part.free=new Set()
      declarations.set(node,locals)
      for(const item of result.split(' ').slice(1)) {
        if(item[0]==='?' || item[0]==='@') {
          const key=item.slice(1)
          const ref=part.references.get(key)
          part.free?.add(key)
          if(!ref) claimed.add(key)
          else if(item[0]==='@' && /^[a-z]/.test(ref.name)) {
            if(!schedule.has(ref.node)) return
            if(!components.has(ref.node)) components.set(ref.node,new Set())
            components.get(ref.node).add(ref.name)
          }
        } else if(item[0]==='+') {
          const [outer,inner]=item.slice(1).split('=')
          if(!namespaces.has(outer)) namespaces.set(outer,[])
          namespaces.get(outer).push({node,part,inner})
        } else {
          locals.add(item)
          fixed.add(item)
        }
      }
    }
    // Reserve unbound reads before allocating declarations. Simple
    // namespace parameters can yield their spelling to a module binding
    // since the native pass validates all references to these parameters.
    const displaced=new Map()
    if(env.localInject && declarations.has(root)) for(const name of declarations.get(root)) claimed.add(name)
    for(const [node,locals] of declarations) for(const name of locals) {
      if(env.localInject && node===root) continue
      const alias=env.injectedAliases?.get(node)?.get(name)
      if(alias && node.exports.get(name)?.local===name) {
        if(claimed.has(alias) || fixed.has(alias)) return
        claimed.add(alias)
        schedule.get(node).renames.set(name,alias)
        continue
      }
      if(name===node.generatedDefault || name.startsWith('__rb_ns_') ||
        env.omitRuntime && node.generatedDefault && name===node.generatedDefault+'_home') continue
      // A simple JSX tag denotes an intrinsic if its first character
      // is lowercase. Move the defining binding, including ordinary reads.
      if(components.get(node)?.has(name)) {
        const next=allocate(node,name[0].toUpperCase()+name.slice(1))
        const provider=schedule.get(node)
        provider.renames.set(name,next)
        ;(provider.components??=new Set()).add(name)
        claimed.add(next)
        continue
      }
      if(!claimed.has(name)) {claimed.add(name);continue}
      const inner=name+'2'
      const reuse=namespaces.get(name)?.some(x=>x.inner===inner && x.node!==node) &&
        !claimed.has(inner) && !fixed.has(inner)
      const next=reuse?inner:allocate(node,name)
      schedule.get(node).renames.set(name,next)
      claimed.add(next)
      if(reuse) displaced.set(name,inner)
    }
    for(const [name,inner] of displaced) {
      const next=allocate(root,name)
      for(const item of namespaces.get(name)) if(item.inner===inner) {
        const {part}=item
        if(!part.renames.has(name)) return
        ;(part.parameters??=new Map()).set(name,next)
      }
    }
  }
  for(const [node,part] of schedule) {
    if(part.local) continue
    let result
    try {
      const aliases=[]
      if(options.jsx==='preserve' && (node.loader==='jsx' || node.loader==='tsx')) aliases.push(':jsx')
      if(env.syntax) aliases.push("&")
      if(env.localInject && node===root) aliases.push(':unbundled')
      if(env.omitRuntime) aliases.push(':before')
      // A pass-through script or an output with no module markers can
      // execute in sloppy mode. Preserve strict provider semantics.
      if(node.esm && env.injected?.providers.has(node.id) && format==='esm' && !root.esm)
        aliases.push(':script')
      // A lone script in an IIFE keeps its original strictness. Parsing
      // it as a module would reject valid sloppy-mode operations.
      if(!node.esm && modules.length===1 && format==='iife') aliases.push('%')
      if(!env.omitRuntime && (cyclic || common && (hostImports.size || modules.length>1))) aliases.push('^')
      // Executable output can be observed through live imports during evaluation.
      // A self-import must retain the same initialization barrier as a direct read.
      const self=new Set([...part.references.values()].filter(r=>r.node===node).map(r=>r.name))
      for(const name of part.keep) if(self.has(name) || !env.omitRuntime && (cyclic || publicNames.has(name) || captured.has(node)))
        aliases.push('!'+emitted(node,name))
      if(part.allocated) aliases.push('~'+node.generatedDefault+'='+part.allocated)
      for(const local of part.externalNames) aliases.push(local+'='+local)
      let heritage=false
      for(const [local,origin] of part.references) {
        const name=emitted(origin.node,origin.name)
        aliases.push(local+'='+name)
        if(shake && !cyclic && schedule.get(origin.node)?.classesOnly?.has(name)) {
          aliases.push('+'+local)
          heritage=true
        }
      }
      if(heritage) for(const name of part.keep) aliases.push('-'+emitted(node,name))
      if(part.renames.size) {
        const edits=Array.from(part.renames,([old,fresh])=>old+'='+fresh+
          (part.parameters?.has(old)?':'+part.parameters.get(old):''))
        if(env.omitRuntime) edits.push(':before')
        if(env.injectedAliases) edits.push(':inject')
        if(options.jsx==='preserve' && (node.loader==='jsx' || node.loader==='tsx')) edits.push(':jsx')
        for(const name of part.components??[]) edits.push(':component:'+name)
        const request=encoder.encode('w@'+edits.join(' ')+'\n'+part.source)
        if(request.length>maxInput) return
        const plan=runPass(env.module,request)
        if(!plan.startsWith('Q\n')) return
        part.source=plan.slice(2)
      }
      if(part.prepared && !part.renames.size && !aliases.length) result=part.prepared
      else {
        const input=encoder.encode('w'+aliases.join(' ')+'\n'+part.source)
        if(input.length>maxInput) return
        result=runPass(env.module,input)
      }
    } catch(error) {
      if(error instanceof SyntaxError || error instanceof RangeError) return
      throw error
    }
    if(!result) return
    const first=result.indexOf('\n'),second=result.indexOf('\n',first+1)
    if(first<0 || second<0 || result[0]!=='D' || result[first+1]!=='R') throw new Error('Invalid scope header')
    for(const name of result.slice(0,first).split(' ').slice(1)) {
      if(owners.has(name) && owners.get(name)!==node) return
      owners.set(name,node)
    }
    part.names=result.slice(first+1,second).split(' ').slice(1)
    const flags=result.indexOf('\n',second+1)
    if(flags<0 || result[second+1]!=='F') return
    const context=result.slice(second+2,flags)
    if(!node.esm && modules.length>1 && (!context.includes('P') || context.includes('X'))) return
    if(context.includes('T') && format!=='esm') return
    part.strict=context.includes('S') || part.directives.some(strictDirective)
    part.strictBody=context.includes('X')
    part.strictFunction=context.includes('W')
    if(context.includes('C')) part.classesOnly=new Set(result.slice(0,first).split(' ').slice(1))
    // Format conversion validates scope and strictness too, but has
    // no linked modules that would require widening local declarations.
    part.code=env.bundle?result.slice(flags+1).trim():part.source.trim()
    if(graph.cycles?.has(node)) part.code=projectCycleBody(env,part).code
    // D certifies only direct scalar declarations and functions. A
    // function's own var declarations cannot escape to module scope.
    if(env.bundle && (!context.includes('D') || graph.cycles?.has(node))) {
      part.code=projectHoist(env,part.code)??part.code
    }
    if(common && !named && options.platform==='node' && !options.keepNames && /\b(exports|module)\b/.test(part.code) ||
        env.bundle && format==='esm' && !options.keepNames && !env.renamer?.identifiers &&
        modules.length===1 && !node.esm && !node.common && /\brequire\b/.test(part.code))
      part.code=renameRun(env.module,compact?'34':'32',part.code)
  }
  const parts=[]
  const legacy=!!(env.features & 134217728)
  const shrinkViews=hostEntry && captured.size && !entry && !externals.size && !factories.size &&
    env.renamer?.identifiers && !env.renamer.pairs && !legacy
  const nl=compact?'':'\n'
  let helper,register,convert,forward,target
  let loader='require'
  if(named && env.bundle && [...hostImports.keys()].some(dep=>dep.external)) {
    if(['require','Error','Proxy'].some(k=>owners.has(k))) return
    loader=allocate(root,'__require')
    if(!env.omitRuntime) parts.push(projectExternalEdit(env,'host '+loader).trimEnd())
  }
  if(factoryHelper && !env.omitRuntime) {
    const runtime=projectFactory(env,'runtime '+factoryHelper)
    if(!runtime) return
    parts.push(runtime.trimEnd())
  }
  if(facade) {
    for(const item of hostImports.values()) if(item.bridge && !bridges.has(item.nodeMode)) {
      const name=allocate(root,'__toESM')
      bridges.set(item.nodeMode,name)
      if(!env.omitRuntime) parts.push(projectModuleBridge(env,name,item.nodeMode).trimEnd())
    }
  }
  if(captured.size) {
    // Intrinsics used by the runtime must remain outside module scopes
    // that shadow them. In that case keep the isolated loader.
    const privateView=!entry || captured.size>1 || entry.view && (named || !entry.self)
    if(privateView && ['Object','Symbol','Proxy','Reflect'].some(k=>owners.has(k))) return
    helper=privateView?allocate(root,'__namespace'):''
    register=allocate(root,'__export')
    if(entry) {
      convert=allocate(root,'__toCommonJS')
      for(const node of modules) if(node!==root && node.dynamicStar &&
          (!captured.has(node) || root.requests.some(e=>e.dep===node && e.star))) return
      forward=modules.some(n=>n.dynamicStar)?allocate(root,'__reExport'):''
      if(!named) target=env.omitRuntime?'module.exports':allocate(root,entry.name+'_cjs')
      else if(entry.view && !env.omitRuntime) entry.storage=allocate(root,entry.name+'_bindings')
      for(const item of hostImports.values()) if(item.bridge && !bridges.has(item.nodeMode))
        bridges.set(item.nodeMode,allocate(root,'__toESM'))
      if(!env.omitRuntime) {
        parts.push(projectFactory(env,(named?'isolated ':'facade ')+convert+' '+forward))
        for(const [nodeMode,name] of bridges) parts.push(projectModuleBridge(env,name,nodeMode).trimEnd())
      }
    }
    for(const {name,node} of captured.values()) {
      if(legacy && node.exports.has('__proto__')) return
      owners.set(name,node)
    }
    if(!env.omitRuntime && !shrinkViews) parts.push(projectNamespaceRuntime(env,helper,register))
  }
  for(const [node,{keep,references,names,code,renames,free}] of schedule) {
    for(const name of keep) if(owners.get(emitted(node,name))!==node) return
    // Sharing a scope must not capture a global or an aliased reference
    // inside a function that already binds the target name.
    for(const name of names) {
      const owner=owners.get(name)
      if(owner && owner!==node) {
        // After the scope-aware rename, occurrences of the previous
        // spelling are bound in inner scopes of this same module.
        // A method key or a nested declaration can share a spelling
        // with a sibling export. Check the native lexical inventory.
        if(renames?.has(name) || free && !free.has(name)) continue
        const binding=references.get(name)
        // Native scope analysis reports the original local spelling
        // and checks captures while rewriting the import. Validate its
        // emitted destination, which may now belong to a different name.
        if(!binding || owners.get(emitted(binding.node,binding.name))!==binding.node) return
      }
    }
    if(!externals.size && !captured.size && code) parts.push((compact || env.localInject?'':projectComment(node))+code)
  }
  if(facade && shake && !options.ignoreAnnotations) {
    for(const [dep,factory] of factories)
      if(dep.sideEffects===false && !hostImports.get(dep)?.local) factory.unused=true
  }
  for(const factory of factories.values()) if(!factory.unused) parts.push(factory.code)
  if(externals.size || captured.size) {
    // Publish namespace getters on entry and evaluate the body on exit.
    // Interleave imports with the first visit to each dependency to
    // preserve host side effects.
    const seen=new Set()
    let previous
    function append(node,code) {
      if(!code) return
      if(node===previous) parts[parts.length-1]+=(compact?'':'\n')+code
      else parts.push((compact || !env.bundle || env.localInject?'':projectComment(node))+code)
      previous=node
    }
    function visit(node) {
      if(seen.has(node)) return
      seen.add(node)
      const ns=captured.get(node)
      if(ns) {
        const assign=compact?'=':' = '
        let code='var '+ns.name+assign+'{};'
        if(ns.members.length) {
          const fields=ns.members.map(({key,origin})=>{
            const value=origin.external??emitted(origin.node,origin.name)
            const read=legacy?'function(){return '+value+'}':(compact?'()=>':'() => ')+value
            const label=key==='__proto__'?'["__proto__"]':
              node.jsonFields && options.charset==='ascii' && /[^\x00-\x7f]/.test(key)?asciiJSON(key):exportName(key)
            return label+(compact?':':': ')+read
          })
          code+=nl+register+'('+ns.name+(compact?',{':', {\n  ')+fields.join(compact?',':',\n  ')+nl+'});'
        }
        if(ns===entry && !named) {
          const value=convert+'('+ns.name+');'
          if(env.omitRuntime) code+=nl+'module.exports'+assign+value
          else {
            code+=nl+'var '+target+assign+value+nl+'if(typeof module!=="undefined")module.exports='+target+';'
            if(entry.self) code+=nl+ns.name+assign+target+';'
          }
        }
        // An authored self re-export denotes the CommonJS entry. A
        // private namespace has separate identity and no host marker.
        // Converting a namespace proxy would snapshot mutable values.
        // Retain the original getters for publication at IIFE completion.
        if(ns.storage) code+=nl+'var '+ns.storage+assign+ns.name+';'
        if(!env.omitRuntime && !node.dynamicStar && (ns!==entry || entry.view && (named || !entry.self)))
          code+=nl+'var '+ns.name+assign+helper+'('+ns.name+');'
        append(node,code)
      }
      for(const edge of node.requests) {
        if(!graph.edges.has(edge)) continue
        if(!externals.has(edge)) {
          if(schedule.has(edge.dep)) visit(edge.dep)
          continue
        }
        const path=spec(edge.dep,false,edge)
        if(common || facade || externals.get(edge).host) {
          const item=externals.get(edge)
          const factory=factories.get(edge.dep)
          if(factory?.unused) continue
          let call=factory?factory.name+'()':loader+'('+path+')'
          if(item.raw) {
            // An export star needs the original object even when a
            // default or namespace re-export also needs an ES facade.
            if(!item.initialized) append(node,'var '+item.raw+(compact?'=':' = ')+call+';')
            item.initialized=true
            call=item.raw
          }
          if(edge.star) {
            const comma=compact?',':', '
            append(node,forward+'('+ns.name+comma+call+(ns===entry && target?comma+target:'')+');')
          } else if(!item.loaded) {
            item.loaded=true
            const source=item.bridge?bridges.get(item.nodeMode)+'('+call+')':call
            if(item.local || !item.raw) append(node,item.local?'var '+item.local+(compact?'=':' = ')+source+';':call+';')
          }
          continue
        }
        const source=edge.star?'export * from '+path+';':projectImportStatement(path,externals.get(edge))
        append(node,transformWith(env.module,source,{loader:'js',minifyWhitespace:compact,charset:options.charset},false,'Build').code.trimEnd())
      }
      if(ns && ns!==entry && node.dynamicStar && !env.omitRuntime)
        append(node,'var '+ns.name+'='+helper+'('+ns.name+');')
      append(node,schedule.get(node).code)
    }
    visit(root)
    for(const code of snapshots) append(root,code)
    if(seen.size!==schedule.size) return
  }
  if(format==='cjs' && ['module','exports','require','__filename','__dirname'].some(k=>owners.has(k))) return
  let text=parts.join(compact?'':env.localInject?'\n':'\n\n')
  // Keep source character estimates per output. Only a flattened sheet
  // contributes a JS export stub, and each such stub is counted once.
  if(styleBindings.size && env.renamer?.identifiers) {
    const direct=new Map()
    for(const [node,part] of schedule) for(const [local,origin] of part.references) {
      if(origin.node?.sheet && node.imports.has(local)) direct.set(origin.name,local)
    }
    const binding=name=>name+'='+(direct.get(name)??'')
    for(const [node,part] of schedule) if(part.classes && part.code) {
      const names=[part.keep.has(part.local) || !shake?binding(part.local):'']
      for(const name of part.classes.values()) names.push(binding(name))
      graph.styleSlots??=[]
      graph.styleSlots.push({bytes:node.sheet.bytes,names})
    }
  }
  if(shrinkViews) {
    const runtime=projectFactory(env,'register-runtime '+register)
    const layout=['h:'+register,...Array.from(captured.values(),ns=>'n:'+ns.name)]
    const renamed=renameJS(env.module,{...env.renamer,implicit:false},runtime+text,true,false,true,
      modules.map(node=>node.source),[],layout.join(','))
    if(!renamed) return
    text=env.omitRuntime?renamed.slice(renamed.indexOf('\n')+1):projectNamespaceRuntime(env,helper)+'\n'+renamed
    graph.renamed=true
  }
  const entryPart=schedule.get(root)
  const prologue=entryPart.directives.filter(item=>format!=='esm' || !strictDirective(item)).join('')
  const directive='"use strict";'
  if(format==='esm'){
    // A script without import/export markers can be evaluated as a
    // script by its host. All consumers in this merged scope have
    // already been checked for strict-mode equivalence.
    if(!env.omitRuntime && !root.esm && modules.some(node=>schedule.get(node).strictFunction))
      text=directive+nl+text
    const names=exports.map(({key,local,node})=>{
      const symbol=node?emitted(node,local):local
      return symbol===key?key:symbol+' as '+exportName(key)
    })
    if(names.length) text+=compact?'export{'+names.join(',')+'};':
      (text?'\n':'')+'export {\n  '+names.join(',\n  ')+'\n};'
    const output=prologue+(text && !compact?(prologue?nl:'')+text+nl:text)
    if(mapped || countBytes) {
      const units=[]
      for(const [node,part] of schedule) if(part.code) {
        const aliases=new Map()
        for(const [local,origin] of part.references) aliases.set(local,emitted(origin.node,origin.name))
        units.push({node,record:part.record,body:part.code+'\n',aliases})
      }
      return projectMappedBundle(env,root,graph,out,output,units)
    }
    if(legacyNames && encoder.encode(output).length+12<maxInput)
      return renameRun(env.module,String(8192|1024|1),output)
    return output
  }
  const explicit=prologue || (entryPart.strict?directive+nl:'')
  // The implicit guard is part of the executable runtime. Explicit
  // directives stay in the source prologue in both output modes.
  const strict=!env.omitRuntime && !entryPart.strict && modules.some(node=>node.esm && schedule.get(node).strictBody)
  if(factories.size && (strict || entryPart.strict || prologue)) return
  if(format==='iife') {
    if(strict) text=directive+nl+text
    if(named) text+=nl+'return '+convert+'('+(entry.storage??entry.name)+');'
    const wrapped=projectIIFE(text,compact,legacy)
    const prefix=named?globalPrefix(env.module,options.globalName,format,env.features,compact,options.charset):''
    return wrapped===undefined?undefined:explicit+prefix+wrapped
  }
  if(format!=='cjs') return
  const head=explicit+(strict?directive+nl:'')
  return head+(head && text?nl:'')+text+(text?nl:'')
}

// Indent generated statements only when indentation cannot change a
// template or continued literal. Otherwise retain the original bytes.
function projectIIFE(text,compact,legacy) {
  const nl=compact?'':'\n'
  if(!compact && text.includes('\n') && (text.includes('\x60') || text.includes('\\\n'))) return
  const head=legacy?(compact?'(function(){':'(function() {'):(compact?'(()=>{':'(() => {')
  if(!compact && text) text=text.split('\n').map(line=>line?'  '+line:line).join('\n')+nl
  return head+nl+text+'})();\n'
}

// Copy runs at build time but the copied module loads at run time.
// Compute the URL separately for every entry or chunk consuming it.
function projectAssetURL(env,dep,out) {
  const suffix=dep.suffix??''
  if(env.options.publicPath || !dep.assetOutput) return dep.value+suffix
  const {sys}=env
  const path=sys.relative(dep.assetOutput,out==='<stdout>'?sys.cwd:sys.dirname(out))
  return (path.startsWith('../')?path:'./'+path)+suffix
}

// The native pass only edits parser-generated request calls and unshadowed
// import reads. A rejected scope falls back to the wrapper linker.
function projectExternalEdit(env,text) {
  const input=encoder.encode(' '+text)
  input[0]=250
  return run(env.module,input)
}

function projectModuleBridge(env,name,nodeMode) {
  return projectExternalEdit(env,'bridge '+(nodeMode?'1 ':'0 ')+name)
}

function projectRequire(env,name) {
  if(env.options.platform==='node') {
    return 'import {createRequire as '+name+'Create} from "module";var '+name+'='+name+'Create(import.meta.url);\n'
  }
  return 'function '+name+'(id){return require(id)}\n'
}

// Keep flat host calls in the original evaluation order. Generate imports
// in declaration order before executing the body. Never look up a module
// through a local named require, or capture a user-visible helper name.
function projectHostCalls(env,root,spec,groups,flat,restore=false) {
  const esm=env.format==='esm',compact=env.compact,legacy=!!(env.features&134217728)
  // The pre-link CommonJS entry already has the host wrapper. Imported
  // names still use the native reference pass for late reads and calls.
  const hostEntry=env.omitRuntime && !esm && root.common && root.esm && !root.wrapperConflict &&
    groups.every(([edge])=>edge.kind==='import-statement')
  if(root.exports.size || root.topLevelAwait && !esm || root.common && root.esm && !hostEntry ||
      root.source.includes('\\u') || env.renamer?.pairs) return
  const script=!esm && root.esm && !root.scriptSafe && !hostEntry
  if(script && groups.some(([edge])=>edge.local)) return
  const used=new Set([...root.source.matchAll(/[A-Za-z_$][\w$]*/g),...flat.code.matchAll(/[A-Za-z_$][\w$]*/g)].map(m=>m[0]))
  function unique(base) {
    let n=1,name=base
    while(used.has(name) || used.has(name+'Create')) name=base+(++n)
    used.add(name)
    used.add(name+'Create')
    return name
  }
  const helper=unique('__toESM'),load=esm?unique('__require'):'require'
  const edits=[],imports=[],modules=new Map()
  const visible=items=>env.options.treeShaking===false?items:items.filter(({local})=>!root.imports.get(local)?.unread)
  if(!esm && !env.omitRuntime) for(const [{dep,local},items] of groups) if(!local) {
    if(!modules.has(dep)) modules.set(dep,[])
    const bindings=modules.get(dep)
    for(const item of visible(items)) bindings.push(item)
  }
  let bridge=false,loader=false
  for(const [edge,items] of groups) {
    const {dep,kind,local}=edge
    if(local) {
      if(kind==='dynamic-import' && !(env.frame.extra&1<<26)) {
        edits.push('call '+local+' import('+spec(dep,true)+')')
      } else if(kind==='dynamic-import') {
        if(used.has('Promise')) return
        const expr=helper+'('+load+'('+spec(dep)+'))'
        const then=legacy?'function(){return '+expr+'}':'()=>'+expr
        edits.push('call '+local+' Promise.resolve().then('+then+')')
        bridge=loader=true
      } else {
        if(esm && env.options.platform!=='node' || !['require-call','require-resolve'].includes(kind)) return
        edits.push('call '+local+' '+load+(kind==='require-resolve'?'.resolve':'')+'('+spec(dep)+')')
        loader=true
      }
      continue
    }
    if(esm) {
      imports.push(projectImportStatement(spec(dep),items))
      continue
    }
    // Runtime output caches the load and namespace for each resolved
    // module at its first evaluation point, including side effect imports.
    // The printed plan retains the separate declarations.
    const bindings=env.omitRuntime?visible(items):modules.get(dep)
    if(!bindings) continue
    modules.delete(dep)
    loader=true
    if(!bindings.length) {
      imports.push('require('+spec(dep)+');')
      continue
    }
    const base=edge.path.split('/').pop().replace(/\.[^.]*$/,'').replace(/[^A-Za-z0-9_$]+/g,'_')
    const star=bindings.length===1 && bindings[0].key===null && bindings[0].local
    // Other imported names can occur under a shadow of the namespace.
    const name=star && projectFactory(env,'local '+star) || unique('import_'+base)
    const wrap=bindings.some(b=>b.key===null || b.key==='default' || b.key==='__esModule')
    const request='require('+spec(dep)+')'
    imports.push('var '+name+'='+(wrap?helper+'('+request+')':request)+';')
    if(wrap) bridge=true
    for(const {local,key} of bindings) {
      const field=key===null?'':/^[$A-Z_a-z][$\w]*$/.test(key)?'.'+key:'['+jsQuoted(key)+']'
      edits.push('read '+local+' '+name+field)
    }
  }
  if(loader && !esm && !restore && (root.imports.has('require') || /\brequire\b/.test(flat.code) &&
      (!root.conditional || root.wrapperConflict || root.common || root.hostBindings?.has('require')))) return
  if(!edits.length) return
  const input=(script?'script\n':'')+edits.join('\n')+'\n\n'+flat.code
  if(encoder.encode(input).length>maxInput) return
  try {
    const linked=projectExternalEdit(env,input)
    if(!linked) return
    const source=imports.join('\n')+'\n'+linked.slice(1)
    const options={loader:'js',minifyWhitespace:compact,charset:env.options.charset}
    const code=transformWith(env.module,source,options,false,'Build').code
    const plan=env.omitRuntime && !groups.some(([e])=>e.kind==='dynamic-import')
    const before=plan?'':(loader && esm?projectRequire(env,load):'')+
      (bridge?projectModuleBridge(env,helper,root.nodeMode):'')
    return before+(compact || !env.bundle?'':projectComment(root))+code
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
}

function projectImportStatement(path,items) {
  const parts=[],named=[]
  for(const {local,key,indirect} of items) {
    if(key===null) parts.push('* as '+local)
    else if(key==='default' && !indirect && !parts.length) parts.push(local)
    else named.push(local===key?local:exportName(key)+' as '+local)
  }
  if(named.length) parts.push('{ '+named.join(', ')+' }')
  return 'import '+(parts.length?parts.join(', ')+' from ':'')+path+';'
}

function projectPhaseImport(phase,name,path) {
  return 'import '+phase+' '+(phase==='defer'?'* as ':'')+name+' from '+path+';'
}

function projectImportCall(dep,path) {
  return 'import'+(dep.phase?'.'+dep.phase:'')+'('+path+')'
}

// External phase imports are evaluated by the module host. A deferred
// namespace must not be read to install a binding. A source import is the
// source object itself and has no implicit .default property access.
function projectPhasedImports(env,node,spec,edges) {
  if(node.common || node.injected || node.exports.size || node.importValues ||
      node.requests.some(e=>!e.dep.external || e.star || !['import-statement','dynamic-import'].includes(e.kind)))return
  const flat={...node}
  projectRecords(env,flat,'',false)
  const groups=new Map(),head=[],calls=[],globs=[],names=new Set()
  for(const [local,{edge,key}] of node.imports) {
    if(!groups.has(edge))groups.set(edge,[])
    groups.get(edge).push({local,key})
  }
  function fresh(base){
    let name=base,i=1
    while(names.has(name)||node.source.includes(name)||flat.code.includes(name))name=base+(++i)
    names.add(name)
    return name
  }
  for(const e of node.requests){
    if(!edges.has(e) || e.glob)continue
    if(e.local){
      calls.push('call '+e.local+' '+projectImportCall(e.dep,spec(e.dep,true)))
      continue
    }
    const items=groups.get(e)??[]
    if(e.phase && !items.length)return
    const path=spec(e.dep,false,e)
    head.push(e.phase?projectPhaseImport(e.phase,items[0].local,path):
      projectImportStatement(path,items))
  }
  const helper=fresh('__glob')
  const label=env.compact?'':projectComment(node)
  const nl=env.compact?'':'\n'
  const byMatches=new Map()
  for(const {request,matches} of node.indirect??[]){
    if(!matches || request.kind!=='dynamic-import')return
    let name=byMatches.get(matches)
    if(!name){
      const parts=request.segments
      const ext=/\.([a-zA-Z0-9_$]+)$/.exec(parts.at(-1))?.[1]
      name=fresh(ext?'globImport_'+ext:'globImport')
      byMatches.set(matches,name)
      const pattern=projectGlobPattern(parts)
      const hint=env.compact?'':'// '+projectImportCall(request,jsQuoted(pattern))+' in '+label.slice(3)
      const lines=matches.map(e=>'  '+jsQuoted(e.path)+': () => '+projectImportCall(e.dep,spec(e.dep,true)))
      const body='var '+name+' = '+helper+'({\n'+lines.join(',\n')+'\n});'
      globs.push(hint+print(body))
    }
    calls.push('alias '+request.local+' '+name)
  }
  function print(text) {
    return transformWith(env.module,text,{loader:'js',minifyWhitespace:env.compact,
      charset:env.options.charset},false,'Build').code.trimEnd()
  }
  if(calls.length) {
    const edit=projectExternalEdit(env,calls.join('\n')+'\n\n'+flat.code)
    if(!edit)return
    flat.code=edit.slice(1)
  }
  const parts=[]
  if(globs.length && !env.omitRuntime)parts.push(projectExternalEdit(env,'glob '+helper))
  if(head.length && globs.length)parts.push(label+print(head.join('\n')))
  parts.push(...globs)
  parts.push(label+print((globs.length?'':head.join('\n')+'\n')+flat.code))
  return parts.join(nl+nl)+'\n'
}

// A CommonJS entry can retain native static imports outside its factory.
// Resolve host calls inside the factory so try/catch and conditional
// evaluation still surround the actual load.
function projectHostEntry(env,root,spec,entries,flat) {
  const o=env.options
  if(env.compact || env.renamer?.pairs || o.minifyIdentifiers || o.charset==='ascii' ||
      env.features&134217728 || env.frame.extra&4096 || root.topLevelAwait || root.exports.size ||
      root.wrapperConflict || root.hostRequire || root.source.includes('\\u') ||
      root.imports.has('module') || root.imports.has('exports') ||
      entries.some(([e])=>e.kind!=='import-statement' && e.kind!=='require-call' || !e.dep.external)) return
  const fresh=base=>{
    let name=base,i=1
    while(root.source.includes(name) || flat.code.includes(name))name=base+(++i)
    return name
  }
  const helper=fresh('__commonJS'),load=fresh('__require')
  const main=fresh('require_'+projectDefaultName(env,root).slice(0,-8))
  const imports=[],calls=[]
  for(const [edge,items] of entries) {
    if(edge.local) calls.push('call '+edge.local+' '+load+'('+spec(edge.dep)+')')
    else imports.push(projectImportStatement(spec(edge.dep),items))
  }
  if(calls.length && (['require','Proxy','Error','globalThis'].some(name=>root.imports.has(name)) ||
      o.platform==='node' && root.source.includes(load+'Create'))) return
  try {
    let code=flat.code
    if(calls.length) {
      const input=calls.join('\n')+'\n\n'+code
      if(encoder.encode(input).length>maxInput) return
      const linked=projectExternalEdit(env,input)
      if(!linked) return
      code=linked.slice(1)
    }
    const factory=projectFactory(env,helper+' '+main+' '+jsQuoted(displayPath(root,'code'))+'\n'+code)
    if(!factory) return
    const head=imports.length?transformWith(env.module,imports.join('\n'),{loader:'js'},false,'Build').code:''
    let runtime=''
    if(!env.omitRuntime) {
      if(calls.length) runtime=o.platform==='node'?projectRequire(env,load):projectExternalEdit(env,'host '+load)
      const init=projectFactory(env,'runtime '+helper)
      if(!init) return
      runtime+=init+'\n'
    }
    return runtime+projectComment(root)+head+factory.slice(1)+'export default '+main+'();\n'
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
}

// A script can require leaf ES modules that only forward host bindings.
// Keep the host imports static, but materialize each CommonJS view at
// the original require site. Other graphs need the full loader.
function projectHostFacades(env,root,spec,edges) {
  const o=env.options
  if(root.esm || root.common || root.indirect || root.importValues ||
      root.injected || root.hostRequire || root.topLevelAwait || root.source.includes('\\u') ||
      root.code.startsWith('#!') || root.exports.size || env.compact || env.renamer?.pairs ||
      o.minifyIdentifiers || o.charset==='ascii' || env.features&134217728 || env.frame.extra&4096 ||
      root.requests.some(e=>!edges.has(e) || !e.local)) return
  const names=new Set(root.code.match(projectIdentifierPattern))
  const fresh=projectNameAllocator(names)
  const esm=fresh('__esm'),register=fresh('__export'),convert=fresh('__toCommonJS'),forward=fresh('__reExport')
  const blocks=[],calls=[],loaders=new Map()
  let stars=false
  try {
    for(const {dep:node,local} of root.requests) {
      if(!loaders.has(node)) {
        if(node.common || node.code || node.injected || node.indirect ||
            node.importValues || node.topLevelAwait || node.data || node.css || !node.requests.length ||
            node.requests.filter(e=>e.star).length>1 || node.requests.some(e=>!edges.has(e) ||
              !e.dep.external || e.kind!=='import-statement' || e.phase || e.assert || Object.keys(e.with??{}).length)) return
        const base=projectDefaultName(env,node).slice(0,-8)
        const name=fresh(base+'_exports'),init=fresh('init_'+base)
        loaders.set(node,init)
        const getters=[],byEdge=new Map(),body=[]
        const bindings=new Set(node.exports.values())
        if([...node.imports.values()].some(b=>!bindings.has(b))) return
        for(const [key,b] of node.exports) {
          if(!b?.edge || key==='__proto__' || key==='__esModule' || !projectFactory(env,'local '+key)) return
          const alias=fresh(key)
          if(!byEdge.has(b.edge))byEdge.set(b.edge,[])
          byEdge.get(b.edge).push({local:alias,key:b.key})
          getters.push('  '+key+': () => '+alias)
        }
        let part=projectComment(node)+'var '+name+' = {};\n'
        if(getters.length) part+=register+'('+name+', {\n'+getters.sort().join(',\n')+'\n});\n'
        for(const e of node.requests) {
          const items=byEdge.get(e)??[]
          if(e.star) {
            stars=true
            const alias=fresh(projectDefaultName(env,e.dep).slice(0,-8)+'_star')
            items.push({local:alias,key:null})
            body.push('    '+forward+'('+name+', '+alias+');\n')
          }
          // A single import clause cannot combine a namespace and a
          // named list. Keep the isolated linker for mixed re-exports.
          if(items.length>1 && items.some(b=>b.key===null)) return
          part+=transformWith(env.module,projectImportStatement(spec(e.dep),items),{loader:'js'},false,'Build').code
        }
        part+='var '+init+' = '+esm+'({\n  '+jsQuoted(displayPath(node,'code'))+'() {\n'+
          body.join('')+'  }\n}'+(env.omitRuntime?'':', '+name)+');\n'
        blocks.push(part)
      }
      calls.push('call '+local+' '+loaders.get(node)+'()')
    }
    const input='script\n'+calls.join('\n')+'\n\n'+root.code
    if(encoder.encode(input).length>maxInput) return
    const linked=projectExternalEdit(env,input)
    if(!linked) return
    if(!env.omitRuntime) {
      const runtime=projectFactory(env,'isolated '+convert+' '+(stars?forward:''))
      if(!runtime) return
      blocks.unshift(projectExternalEdit(env,'esm '+esm+' '+convert)+runtime+projectNamespaceRuntime(env,'',register)+'\n')
    }
    blocks.push(projectComment(root)+linked.slice(1))
    return blocks.join('\n')
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
}

function projectNativeImports(env,root,spec,edges) {
  if(root.requests.some(e=>e.phase))return projectPhasedImports(env,root,spec,edges)
  if(env.format==='esm' && root.requests.length && root.requests.every(e=>
      !e.glob && e.kind==='require-call' && !e.dep.external && e.dep.esm))
    return projectHostFacades(env,root,spec,edges)
  if(!root.requests.length || root.indirect || root.injected || root.importValues ||
      root.requests.some(e=>!e.dep.external && e.dep.loader!=='copy' || e.kind!=='import-statement' && !e.local || e.star ||
        e.dep.external && (e.assert || Object.keys(e.with??{}).length)) ||
      [...root.imports.values()].some(b=>b.injected) || root.code.startsWith('#!')) return
  const groups=new Map(root.requests.map(edge=>[edge,[]]))
  for(const [local,{edge,key}] of root.imports) groups.get(edge).push({local,key})
  const exposed=[]
  if(root.exports.size) {
    // A pure re-export has no local names to capture. Retain a native
    // import binding so updates in the external module remain visible.
    if(root.imports.size || root.code.trim()) return
    for(const [local,binding] of root.exports) {
      if(!binding?.edge || !/^[$A-Z_a-z][$\w]*$/.test(local)) return
      exposed.push(local)
      groups.get(binding.edge).push({local,key:binding.key})
    }
  }
  const flat={...root}
  projectRecords(env,flat,'',false)
  const statements=[]
  // Discovery includes requests pruned after resolving plugin metadata.
  // Only emit imports retained by this entry's reachability pass.
  const entries=[...groups].filter(([edge])=>edges.has(edge))
  if(root.common && env.format==='esm') return projectHostEntry(env,root,spec,entries,flat)
  if(!entries.length && !flat.code && !root.exports.size) return ''
  if(env.format==='cjs' || entries.some(([edge])=>edge.local)) return projectHostCalls(env,root,spec,entries,flat)
  for(let i=0;i<entries.length;i++) {
    const [edge,items]=entries[i]
    if(!items.length && entries[i+1]?.[0].dep===edge.dep) continue
    statements.push(projectImportStatement(spec(edge.dep),items))
  }
  let head
  try {
    head=transformWith(env.module,statements.join('\n'),{loader:'js',minifyWhitespace:env.compact,
      charset:env.options.charset},false,'Build').code
  } catch(error) {
    if(error instanceof SyntaxError && exposed.length) return
    throw error
  }
  const tail=!exposed.length?'':env.compact?'export{'+exposed.sort().join(',')+'};':
    'export {\n  '+exposed.sort().join(',\n  ')+'\n};\n'
  return (env.compact?'':projectComment(root))+head+flat.code+tail
}

function projectNodeAnnotation(env,root,out,graph) {
  // Append after identifier minification so the keys describe the public
  // API. This also covers isolated modules and outputs with source maps.
  // Without bundling, all names and star imports remain public and no
  // dependencies have been resolved. Keep the original module specifier.
  const names=graph?graph.needed.get(root):root.exports.keys()
  const keys=[...names].sort().map(key=>'n '+exportName(key))
  if(!(env.features&512)) for(const edge of root.requests) {
    if(edge.star && (!graph || edge.dep.external && graph.edges.has(edge)))
      keys.push('s '+jsQuoted(graph?projectExternalPath(env,edge.dep,out):edge.path))
  }
  if(!keys.length) return ''
  const flags=(env.compact?'c':'')+(env.frame.extra&4096?'l':'')
  return projectFactory(env,'annotate '+flags+'\n'+keys.join('\n'))
}

function projectFactory(env,text) {
  const bytes=encoder.encode(' '+text)
  if(bytes.length>maxInput) return ''
  bytes[0]=252
  return run(env.module,bytes)
}

// Save the host before entering any nested eval scopes. A plain object
// without exports can still receive a synthetic module's final result.
const nodeEntryModule='typeof module==="object"&&module&&"exports" in module&&module'

// Ask the lexical scope pass which reads can be replaced independently.
// Unprojected uses still need the original namespace and its receiver.
function projectStaticProperties(env,node,code,projections,edits) {
  if(code.includes('__rb_ns_') || code.includes('\\u')) return
  const request=encoder.encode('w@'+[...projections.keys()].map(key=>key+'=*').join(' ')+'\n'+code)
  if(request.length>maxInput) return
  const plan=run(env.module,request),split=plan.indexOf('\n')
  if(!plan.startsWith('Q') || split<0) return
  const captured=new Set()
  for(const item of plan.slice(0,split).split(' ').slice(1)) {
    const [path,index]=item.split('='),[local,key]=path.split('.')
    const view=projections.get(local)
    if(key==='*') {
      if(view===null) return
      captured.add(local)
      continue
    }
    const temp='__rb_ns_'+index
    if(node.imports.has(temp)) return
    // A CommonJS view keeps the default and inherited properties.
    // A closed ES namespace has no prototype.
    if(view && (key==='default' || Object.hasOwn(Object.prototype,key)))
      edits.push('read '+temp+' '+view+'.'+key)
    else if(node.imports.get(local).edge.dep.exports.has(key)) return
    else edits.push('read '+temp+' (void 0)')
  }
  return {code:plan.slice(split+1),captured}
}

// Re-parse a linked body without the getter indirection of the isolated
// loader. Keep the original graph intact if the scope pass rejects a move.
function projectDirectBody(env,node,graph,chunk='') {
  const keep=[]
  for(const key of graph.needed.get(node)??[]) {
    const local=node.exports.get(key)?.local
    if(local) keep.push(local)
  }
  const copy={...node}
  const roots=chunk+keep.join(' ')+'\n'+[...node.imports.keys()].join(' ')+'\n'
  const records=projectRecords(node.injected?{...env,definitions:env.injected.direct}:env,copy,roots,false)
  const ranges=records.find(line=>line.startsWith('K '))?.split(' ').slice(1).map(Number)
  return {node,code:copy.code,ranges,edges:node.requests.filter(e=>graph.edges.has(e)),aliases:new Map()}
}

function projectScopeEdit(env,header,body) {
  const input=encoder.encode('w'+header+'\n'+body)
  return input.length<=maxInput?run(env.module,input):''
}

function projectDirectEdit(env,body,edits) {
  if(!edits.length || !body) return body
  const result=projectExternalEdit(env,edits.join('\n')+'\n\n'+body)
  if(result) return result.slice(1)
}

// A static consumer can coexist with lazy CommonJS and ESM leaves.
// First allocate all shared names, then print the factories ahead of
// executable statements. A static import starts evaluation at its edge,
// whereas a require call or dynamic import stays inside its expression.
function projectMixedModules(env,root,modules,graph,spec) {
  try {
    return projectLinkMixed(env,root,modules,graph,spec)
  } catch(error) {
    if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
  }
}

function projectLinkMixed(env,root,modules,graph,spec) {
  const {options:o,format}=env
  if(!env.bundle || !root || o.metafile || o.treeShaking===false || o.keepNames || env.compact ||
      env.renamer.identifiers || env.syntax || o.globalName || o.charset==='ascii' || env.features ||
      env.frame.extra || modules.some(n=>n.data || n.css || n.indirect || n.wrapperConflict || n.dynamicStar ||
        n.topLevelAwait || n.hashbang || n.importValues || n.hostRequire || n.source.includes('\\u'))) return
  const inject=format==='cjs' && root.injected && env.injected?.direct && !root.common && !root.exports.size
  if(inject) {
    // Executable providers with arbitrary external names must retain
    // the bracket access on their original namespace.
    if(!env.omitRuntime || !modules.some(n=>n.requests.some(e=>e.dep.external))) return
  } else if(format!=='esm' || !modules.some(n=>n.common) || !modules.some(n=>n.esm) ||
      !env.omitRuntime && !env.renamer.filter) return
  // Keep the isolated loader for cycles, repeated lazy namespaces, and
  // Node interop. It caches the view shared by all of those consumers.
  if(!env.omitRuntime && modules.some(n=>n!==root && n.requests.length ||
      n.common && (n.nodeMode || n.esm))) return
  const parts=new Map(),lazy=new Set(),names=new Set(),owned=new Set(),free=new Set()
  const fresh=projectNameAllocator(names)
  for(const node of modules) {
    const part=projectDirectBody(env,node,graph)
    parts.set(node,part)
    if(node!==root && node.imports.size) return
    for(const edge of part.edges) {
      if(edge.phase || edge.glob || edge.assert || Object.keys(edge.with??{}).length ||
          edge.dep===root || edge.dep.external && (!inject || node===root || edge.kind!=='import-statement') ||
          !edge.dep.external && !parts.has(edge.dep) || edge.dep===node) return
      if(edge.local) {
        if(!['require-call','dynamic-import'].includes(edge.kind) || edge.dep.external) return
        if(!edge.dep.common) {
          if(!env.omitRuntime && lazy.has(edge.dep)) return
          lazy.add(edge.dep)
        }
      } else if(edge.kind!=='import-statement') return
      // A side-effect import inside a factory must run when the factory
      // runs, even if it is the only reference to this ESM dependency.
      else if(node.common && !edge.dep.common) lazy.add(edge.dep)
    }
    const info=projectScopeEdit(env,'?+',part.code)
    if(!info.startsWith('D')) return
    part.locals=[]
    for(const token of info.split(' ').slice(1)) {
      if(token.startsWith('+')) continue
      if(!token.startsWith('?')) part.locals.push(token)
      else if(!node.imports.has(token.slice(1))) free.add(token.slice(1))
    }
    projectReserveNames(names,part.code)
  }
  if([...lazy].some(node=>!node.esm || parts.get(node).edges.length)) return
  // Top-level declarations take precedence over names inside factories.
  for(const [node,part] of parts) if(!node.common) {
    for(const name of part.locals) {
      if(free.has(name)) return
      if(owned.has(name)) part.aliases.set(name,fresh(name))
      owned.add(name)
    }
  }
  const common=fresh('__commonJS'),init=fresh('__esm'),register=fresh('__export')
  const toESM=fresh('__toESM'),convert=fresh('__toCommonJS'),namespace=fresh('__namespace')
  let seal=false
  const blocks=[]
  let last
  function append(node,text) {
    if(!text) return
    if(node!==last) blocks.push(projectComment(node))
    blocks[blocks.length-1]+=text.trimEnd()+'\n'
    last=node
  }
  for(const [node,part] of parts) {
    part.stem=projectDefaultName(env,node).slice(0,-8)
    if(node.common) {
      part.loader=fresh('require_'+part.stem)
      for(const name of part.locals) if(owned.has(name)) part.aliases.set(name,fresh(name))
    } else {
      if(lazy.has(node)) part.init=fresh('init_'+part.stem)
      if(part.init || graph.views.has(node)) part.table=fresh(part.stem+'_exports')
    }
    if(part.aliases.size) {
      const aliases=[...part.aliases].map(([a,b])=>a+'='+b).join(' ')
      const edit=projectScopeEdit(env,'@:inject '+aliases,part.code)
      if(!edit.startsWith('Q\n')) return
      part.code=edit.slice(2)
    }
    if(part.table) {
      const getters=[]
      for(const [key,binding] of node.exports) {
        if(!graph.needed.get(node).has(key)) continue
        if(!binding?.local || key==='__esModule') return
        getters.push('  '+(key==='__proto__'?'["__proto__"]':exportName(key))+': () => '+
          (part.aliases.get(binding.local)??binding.local))
      }
      part.prefix='var '+part.table+' = {};\n'+(getters.length?
        register+'('+part.table+', {\n'+getters.sort().join(',\n')+'\n});\n':'')
      if(!env.omitRuntime && graph.views.has(node)) {
        part.prefix+=part.table+' = '+namespace+'('+part.table+');\n'
        seal=true
      }
    }
  }
  // TypeScript's namespace keys and a string export alias share the
  // original declaration. External re-exports instead get import symbols.
  const forwarded=new Map(),symbols=new Set()
  function imported(key) {
    const base=key.replace(/[^A-Za-z0-9_$]+/g,'_')
    let symbol=base,i=1
    while(symbols.has(symbol)) symbol=base+(++i)
    symbols.add(symbol)
    return symbol
  }
  for(const [node,part] of parts) {
    if(part.init) {
      const entry=projectFactory(env,'entry\n'+part.code)
      if(!entry) return
      const plan=projectSplitInitializer(env,{code:entry.slice(entry.indexOf('\n')+1)})
      if(!plan) return
      let code=part.prefix+plan.hoisted
      if(plan.slots.length) code+='var '+plan.slots.join(', ')+';\n'
      code+='var '+part.init+' = '+init+'({\n  '+jsQuoted(displayPath(node,'code'))+'() {\n'
      if(plan.body) code+=plan.body.trimEnd().split('\n').map(l=>'    '+l+'\n').join('')
      part.factory=code+'  }\n});'
    }
    if(inject && node!==root) for(const edge of part.edges) {
      if(!edge.dep.external || part.code || edge.star) return
      const local=fresh('import_'+projectDefaultName(env,edge.dep).slice(0,-8))
      const path=spec(edge.dep)
      part.prefix=(part.prefix??'')+'var '+local+' = require('+path+');\n'
      for(const binding of node.exports.values()) if(binding?.edge===edge) {
        const key=binding.key
        if(!key || key==='default') return
        const symbol=imported(key)
        // In the unlinked representation an arbitrary string export
        // has an allocated symbol, not a dotted property reference.
        forwarded.set(binding,/^[$_a-zA-Z][$\w]*$/.test(key)?local+'.'+key:symbol)
      }
    }
  }
  const views=new Map()
  function link(part) {
    const {node}=part,edits=[],before=[]
    for(const edge of part.edges) {
      const dep=parts.get(edge.dep)
      if(!dep) {
        if(inject && forwarded.size) continue
        return
      }
      if(edge.local) {
        let call
        if(edge.kind==='dynamic-import') {
          if(!dep.init || !env.omitRuntime || owned.has('Promise')) return
          const unused=part.code.split('\n').some(line=>line===edge.local+'();' || line==='('+edge.local+'());')
          call='Promise.resolve().then(() => '+(unused?dep.init+'()':'('+dep.init+'(), '+dep.table+')')+')'
        } else call=dep.loader?dep.loader+'()':'('+dep.init+'(), '+convert+'('+dep.table+'))'
        edits.push('call '+edge.local+' '+call)
        continue
      }
      if(dep.init && part.loader) before.push(dep.init+'();')
      const items=[...node.imports].filter(([,binding])=>binding.edge===edge)
      const view=views.get(edge)
      if(dep.loader && !view) return
      for(const [local,{key}] of items) {
        const binding=edge.dep.exports.get(key)
        const name=binding?.local
        const value=view?key===null?view:view+(/^[$_a-zA-Z][$\w]*$/.test(key)?'.'+key:'['+jsQuoted(key)+']'):key===null?dep.table:
          name?dep.aliases.get(name)??name:forwarded.get(binding)
        if(!value) return
        if(value!==local) edits.push((view || forwarded.has(binding)?'read ':'alias ')+local+' '+value)
      }
    }
    let code=projectDirectEdit(env,part.code,edits)
    if(code===undefined) return
    if(edits.length) code=transformWith(env.module,code,{loader:'js'},false,'Build').code
    if(part.loader) {
      const body=before.length?before.join('\n')+'\n'+code:code
      const factory=projectFactory(env,common+' '+part.loader+' '+jsQuoted(displayPath(node,'code'))+'\n'+body)
      if(!factory) return
      append(node,factory.slice(1))
    } else {
      const entry=projectFactory(env,'entry\n'+code)
      if(!entry) return
      for(const line of before) append(node,line)
      append(node,part.prefix)
      append(node,entry.slice(entry.indexOf('\n')+1))
    }
    return true
  }
  for(const part of parts.values()) {
    if(part.factory) append(part.node,part.factory)
    else if(part.loader && !link(part)) return
  }
  const seen=new Set()
  function visit(part) {
    if(seen.has(part) || part.init || part.loader) return true
    seen.add(part)
    for(const edge of part.edges) if(!edge.local && !edge.dep.external) {
      const dep=parts.get(edge.dep)
      if(dep.loader) {
        if(part.node!==root) return false
        // Evaluate at this edge, including when a later import needs
        // a different set of bindings from the same cached module.
        const star=[...root.imports].find(([,b])=>b.edge===edge && b.key===null)
        const view=star?.[0]??fresh('import_'+dep.stem)
        if(owned.has(view) || free.has(view)) return false
        views.set(edge,view)
        append(part.node,'var '+view+' = '+toESM+'('+dep.loader+'());')
      } else if(dep.init) append(part.node,dep.init+'();')
      else if(!visit(dep)) return false
    }
    return link(part)
  }
  if(!visit(parts.get(root))) return
  if(root.common) append(root,'export default '+parts.get(root).loader+'();')
  else if(root.exports.size) {
    const items=[]
    for(const [key,binding] of root.exports) {
      if(!binding?.local) return
      items.push('  '+projectAlias(parts.get(root).aliases.get(binding.local)??binding.local,exportName(key)))
    }
    append(root,'export {\n'+items.sort().join(',\n')+'\n};')
  }
  if(!env.omitRuntime) {
    let helpers=projectFactory(env,'runtime '+common)+projectModuleBridge(env,toESM,false)+projectNamespaceRuntime(env,seal?namespace:'',register)
    if(lazy.size) helpers+=projectExternalEdit(env,'esm '+init+' ')+projectFactory(env,'isolated '+convert+' ')
    blocks.unshift(helpers+'\n')
  }
  return blocks.join('\n')
}

// A closed CommonJS subgraph can use one lazy factory per module. Keep
// generated calls in the caller's scope. Static imports still initialize
// before the entry body, including an unused import retained for effects.
function projectCommonJS(env,root,modules,graph,out,spec,mapped=false) {
  const {format,options:o}=env
  const shrink=env.renamer?.identifiers
  const lazy=root?.indirect || root?.requests.some(edge=>edge.kind==='dynamic-import')
  const nodeHost=format==='cjs' && o.platform==='node'
  // A script imported for a binding has an implicit CommonJS default,
  // even when its source never mentions the CommonJS wrapper.
  const scripts=new Set()
  for(const node of modules) for(const {edge,injected} of node.imports.values()) {
    const dep=edge.dep
    if(!injected && edge.bound && graph.edges.has(edge) && dep!==root && !dep.esm && !dep.common &&
        !dep.disabled && !dep.external && !dep.data && !dep.css && !dep.exports.size &&
        !dep.requests.length && !dep.indirect && !dep.importValues) scripts.add(dep)
  }
  const selfImport=root?.common && root.esm && format==='cjs' && root.imports.size &&
    root.requests.every(edge=>edge.kind==='import-statement' && edge.dep===root)
  if(!root || root.exports.size || root.data || root.css || root.common && root.esm && !selfImport ||
      !shrink && (env.compact || o.minifyIdentifiers) || env.renamer?.pairs || o.globalName || o.keepNames ||
      env.features&134217728 || env.frame.extra&4096 || o.charset==='ascii' ||
      !mapped && !lazy && !scripts.size && !modules.some(n=>n.common || n.requests.some(e=>e.kind==='require-call'))) return
  const hostImports=format==='esm' && o.platform!=='node' && env.hostRequire && root.hostRequire &&
    !root.wrapperConflict && !!(env.frame.extra&1<<26)
  if(root.indirect?.some(({request,matches})=>matches
    ?request.phase || !['require-call','dynamic-import'].includes(request.kind)
    :!hostImports || request.kind)) return
  // Only static local require edges can share the small factory
  // template. Node-hosted entries retain the actual host module.
  if(shrink && (lazy || nodeHost && root.common || env.injected?.direct ||
      modules.some(node=>node.indirect || node.esm && !node.data || node.data && node.loader!=='json' ||
        node.requests.some(edge=>edge.kind!=='require-call' || edge.dep.external)))) return
  // A standalone CommonJS file already has a host wrapper. Keep its
  // module object, direct return value and directive prologue intact.
  if(format==='cjs' && modules.length===1 && !root.requests.length) return
  const required=new Set(),names=new Set(),loaders=new Map(),values=new Map(),starOnly=new Map(),dependencyNames=new Set()
  const occurrences=new Map()
  const nativeImports=new Set()
  const closed=new Set()
  const units=[]
  let mapPrefix=''
  if(mapped) {
    // Empty-loader modules have no side effects. Only a default or
    // namespace read can observe their CommonJS object identity.
    for(const dep of modules) if(dep.empty) closed.add(dep)
    for(const {edge,key} of root.imports.values()) {
      if(key===null || key==='default' || Object.hasOwn(Object.prototype,key)) closed.delete(edge.dep)
    }
  }
  // An unobserved namespace can disappear only after the native scope
  // pass has shown that every use is a statically absent property. Keep
  // any eager effects unless the package explicitly allows dropping them.
  if(scripts.size && env.bundle && !shrink && format==='esm') for(const dep of modules) {
    if(dep===root || dep.requests.length || dep.common || dep.dynamicStar || dep.indirect || dep.injected ||
        dep.importValues || dep.topLevelAwait || dep.external || dep.disabled) continue
    if(dep.esm && !dep.exports.size && (!dep.code.trim() ||
        dep.sideEffects===false && !o.ignoreAnnotations && o.treeShaking!==false)) closed.add(dep)
    if((dep.loader==='json' || dep.css) && dep.exports.size===1 && dep.exports.has('default')) closed.add(dep)
  }
  const wrapped=new Set(),generated=new Set(),dynamic=new Set(),json=new Map()
  // A forwarding provider has no body of its own. Evaluate its static
  // imports once, before each consumer's first statement, and read the
  // imported properties at their original use sites.
  const forwards=new Map()
  if(format==='iife' && env.injected?.direct && !env.hostRequire) {
    const externalOwners=new Map()
    for(const dep of env.injected.edges.keys()) {
      if(!dep.esm || dep.common || dep.data || dep.topLevelAwait || dep.code.trim() ||
          dep.indirect || dep.importValues || !dep.requests.length || !!dep.nodeMode!==!!root.nodeMode ||
          dep.requests.some(e=>!e.dep.external || e.kind!=='import-statement' || e.star || e.phase ||
            e.assert || Object.keys(e.with??{}).length) ||
          [...dep.exports.values()].some(b=>!b?.edge || b.key===null)) return
      for(const edge of dep.requests) {
        // Sharing one external between multiple providers requires a
        // graph-wide namespace cache, available in the isolated loader.
        if(externalOwners.has(edge.dep) && externalOwners.get(edge.dep)!==dep) return
        externalOwners.set(edge.dep,dep)
      }
      forwards.set(dep,{})
    }
  }
  for(const node of modules) {
    if(forwards.has(node) || closed.has(node)) continue
    if(node.indirect && node!==root || node.importValues || node.injected && !forwards.size || node.css || node.topLevelAwait ||
        node!==root && !node.data && node.exports.size ||
        node.source?.startsWith('#!') || !node.data && node.code.includes('\\u')) return
    for(const edge of node.requests) {
      if(!graph.edges.has(edge)) continue
      if(forwards.has(edge.dep)) {
        if(edge!==env.injected.edges.get(edge.dep)) return
        continue
      }
      // A static external import of the ES entry can remain native.
      // Keeping the declaration also preserves live reads and call receivers.
      if(edge.dep.external && node===root && root.esm && !root.common && format==='esm' &&
          !mapped && !shrink && !lazy && !hostImports && edge.kind==='import-statement' &&
          !edge.local && !edge.glob && !edge.star && !edge.phase && !edge.assert && !Object.keys(edge.with??{}).length) {
        nativeImports.add(edge)
        continue
      }
      if(edge.dep.external && nodeHost && edge.local && !edge.glob && edge.kind==='require-call' &&
          !edge.phase && !edge.assert && !Object.keys(edge.with??{}).length) continue
      if(edge.dep.external && node===root && (root.conditional || hostImports) && edge.local && !edge.glob &&
          !edge.phase && !edge.assert && !Object.keys(edge.with??{}).length &&
          (edge.kind==='dynamic-import' && (hostImports || !(env.frame.extra&1<<26)) ||
          (edge.kind==='require-call' || edge.kind==='require-resolve') && env.hostRequire)) continue
      if(closed.has(edge.dep)) {
        if(edge.kind!=='import-statement' || edge.star || edge.assert || edge.phase || !edge.bound && !edge.dep.empty) return
        continue
      }
      if(edge.dep.external || edge.dep.css || edge.dep.loader==='copy' || edge.star ||
          !['require-call','import-statement','dynamic-import'].includes(edge.kind)) return
      if(edge.kind==='dynamic-import') {
        if(node!==root || !edge.local || edge.phase || edge.dep===root && !(edge.glob && !root.esm && format==='esm') ||
            edge.dep.loader==='json' && !edge.dep.standardJSON) return
        dynamic.add(edge.dep)
      }
      if(edge.local) required.add(edge.dep)
      if(edge.local || edge.bound || edge.dep.common || edge.dep.data) wrapped.add(edge.dep)
    }
    for(const [local,{key,edge}] of node.imports) {
      if(!graph.edges.has(edge)) continue
      // A single namespace import can use its authored binding directly.
      // An alias shared by multiple imports needs a fresh, uncaptured name.
      starOnly.set(edge.dep,key===null && !starOnly.has(edge.dep)?local:null)
    }
    if(!node.data) for(const m of (node.source+'\n'+node.code).matchAll(projectIdentifierPattern)) {
      const name=m[0]
      names.add(name)
      if(!occurrences.has(name)) occurrences.set(name,node)
      else if(occurrences.get(name)!==node) occurrences.set(name,null)
    }
  }
  if(required.has(root) && root.esm && !selfImport) return
  if(nativeImports.size) {
    // Moving the local factories into the entry scope must not shadow
    // their free identifiers, including those read by a direct eval.
    if(names.has('eval') || names.has('with') || root.requests.some(e=>e.kind!=='import-statement')) return
    for(const [local,{edge,key}] of root.imports) if(nativeImports.has(edge) || key===null) {
      if(occurrences.has(local) && occurrences.get(local)!==root) return
      names.add(local)
    }
  }
  // A Node entry already has an enclosing CommonJS function. Its
  // module must be the same object as require.cache[__filename].
  const direct=nodeHost && root.common && !root.esm && !wrapped.has(root) && !root.wrapperConflict
  // Keep generated intrinsic reads outside scopes which can shadow them.
  if(lazy && (names.has('Promise') || names.has('Error')) ||
      names.has('Uint8Array') && modules.some(node=>node.loader==='binary')) return
  const dataView=[...dynamic].some(node=>node.data)
  if(dataView && ['Object','Reflect','Proxy','Symbol'].some(key=>names.has(key))) return
  if(dynamic.size && modules.some(node=>node.nodeMode!==root.nodeMode &&
      node.requests.some(edge=>dynamic.has(edge.dep) && edge.kind==='import-statement'))) return
  for(const node of dynamic) if(node.standardJSON) {
    if(modules.some(m=>m.requests.some(e=>e.dep===node && e.kind!=='dynamic-import'))) return
    json.set(node,null)
  }
  // A module reached only by static side-effect imports can be evaluated
  // in dependency order. Keep the entire subtree of a lazy module lazy.
  if(root.common || format!=='esm') wrapped.add(root)
  for(const node of wrapped) for(const edge of node.requests)
    if(graph.edges.has(edge) && !edge.dep.external && !forwards.has(edge.dep)) wrapped.add(edge.dep)
  for(const node of modules) if(node!==root && node.esm && wrapped.has(node)) return
  const fresh=projectNameAllocator(names)
  const native=text=>projectFactory(env,text)
  const helper=fresh('__commonJS'),bridge=fresh('__toESM')
  const dispatch=fresh('__glob'),initialize=fresh('__esm'),register=fresh('__export'),view=fresh('__namespace')
  const blocks=[],order=[],visited=new Set()
  const injectedLoad=forwards.size?fresh('__require'):''
  if(forwards.size && ['require','Proxy','Error'].some(name=>root.hostBindings?.has(name) || root.imports.has(name))) return
  // Definition order follows the original source. The entry prelude below
  // still runs every static import before evaluating any require call.
  function visit(node) {
    if(visited.has(node) || closed.has(node)) return
    visited.add(node)
    for(const edge of node.requests.filter(e=>graph.edges.has(e) && !e.dep.external).sort((a,b)=>a.position-b.position)) visit(edge.dep)
    order.push(node)
  }
  visit(root)
  for(const node of order) {
    const forward=forwards.get(node)
    if(forward) {
      forward.init=fresh('init_'+projectDefaultName(env,node).slice(0,-8))
      forward.views=new Map()
      for(const edge of node.requests) if(graph.edges.has(edge) && !forward.views.has(edge.dep)) {
        const base=projectDefaultName(env,edge.dep).slice(0,-8)
        forward.views.set(edge.dep,fresh('import_'+base))
      }
      if(!forward.views.size) return
      continue
    }
    if(node.data) {
      const keys=required.has(node)?new Set(['default']):graph.needed.get(node)
      const value=projectStaticValue(env,node,out,keys)
      if(value===undefined) return
      if(!required.has(node)) {
        values.set(node,{name:fresh(projectDefaultName(env,node)),value})
        continue
      }
      values.set(node,{value})
      if(json.has(node)) {
        const stem=projectDefaultName(env,node).slice(0,-8)
        json.set(node,{init:fresh('init_'+stem),name:fresh(stem+'_default'),ns:fresh(stem+'_exports')})
        continue
      }
    }
    if(node!==root && wrapped.has(node) || node===root && !direct && (node.common || required.has(node))) {
      const stem=projectDefaultName(env,node).slice(0,-8)
      loaders.set(node,fresh('require_'+stem))
    }
  }
  if(!mapped && !loaders.size && !json.size && !root.indirect) return
  // A bare ES dependency can itself consume a script. Hoisting all
  // of the importer's factory calls above or below that dependency changes
  // the order of effects. Record each call at its original edge instead.
  const interleaved=order.some(node=>node!==root && !loaders.has(node) && (scripts.size || !node.data))
  const mixed=interleaved && !scripts.size && order.some(node=>!loaders.has(node) &&
    node.requests.some(e=>graph.edges.has(e) && e.kind==='import-statement' && loaders.has(e.dep)))
  const ordered=interleaved && (scripts.size || mixed)?new Map():null
  if(ordered && (nativeImports.size || format!=='esm' || forwards.size)) return
  if(mixed) {
    // Bare scripts execute at the first visit. A require call stays in
    // the body and can only refer to a separately declared factory.
    if(mapped || lazy || values.size) return
    for(const node of order) if(!loaders.has(node)) for(const edge of node.requests) {
      if(!graph.edges.has(edge)) continue
      if(edge.dep.external) return
      if(edge.kind==='import-statement' && !edge.local) continue
      if(edge.kind==='require-call' && edge.local && loaders.has(edge.dep)) continue
      return
    }
  } else if(ordered && order.some(node=>
      !scripts.has(node) && (!node.esm || !node.scriptSafe || node.exports.size ||
        node.requests.some(e=>graph.edges.has(e) && (e.kind!=='import-statement' ||
          !closed.has(e.dep) && !!e.bound!==scripts.has(e.dep)))))) return
  const assigned=new Set()
  function viewName(node,dep,items,base) {
    if(!ordered || items.length!==1 || items[0].key!==null)
      return starOnly.get(dep)??fresh('import_'+base)
    const local=items[0].local
    // Reuse lexical names only if every other visible occurrence is an
    // import of its own. Otherwise reserve a fresh name for this view.
    if(assigned.has(local) || order.some(other=>other!==node && !other.imports.has(local) &&
        (other.source.includes(local) || other.code.includes(local)))) return fresh(local)
    assigned.add(local)
    return local
  }
  const layout=['h:'+helper]
  const params=direct?'scoped '+fresh('exports')+' '+fresh('module')+' ':''
  const hostModule=nodeHost && root.common && !direct && !env.omitRuntime?fresh('__hostModule'):''
  const classes=new Set()
  let usesBridge=false,lazyTables=false,loadImport=false
  if(hostImports && names.has(bridge+'Load')) return
  function namespace(node,load) {
    usesBridge=true
    // Executable bundles pass the factory as the runtime's cache key.
    const key=dynamic.has(node) && !env.omitRuntime?', '+load+(node.data?', '+view:''):''
    return bridge+'('+load+'()'+key+')'
  }
  function deferred(dep) {
    const data=json.get(dep)
    const value=data?'('+data.init+'(), '+data.ns+')':namespace(dep,loaders.get(dep))
    return 'Promise.resolve().then(() => '+value+')'
  }
  const print=source=>transformWith(env.module,source,{loader:'js',charset:o.charset,minifySyntax:shrink && env.syntax},false,'Build').code
  try {
    for(const node of order) {
      const symbol=loaders.get(node),data=values.get(node)
      const forward=forwards.get(node)
      if(forward) {
        usesBridge=true
        const lines=[]
        for(const [dep,local] of forward.views)
          lines.push('    '+local+' = '+bridge+'('+injectedLoad+'('+spec(dep)+'));')
        const tag=jsQuoted(displayPath(node,'code'))
        blocks.push(projectComment(node)+'var '+[...forward.views.values()].join(', ')+';\nvar '+forward.init+
          ' = '+initialize+'({\n  '+tag+'() {\n'+lines.join('\n')+'\n  }\n});\n')
        continue
      }
      const sequence=ordered && !symbol?{calls:new Map()}:undefined
      if(sequence) ordered.set(node,sequence)
      const unit=mapped?{node,aliases:new Map(),calls:[]}:undefined
      let prelude=''
      let code,standaloneClass
      if(data) {
        if(json.has(node)) {
          const {init,name,ns}=json.get(node)
          const tag=jsQuoted(displayPath(node,'code'))
          const binding='var '+ns+' = {};\n'+register+'('+ns+', {\n  default: () => '+name+'\n});\n'
          const runtime=env.omitRuntime?'':ns+' = '+view+'('+ns+');\n'
          const body=print(name+'='+data.value+';').trimEnd().split('\n').map(line=>'    '+line).join('\n')
          blocks.push(projectComment(node)+binding+runtime+'var '+name+';\nvar '+init+' = '+initialize+
            '({\n  '+tag+'() {\n'+body+'\n  }\n});\n')
          continue
        }
        if(!symbol) {
          blocks.push(projectComment(node)+print('var '+data.name+'='+data.value+';'))
          continue
        }
        let value=data.value
        if(node.loader==='json' && value.startsWith('{') && /^\s*\{[ \t]*[\r\n]/.test(node.source))
          value='{\n'+value.slice(1)
        code=print('module.exports='+value+';')
      } else {
        const flat={...node}
        // A bare script leaf in the eager schedule has no reachable
        // exports. Let the native liveness pass retain its side effects.
        const bare=mixed && !symbol && node!==root && !node.esm && !node.requests.length
        // Also prune unused aliases in ESM consumers of CommonJS.
        // Keep the require call so module initialization still runs.
        const consumer=!symbol && node.esm && !node.exports.size && node.imports.size
        const leaf=symbol && node.common && !node.esm && !node.requests.length && !node.indirect
        const roots=(bare || leaf || consumer) && o.treeShaking!==false?'\n'+[...node.imports.keys()].join(' ')+'\n':''
        projectRecords(forwards.size?{...env,definitions:env.injected.direct}:env,flat,roots,false)
        if(unit) unit.record=flat
        const edits=[],before=[],bindings=new Map(),views=new Map(),projections=new Map()
        for(const [local,b] of node.imports) {
          const list=bindings.get(b.edge)??[]
          list.push({local,key:b.key})
          bindings.set(b.edge,list)
        }
        // Resolution interns equivalent patterns. Reuse their table,
        // keeping each path expression at its original evaluation site.
        const tables=new Map()
        for(const {request,matches} of node.indirect??[]) {
          if(!matches) {
            usesBridge=loadImport=true
            edits.push(env.omitRuntime?'defer '+request.local+' '+bridge+' '+env.hostRequire:
              'alias '+request.local+' '+bridge+'Load')
            continue
          }
          let name=tables.get(matches)
          if(!name) {
            if(matches.some(e=>!graph.edges.has(e) || !loaders.has(e.dep) && !json.has(e.dep))) return
            const later=request.kind==='dynamic-import'
            const pattern=projectGlobPattern(request.segments)
            const words=pattern.match(/[a-zA-Z0-9]+/g)
            name=fresh((later?'globImport':'globRequire')+(words?'_'+words.join('_'):''))
            tables.set(matches,name)
            const hint='// '+(later?'import':'require')+'('+jsQuoted(pattern)+') in '+projectComment(node).slice(3)
            const rows=matches.map(e=>'  '+jsQuoted(e.path)+': () => '+(later?deferred(e.dep):loaders.get(e.dep)+'()'))
            const mode=later && !env.omitRuntime?', true':''
            if(symbol && matches.some(e=>e.dep===node)) {
              // A pattern may include its owner. Allocate the table once
              // inside evaluation, after the factory cache is installed.
              lazyTables=true
              const init=fresh('init_')
              const key=hint.slice(3,-1).replaceAll('\\','\\\\').replaceAll("'","\\'")
              blocks.push(hint+'var '+name+';\nvar '+init+" = "+initialize+"({\n  '"+key+"'() {\n"+
                '    '+name+' = '+dispatch+'({\n'+rows.map(row=>'    '+row).join(',\n')+'\n    }'+mode+');\n  }\n});\n')
              before.push(init+'();')
            } else {
              const table=rows.length?'{\n'+rows.join(',\n')+'\n}':'{}'
              blocks.push(hint+'var '+name+' = '+dispatch+'('+table+mode+');\n')
            }
          }
          edits.push('alias '+request.local+' '+name)
        }
        for(const edge of node.requests) {
          if(!graph.edges.has(edge) || edge.glob) continue
          const forward=forwards.get(edge.dep)
          if(forward) {
            before.push(forward.init+'();')
            for(const {local,key} of bindings.get(edge)??[]) {
              const binding=edge.dep.exports.get(key)
              const view=forward.views.get(binding?.edge?.dep)
              if(!view || binding.key===null) return
              const field=/^[$A-Z_a-z][$\w]*$/.test(binding.key)?'.'+binding.key:'['+jsQuoted(binding.key)+']'
              edits.push('read '+local+' '+view+field)
            }
            continue
          }
          if(nativeImports.has(edge)) {
            before.push(projectImportStatement(spec(edge.dep),bindings.get(edge)??[]))
            continue
          }
          if(edge.dep.external) {
            // A nested binding could otherwise capture the host loader.
            if(nodeHost && (node.imports.has('require') || /\brequire\b/.test(flat.code))) return
            if(edge.kind==='dynamic-import' && hostImports) {
              usesBridge=true
              edits.push('call '+edge.local+' Promise.resolve().then(() => '+bridge+'('+env.hostRequire+'('+spec(edge.dep)+')))')
              continue
            }
            const value=edge.kind==='dynamic-import'?projectImportCall(edge.dep,spec(edge.dep,true)):
              (nodeHost?'require':env.hostRequire)+(edge.kind==='require-resolve'?'.resolve':'')+'('+spec(edge.dep)+')'
            edits.push('call '+edge.local+' '+value)
            continue
          }
          if(closed.has(edge.dep)) {
            for(const {local,key} of bindings.get(edge)??[]) {
              if(key===null) projections.set(local,null)
              else if(key==='default') return
              else {
                edits.push('read '+local+' (void 0)')
                unit?.aliases.set(local,'void 0')
              }
            }
            continue
          }
          const load=loaders.get(edge.dep)
          if(edge.local) {
            if(!load && !json.has(edge.dep)) return
            const value=edge.kind==='dynamic-import'?deferred(edge.dep):load+'()'
            edits.push('call '+edge.local+' '+value)
            continue
          }
          const items=bindings.get(edge)??[]
          if(!load && !edge.dep.data && !items.length && !wrapped.has(edge.dep)) continue
          if(!load) {
            const data=values.get(edge.dep)
            if(!data?.name || items.some(item=>item.key!=='default')) return
            for(const {local} of items) edits.push('read '+local+' '+data.name)
          } else if(edge.dep.data) {
            if(items.some(item=>item.key!=='default')) return
            const value=fresh(projectDefaultName(env,edge.dep))
            generated.add(value)
            before.push('var '+value+' = '+load+'();')
            for(const {local} of items) edits.push('read '+local+' '+value)
          } else {
            let value=views.get(edge.dep)
            if(!value) {
              const base=edge.path.split('/').pop().replace(/\.[^.]*$/,'').replace(/[^a-zA-Z0-9_$]+/g,'_')||'_'
              value=viewName(node,edge.dep,items,base)
              if(!starOnly.get(edge.dep)) generated.add(value)
              views.set(edge.dep,value)
              const imported=dynamic.has(edge.dep)?namespace(edge.dep,load):bridge+'('+load+'()'+(node.nodeMode?', 1':'')+')'
              const call='var '+value+' = '+imported+';'
              unit?.calls.push({edge,text:call,column:('var '+value+' = ').length})
              if(sequence) sequence.calls.set(edge,call)
              else before.push(call)
              usesBridge=true
            }
            const plain=scripts.has(edge.dep) && !required.has(edge.dep) &&
              !/\b(?:this|arguments)\b/.test(edge.dep.source)
            for(const {local,key} of items) {
              if(key===null) {
                if(plain) projections.set(local,value)
                if(local!==value) edits.push('read '+local+' '+value)
                continue
              }
              const field=/^[$A-Z_a-z][$\w]*$/.test(key)?'.'+key:'['+jsQuoted(key)+']'
              if(plain && key!=='default' && !Object.hasOwn(Object.prototype,key)) {
                edits.push('read '+local+' (void 0)')
                unit?.aliases.set(local,'void 0')
              } else {
                edits.push('read '+local+' '+value+field)
                unit?.aliases.set(local,value+field)
              }
            }
          }
        }
        code=flat.code
        if(projections.size) {
          const plan=projectStaticProperties(env,node,code,projections,edits)
          if(!plan || ordered && plan.captured.size) return
          code=plan.code
        }
        if(edits.length) {
          const input=edits.join('\n')+'\n\n'+code
          if(encoder.encode(input).length>maxInput) return
          const linked=projectExternalEdit(env,input)
          if(!linked) return
          code=print(linked.slice(1))
        }
        const stars=[...node.imports].filter(([,b])=>b.key===null).map(([name])=>name)
        const info=native('names '+stars.join(' ')+'\n'+code)
        if(!info) return
        const [declared,used,fields]=info.slice(1).split('\n').map(line=>line.split(' ').filter(Boolean))
        // A sole class with no other reference may share the enclosing
        // scope. No free reference in any module may be captured by it.
        if(bare && !mapped && declared.length===1 && code.startsWith('class '+declared[0]+' extends ') &&
            used.filter(name=>name===declared[0]).length===1 && !names.has('eval') && !names.has('with'))
          standaloneClass=declared[0]
        for(const name of used) if(name!==standaloneClass && !generated.has(name)) {
          if(classes.has(name)) return
          if(node!==root) dependencyNames.add(name)
        }
        const reserved=new Set(fields)
        const rename=[]
        for(const name of new Set(declared)) if(reserved.has(name) || node!==root && root.imports.has(name))
          rename.push(name+'='+fresh(name))
        if(rename.length) {
          const request=encoder.encode('w@'+rename.join(' ')+'\n'+code)
          if(request.length>maxInput) return
          const plan=run(env.module,request)
          if(plan.startsWith('Q\n')) code=plan.slice(2)
        }
        if(before.length) {
          // Inserting before the prologue would disable strict mode.
          const {directives,body}=projectPrologue(env.module,code)
          if(nativeImports.size && node===root) {
            if(symbol || directives.length) return
            prelude=before.join('\n')+'\n'
          } else code=directives.join('')+before.join('\n')+'\n'+body
        }
      }
      let arrow=''
      if(shrink && symbol) {
        const exp=fresh('exports'),mod=fresh('module')
        arrow='arrow scoped '+exp+' '+mod+' '
        layout.push('e:'+exp,(node.data?'j:':'m:')+mod,(node===root?'p:':'c:')+symbol)
      }
      const prefix=arrow || (hostModule && node===root?'attach '+hostModule+' ':params)
      const header=symbol?prefix+helper+' '+symbol+' '+jsQuoted(displayPath(node,'code')):
        direct && node===root?'host':'entry'
      const result=native(header+'\n'+code)
      if(!result) return
      let body=result.slice(1)
      if(!symbol) {
        const end=body.indexOf('\n')
        const locals=body.slice(0,end).split(' ').filter(Boolean)
        body=body.slice(end+1)
        const lifted=projectHoist(env,body)
        // A side-effect module may share its lifted var slots with this
        // scope only when no other module can refer to those spellings.
        const isolated=lifted && format==='esm' && !names.has('eval') && !names.has('with') &&
          locals.every(name=>occurrences.get(name)===node && !['module','exports','require','Object','Promise'].includes(name))
        const share=standaloneClass && !dependencyNames.has(standaloneClass) &&
          body.startsWith('var '+standaloneClass+' = class ') &&
          !['module','exports','require','Object','Promise'].includes(standaloneClass)
        if(share) {
          if(classes.has(standaloneClass)) body='var '+fresh(standaloneClass)+body.slice(4+standaloneClass.length)
          classes.add(standaloneClass)
        }
        const conflict=!share && !isolated && locals.some(name=>dependencyNames.has(name) || node!==root && !generated.has(name))
        if(lifted) body=lifted
        // Helpers would end the directive prologue. Isolate this body
        // without forcing strict mode on unrelated CommonJS dependencies.
        const strict=node.esm && format!=='esm'
        if(prelude && conflict) return
        if(conflict || strict || /["']use strict["']/.test(body))
          body='(function() {\n'+(strict?'  "use strict";\n':'')+
            body.trimEnd().split('\n').map(line=>line?'  '+line:line).join('\n')+'\n})();\n'
      }
      if(prelude) body=prelude+body
      if(sequence) sequence.body=body
      else if(body) {
        blocks.push((env.compact?'':projectComment(node))+body)
        if(unit) units.push({...unit,body})
      }
    }
    if(ordered) {
      const seen=new Set()
      let last
      function append(node,text) {
        if(!text) return
        if(last===node) blocks[blocks.length-1]+=text
        else blocks.push(projectComment(node)+text)
        last=node
      }
      function initialize(node) {
        const sequence=ordered.get(node)
        if(!sequence || seen.has(node)) return
        seen.add(node)
        for(const edge of node.requests) if(graph.edges.has(edge)) {
          const call=sequence.calls.get(edge)
          if(call) append(node,call+'\n')
          else initialize(edge.dep)
        }
        append(node,sequence.body)
      }
      initialize(root)
      if(ordered.size!==seen.size) return
    }
    const main=loaders.get(root)
    let code=blocks.join('\n')
    if(main) {
      if(format==='esm') code+='export default '+main+'();\n'
      else if(format==='cjs' && root.common) {
        if(env.omitRuntime) code+='module.exports = '+main+'();\n'
        else {
          const result=fresh('__entry')
          if(shrink) layout.push('h:'+result)
          if(hostModule) code='var '+hostModule+' = '+nodeEntryModule+';\n'+code
          const publish='if(typeof module!=="undefined")module.exports='+result+
            ';else if(typeof exports!=="undefined")({}).constructor.assign(exports,'+result+');'
          code+='var '+result+' = '+main+'();\n'+(hostModule?'if(!'+hostModule+'){'+publish+'}':publish)+'\n'
        }
      } else code+=main+'();\n'
    }
    if(shrink) {
      // Allocate the helper and its nested names along with all live
      // factories, including when the output omits the runtime itself.
      const runtime=native('factory-runtime '+helper)
      if(!runtime) return
      code=renameJS(env.module,{...env.renamer,implicit:false},runtime+code,true,false,true,
        order.map(node=>node.source),[],layout.join(','))
      if(!code) return
      if(env.omitRuntime) code=code.slice(code.indexOf('\n')+1)
      if(env.compact) code=transformWith(env.module,code,{loader:'js',minifyWhitespace:true,minifySyntax:env.syntax},false,'Build').code
      graph.renamed=true
    } else if(!env.omitRuntime) {
      let runtime=loaders.size?native('runtime '+helper):''
      if(loaders.size && !runtime) return
      if(usesBridge) runtime+=dynamic.size?native('cached '+(root.nodeMode?'1 ':'0 ')+bridge):
        projectModuleBridge(env,bridge,root.nodeMode)
      if(dataView) runtime+=projectNamespaceRuntime(env,view,json.size?register:'')+'\n'
      if(json.size || forwards.size || lazyTables) runtime+=projectExternalEdit(env,'esm '+initialize+' ')+'\n'
      if(forwards.size) runtime+=projectExternalEdit(env,'host '+injectedLoad)
      if(loadImport) runtime+=projectExternalEdit(env,'runtime '+bridge+' '+env.hostRequire)
      if(root.indirect?.some(row=>row.matches)) runtime+=native('dispatch '+dispatch)
      mapPrefix=runtime || !mapped?runtime+'\n':''
      code=mapPrefix+code
    }
    if(mapped) return projectMappedBundle(env,root,graph,out,code,units,mapPrefix)
    if(format==='iife' && env.compact) return projectIIFE(code.trimEnd(),true,false)
    if(format==='iife') return '(() => {\n'+
      code.trimEnd().split('\n').map(line=>line?'  '+line:line).join('\n')+'\n})();\n'
    return code
  } catch(error) {
    if(error instanceof SyntaxError || error instanceof RangeError) return
    throw error
  }
}

function projectDirectESM(node,needed) {
  return node.esm && !node.common && !node.data && !node.css && node.exports.size &&
    !node.requests.length && !node.indirect && [...needed.get(node)].every(key=>node.exports.get(key)?.local)
}

function projectHostRequire(env) {
  const cjs=env.format==='cjs'
  // An external conditional arm must stay lazy even in ESM output.
  // A static namespace import here would run unselected dependencies.
  if(!cjs) for(const node of env.graph.values()) if(node.conditional && node.requests.some(e=>
      e.dep.external && (e.kind==='require-call' || e.kind==='require-resolve'))) node.hostRequire=true
  const pending=[...env.graph.values()].filter(node=>cjs?node.moduleLoader:node.hostRequire)
  if(!pending.length) return
  const names=new Set()
  for(const node of env.graph.values()) if(!node.data && !node.css) {
    for(const text of [node.source,node.code]) if(text)
      for(const m of text.matchAll(/__require\d*/g)) names.add(m[0])
  }
  env.hostRequire=projectNameAllocator(names)('__require')
  // Print again with the selected alias so the token map includes
  // expanded shorthand properties. Hook resolution happens only once.
  for(const node of pending) projectRecords(env,node)
}

// JSON imports with a type attribute have a default export alone.
// Unattributed JSON also has named bindings. Capture them before any
// importer can mutate the default object, including in async graphs.
// JSON is printed into a single literal. Named imports can inline just
// the selected member, so retain the parser offsets for those slices too.
function jsonLines(node,body) {
  const points=node.jsonPoints,original=cssCoordinates(node.source),generated=cssCoordinates(body)
  const lines=[]
  function add(at,start,end) {
    let lo=0,hi=points.length/2
    while(lo<hi) {
      const mid=(lo+hi)>>>1
      if(points[2*mid]<start)lo=mid+1
      else hi=mid
    }
    for(let i=lo*2;i<points.length && points[i]<end;i+=2) {
      const [y,x]=generated(at+points[i]-start)
      const [row,col]=original(points[i+1])
      while(lines.length<=y) lines.push([])
      lines[y].push({generated:x,row,col})
    }
  }
  const head=/^(?:const|var) __rb_data=/.exec(body)
  if(head) add(head[0].length,0,Infinity)
  else {
    let pos=0,offset=0
    for(const {local,value,offset:start} of node.jsonMembers?.values()??[]) {
      if(!body.startsWith('const '+local+'=',pos) && !body.startsWith('var '+local+'=',pos))continue
      const begin=body.indexOf('=',pos)+1
      const size=encoder.encode(value).length
      add(offset+begin-pos,start,start+size)
      offset+=begin-pos+size+1
      pos=begin+value.length+1
    }
  }
  return lines
}

function projectJSONBindings(node,live,declare) {
  const full=live.has('default')
  let code=full?node.code.replace(/^const /,declare):''
  for(const [key,{local,value}] of node.jsonMembers) if(live.has(key)) {
    const property=jsQuoted(key)
    code+=declare+local+'='+(full?'__rb_data['+property+']':value)+';'
  }
  return code
}

// A split async graph can let the host evaluate its actual module records.
// Keep a file per module so cycles, live imports, dynamic self imports and
// parallel async branches retain their original evaluation boundaries.
function projectAsyncChunk(env,part,owner) {
  const node=part.queue[0],flat={...node}
  if(node.jsonMembers) flat.code=projectJSONBindings(node,node.exports,'const ')
  else projectRecords(env,flat,'',false)
  const nl=env.compact?'':'\n'
  const head=[],tail=[],calls=[],groups=new Map()
  for(const [local,{edge,key}] of node.imports) {
    if(!groups.has(edge)) groups.set(edge,[])
    groups.get(edge).push({local,key})
  }
  const forwards=new Map()
  for(const [key,b] of node.exports) {
    if(!b || b.edge?.star)continue
    if(!b.edge || b.importedAs) {
      const name=b.local??b.importedAs
      tail.push(name===key?name:name+' as '+exportName(key))
    } else {
      if(!forwards.has(b.edge)) forwards.set(b.edge,[])
      forwards.get(b.edge).push([key,b.key])
    }
  }
  for(const edge of node.requests) {
    if(!part.edges.has(edge)) continue
    const dep=edge.dep
    if(dep.css) continue
    const path=jsQuoted(dep.external?projectExternalPath(env,dep,part.path):
      projectChunkURL(env,part.path,owner.get(dep).path))
    const dynamic=edge.kind==='dynamic-import'
    // Internal JSON has already been compiled into a JS chunk.
    const attrs=dep.external?(dep.assert??dep.with):undefined
    const key=dep.assert?'assert':'with'
    const spec=path+(attrs && Object.keys(attrs).length?
      (dynamic?', { '+key+': '+projectAttributeText(attrs,true)+' }':' '+key+' '+projectAttributeText(attrs,false,!env.compact && edge.attributeText)):'')
    if(dynamic) {
      calls.push('call '+edge.local+' '+projectImportCall(dep,spec))
      continue
    }
    if(edge.phase) head.push(projectPhaseImport(edge.phase,groups.get(edge)[0].local,spec))
    else if(edge.star) head.push('export * from '+spec+';')
    else if(forwards.has(edge)){
      for(const [name,key] of forwards.get(edge)) {
        head.push('export '+(key===null?'* as '+exportName(name):'{ '+exportName(key)+' as '+exportName(name)+' }')+' from '+spec+';')
      }
    } else head.push(projectImportStatement(spec,groups.get(edge)??[]))
  }
  if(calls.length) {
    const edit=projectExternalEdit(env,calls.join('\n')+'\n\n'+flat.code)
    if(!edit) throw new Error('Cannot link dynamic import in asynchronous chunk')
    flat.code=edit.slice(1)
  }
  // Extracting a stylesheet can leave a lazy JS chunk without a
  // module marker. Keep it ESM so a host cannot infer a CommonJS
  // default export for an otherwise empty module.
  if(node.esm && !node.topLevelAwait && !head.length && !tail.length) head.push('export{};')
  if(!part.root)part.symbols=new Set(node.exports.keys())
  part.bodyBytes=encoder.encode(flat.code).length
  return projectJoin(env,part,part.path,[{node:flat,before:head.join(nl)+(head.length?nl:'')+
    (!env.compact && flat.code?projectComment(node):''),after:tail.length?nl+'export{'+tail.join(',')+'};':''}],nl)
}

// Resolve the shortest path to a live top-level await across static
// imports, including cycles. Dynamic imports are a separate evaluation.
// Choose the first source edge when two paths have the same length.
function projectRequireAwait(env) {
  const depth=new Map(),parents=new Map(),queue=[]
  for(const node of env.graph.values()) if(node.awaitSite) {
    depth.set(node,0)
    queue.push(node)
  }
  if(!queue.length) return
  for(const node of env.graph.values()) for(const edge of node.requests??[]) {
    if(edge.kind!=='import-statement' || !edge.dep || edge.dep.external) continue
    if(!parents.has(edge.dep)) parents.set(edge.dep,[])
    parents.get(edge.dep).push(node)
  }
  for(const node of queue) for(const parent of parents.get(node)??[]) if(!depth.has(parent)) {
    depth.set(parent,depth.get(node)+1)
    queue.push(parent)
  }
  const next=new Map()
  for(const node of queue) if(depth.get(node)) {
    next.set(node,node.requests.find(e=>e.kind==='import-statement' && depth.get(e.dep)===depth.get(node)-1))
  }
  const label=node=>JSON.stringify(displayPath(node,'log'))
  for(const node of env.graph.values()) for(const edge of node.requests??[]) {
    if(edge.kind!=='require-call' || !depth.has(edge.dep)) continue
    let current=edge.dep
    const notes=[]
    while(next.has(current)) {
      const link=next.get(current)
      notes.push({location:projectRequestLocation(current,link),
        text:'The file '+label(current)+' imports the file '+label(link.dep)+' here:'})
      current=link.dep
    }
    notes.push({location:projectRequestLocation(current,current.awaitSite),text:'The top-level await in '+label(current)+' is here:'})
    const kind=current===edge.dep?'imported file':'transitive dependency'
    const error=projectProblem(node,edge,'This require call is not allowed because the '+kind+' '+label(current)+' contains a top-level await')
    error.notes=notes
    env.result.errors.push(error)
  }
}

function projectAsyncPlan(env,modules,edges,prefix) {
  const ids=new Map(modules.map((node,i)=>[node,i]))
  const rows=modules.map(node=>{
    const row=[node.topLevelAwait?'a':'s']
    for(const e of node.requests) {
      if(!edges.has(e) || !ids.has(e.dep)) continue
      if(e.kind==='import-statement') row.push(ids.get(e.dep))
      if(e.kind==='require-call') row.push('r'+ids.get(e.dep))
    }
    return row.join(' ')
  })
  const result=projectExternalEdit(env,'async '+prefix+'\n'+rows.join('\n')+'\n')
  if(result[modules.length]!=='\n') throw new Error('Invalid asynchronous module plan')
  return {runtime:result.slice(modules.length+1),active:node=>result[ids.get(node)]==='1'}
}

// Native await stays at entry scope. Other ES modules install their
// namespace before visiting dependencies. Synchronous modules suspend
// once at instantiation so a cycle can see hoisted declarations and TDZs.
function projectAsyncBundle(env,root,modules,graph,out,spec,host) {
  const {edges,needed}=graph
  const taken=new Set()
  for(const node of modules)for(const m of node.code.matchAll(/__rb\d+_/g))taken.add(m[0])
  let serial=0
  while(taken.has('__rb'+serial+'_'))serial++
  const p='__rb'+serial+'_'
  const plan=projectAsyncPlan(env,modules,edges,p)
  const nl=env.compact?'':'\n'
  const ids=new Map(modules.map((node,i)=>[node,p+i]))
  const chunks=[host,plan.runtime,projectNamespaceRuntime(env,p+'view')]
  const external=new Map()
  const access=dep=>{
    if(ids.has(dep))return ids.get(dep)+'.ns'
    if(!external.has(dep))external.set(dep,p+'host'+external.size)
    return external.get(dep)
  }
  function read(binding) {
    const value=access(binding.edge.dep)
    return binding.key===null || binding.edge.phase==='source'?value:value+'['+jsQuoted(binding.key)+']'
  }
  // Entry locals share a scope with the runtime and all free variables
  // in wrapped dependencies. Ask the native binder to change only the
  // entry declarations and their resolved references.
  const reserved=new Set(['Object','Promise','Reflect','Symbol','Proxy','Error','TypeError','globalThis'])
  for(const node of modules)if(node!==root){
    projectReserveNames(reserved,node.code)
  }
  const aliases=new Map(),imports=new Set(root.imports.keys())
  for(const edge of root.requests)if(edge.local)imports.add(edge.local)
  for(const m of root.code.matchAll(projectIdentifierPattern)){
    const name=m[0]
    if(reserved.has(name) && !aliases.has(name))aliases.set(name,p+'local'+aliases.size)
  }
  const local=name=>aliases.get(name)??name
  const forwards=new Map()
  for(const key of needed.get(root)){
    const origin=root.origins.get(key)
    if(!origin?.name || origin.node===root || !ids.has(origin.node))continue
    if(!forwards.has(origin.node))forwards.set(origin.node,new Map())
    const map=forwards.get(origin.node)
    if(!map.has(origin.name)){
      const shared=ids.get(origin.node)+'export'+map.size
      map.set(origin.name,shared)
      chunks.push('var '+shared+';')
    }
  }
  let entry
  for(const node of modules){
    if(node.common || node.importValues || node.indirect || node.dynamicStar || node.css || node.data && node.loader!=='json')
      throw new Error('Unsupported asynchronous module graph with top-level await')
    const id=ids.get(node),main=node===root
    const deps=[],params=[],args=[],fields=[],tail=[],initial=[]
    function argument(name,expr){
      params.push(main?local(name):name)
      args.push('()=>'+expr)
    }
    for(const [name,b] of node.imports)if(edges.has(b.edge))argument(name,read(b))
    for(const e of node.requests){
      if(!edges.has(e))continue
      const dep=e.dep
      if(e.kind==='import-statement'){
        if(ids.has(dep))deps.push(ids.get(dep))
        else if(dep.external || dep.loader==='copy')access(dep)
      } else if(e.kind==='dynamic-import'){
        const call=dep===root?'import(import.meta.url)':ids.has(dep)?p+'schedule.load('+ids.get(dep)+')':
          projectImportCall(dep,spec(dep,true))
        argument(e.local,call)
      } else throw new Error('Unsupported require in asynchronous module graph with top-level await')
    }
    for(const name of needed.get(node)){
      const b=node.exports.get(name)
      if(!b)continue
      const value=b.local?(main?local(b.local):b.local):read(b)
      fields.push('get ['+jsQuoted(name)+'](){return '+value+'}')
      if(main) {
        const origin=root.origins.get(name)
        let expose=origin?.node===root?local(origin.name):forwards.get(origin?.node)?.get(origin?.name)
        if(!b.local && origin?.node!==root) {
          if(expose)initial.push(expose+'='+value+';')
          else {
            expose=p+'forward'+initial.length
            initial.push('const '+expose+'='+value+';')
          }
        }
        tail.push(expose+' as '+exportName(name))
      }
    }
    const init=id+'.ns='+p+'view({__proto__:null,'+fields.join(',')+'});'
    const asyncBody=!main && !!node.topLevelAwait
    // Resolve record references lazily so declarations can be emitted in
    // any order, including before their own cyclic dependencies.
    const record='const '+id+'={__proto__:null,pending:0,parents:[],async:'+asyncBody+
      ',get deps(){return ['+[...new Set(deps)].join(',')+']},'
    const label=env.compact?'':projectComment(node)
    if(main){
      const bindings=params.map((name,i)=>'const '+name+'='+args[i]+';').join(nl)
      const start=record+'*begin(){'+init+'yield;}};'+nl+
        'const '+p+'gate='+p+'schedule.evaluate('+id+');'+nl+
        (plan.active(node)?'if('+p+'gate)await '+p+'gate;'+nl:'')
      const source=aliases.size?{...node,code:projectExternalEdit(env,'entry '+
        [...aliases].map(([name,target])=>(imports.has(name)?'+':'')+name+'='+target).join(' ')+'\n'+node.code)}:node
      entry={node:source,before:bindings+nl+start+initial.join(nl)+nl+label,
        after:nl+(tail.length?'export{'+tail.join(',')+'};':'')}
      continue
    }
    const link=p+'link',gate=p+'wait'
    const begin=asyncBody?'begin('+link+'){return (async function(':'begin(){return (function*('
    const enter=asyncBody?'const '+gate+'='+link+'();if('+gate+')await '+gate+';':'yield;'
    const writes=forwards.get(node)
    let source=node,accessors=''
    if(node.jsonMembers) source={...node,code:projectJSONBindings(node,needed.get(node),'const ')}
    if(writes){
      const entries=[...writes].map(([name,target])=>name+'='+target+'ref')
      source={...source,code:projectExternalEdit(env,'forward '+entries.join(' ')+'\n'+source.code)}
      for(const [name,target] of writes){
        accessors+='const '+target+'ref={get value(){return '+name+'},set value('+p+'v){'+name+'='+p+'v;'+target+'='+name+'}};'
      }
    }
    const before=label+record+begin+params.join(',')+'){'+init+accessors+enter+nl
    const after=nl+'})('+args.join(',')+')}};'
    chunks.push({node:source,before,after})
  }
  for(const [dep,name] of external)chunks.unshift(dep.phase?projectPhaseImport(dep.phase,name,spec(dep)):'import * as '+name+' from '+spec(dep)+';')
  chunks.push(entry)
  return projectJoin(env,root,out,chunks,nl)+nl
}

function projectExternalModule(dep) {
  return dep.external || dep.loader==='copy'
}

// Visit dependencies before the importer. Only emit the plugin warning
// for a discarded edge once, even when multiple entries reach it.
// Find strongly connected components of static ESM imports within a
// bundle. A lazy import or a CommonJS require cannot create an ESM cycle.
function projectCycles(modules,edges) {
  const nodes=new Set(modules.filter(n=>n.esm && !n.common))
  const order=new Map(),stack=[],active=new Set(),cycles=new Set()
  function visit(node) {
    const index=order.size
    order.set(node,index)
    active.add(node)
    stack.push(node)
    let low=index
    for(const e of node.requests) {
      if(e.kind!=='import-statement' || !edges.has(e) || !nodes.has(e.dep)) continue
      if(!order.has(e.dep)) low=Math.min(low,visit(e.dep))
      else if(active.has(e.dep)) low=Math.min(low,order.get(e.dep))
    }
    if(low===index) {
      const multiple=stack.at(-1)!==node
      let item
      do {
        item=stack.pop()
        active.delete(item)
        if(multiple) cycles.add(item)
      } while(item!==node)
    }
    return low
  }
  for(const node of nodes) if(!order.has(node)) visit(node)
  return cycles
}

// Match esbuild's early undefined reads without moving initializers.
// The parser supplies byte boundaries. Map columns stay in UTF-16.
function projectCycleBody(env,body) {
  const input=encoder.encode('w#cycle\n'+body.code)
  if(input.length>maxInput) return body
  const sites=JSON.parse(run(env.module,input))
  if(!sites.length) return body
  const bytes=input.subarray(8),decoder=new TextDecoder('utf-8',{ignoreBOM:true})
  const linkedLines=body.mappings && projectNativeLines(body.mappings)
  const locate=linkedLines && cssCoordinates(body.code)
  let cursor=0,code='',row=-1,index=0,delta=0
  function advance(line,col) {
    while(row<line) {
      if(row>=0) {
        const points=linkedLines[row]??[]
        while(index<points.length) points[index++].generated+=delta
      }
      row++
      index=delta=0
    }
    const points=linkedLines[row]??[]
    while(index<points.length && points[index].generated<col) points[index++].generated+=delta
  }
  function edit(start,end,value) {
    code+=decoder.decode(bytes.subarray(cursor,start))+value
    cursor=end
    if(!locate) return
    const [line,col]=locate(start)
    advance(line,col+(end>start?1:0))
    delta+=value.length-(end-start)
  }
  for(const [start,end,name,stop] of sites) {
    if(name) {
      edit(start,start,'var '+name+'=')
      if(bytes[stop-1]!==59) edit(stop,stop,';')
    } else edit(start,end,'var')
  }
  if(locate) advance(row+1,0)
  code+=decoder.decode(bytes.subarray(cursor))
  return {...body,code,linkedLines}
}

function projectModuleOrder(env,root,graph) {
  const modules=[],seen=new Set()
  function order(node) {
    if(seen.has(node) || projectExternalModule(node) || graph.owner && graph.owner.get(node)!==graph || node.css && !node.classes && !node.styleStub) return
    seen.add(node)
    if(!node.css) for(const edge of node.requests) {
      if(graph.edges.has(edge)) order(edge.dep)
      else if(!edge.bound && !edge.star && !edge.dep.external && edge.dep.sideEffects===false && edge.dep.pluginName && !edge.warned) {
        edge.warned=true
        const warning=projectMessage('Ignoring this import because '+JSON.stringify(displayPath(edge.dep,'log'))+
          ' was marked as having no side effects by plugin '+JSON.stringify(edge.dep.pluginName))
        warning.id='ignored-bare-import'
        env.result.warnings.push(warning)
      }
    }
    modules.push(node)
  }
  if(graph.owner) for(const member of graph.queue) order(member)
  else order(root)
  return modules
}

// Each strategy can decline with undefined. An empty string is a valid
// result and must not cause another strategy to run.
function projectTryFlatLink(env,root,modules,graph,out,spec,host,hostScope) {
  const {options:o,format,compact}=env
  if(o.preserveFormatting) return
  if(graph.owner) {
    // An empty dispatch table needs no references to other chunks.
    if(!host && !o.sourcemap && modules.length===1 && modules[0]===root && !root.common &&
        !graph.symbols.size && !graph.imports.size && !root.requests.length &&
        root.indirect?.every(({matches})=>matches?.length===0))
      return projectCommonJS(env,root,modules,graph,out,spec)
    return
  }
  if(o.sourcemap) {
    // Only directly traceable token maps and synthetic data bindings
    // can be flattened without losing the original positions.
    if(host || compact || env.syntax || o.keepNames || o.globalName || format!=='esm' ||
        !root.esm || root.exports.size || modules.length<=1 ||
        !modules.every(n=>!n.common && !n.css && !n.indirect && !n.injected && !n.inputMap && !n.topLevelAwait &&
          (n.loader==='text' || n.loader==='js') && n.requests.every(e=>e.kind==='import-statement' &&
            !e.dep.external && !e.star && !e.phase && !e.assert && !Object.keys(e.with??{}).length))) return
    if(modules.every(n=>n===root || n.empty)) return projectCommonJS(env,root,modules,graph,out,spec,true)
    if(modules.every(n=>n.esm || n.loader==='text')) return projectScopeBundle(env,root,modules,graph,out,spec,true)
    return
  }
  if(host && !hostScope) return
  let native
  if(format==='esm' || format==='cjs') native=projectNativeImports(env,root,spec,graph.edges)
  if(format==='esm') native??=projectFlat(env,root,modules)
  if(native!==undefined) {
    if(o.metafile && modules.length===1 && root.requests.some(e=>e.dep.loader==='copy')) {
      const banner=compact?'':projectComment(root)
      if(native.startsWith(banner)) graph.bodyBytes=encoder.encode(native.slice(banner.length)).length
    }
    return native
  }
  return projectCommonJS(env,root,modules,graph,out,spec) ??
    projectScopeBundle(env,root,modules,graph,out,spec) ??
    projectMixedModules(env,root,modules,graph,spec)
}

function projectJS(env,root,out,graph) {
  const {format,options:o,compact}=env
  const legacy=!!(env.features & 134217728)
  const declare=legacy || env.frame.extra&8?'var ':'const '
  const callback=value=>legacy?'function(){return '+value+'}':'()=>'+value
  const wrapper=legacy?'(function(){':'(()=>{'
  const {edges,needed,queue}=graph
  const needsHost=env.hostRequire && !env.omitRuntime && queue.some(node=>node.hostRequire)
  const nl=compact?'':'\n'
  const prefix=globalPrefix(env.module,o.globalName,format,env.features,compact,o.charset)
  const split=!!graph.owner
  // A JSON entry with no importers can use the standalone ESM printer.
  // This also shares each named binding with the default object.
  if(!split && format==='esm' && root.loader==='json' && root.jsonMembers &&
      !root.standardJSON && queue.length===1 && !root.requests.length && !o.sourcemap &&
      !o.metafile && !o.preserveFormatting && !(env.frame.extra&4096) && !legacy) {
    const options=projectTransformOptions(o,'json',displayPath(root,'log'))
    options.format='esm'
    const {code}=transformWith(env.module,root.source,options,false,'Build')
    return (compact?'':projectComment(root))+code
  }
  // When every require can stay in its original form, print the script
  // without a loader so calls keep the host's CommonJS scope.
  if(!split && format==='cjs' && !root.esm && !root.wrapperConflict && !root.indirect && !root.conditional && !root.exports.size && !env.renamer?.pairs &&
      !o.sourcemap && root.requests.length && root.source && !root.source.startsWith('#!') &&
      root.requests.every(e=>(e.kind==='require-call' || e.kind==='require-resolve') &&
        e.dep.external && spec(e.dep)===JSON.stringify(e.path))) {
    // The parser only marks scripts whose remaining calls already
    // reference the host require in the same lexical scope. Reuse that
    // plan so printing the original source won't resurrect dead calls.
    if(root.prunedHost && !root.injected && !root.importValues && !o.preserveFormatting &&
        !root.hostBindings?.has('require') && root.requests.every(e=>e.local)) {
      const groups=root.requests.map(edge=>[edge,[]])
      const code=projectHostCalls(env,root,spec,groups,root,true)
      if(code!==undefined) return code
    }
    const options=projectTransformOptions(o,root.loader,displayPath(root,'log'),root.config)
    delete options.format
    const code=transformWith(env.module,root.source,options,false,'Build',undefined,root.tsModule,false,undefined,false,undefined,undefined,false,collectNotices(env,root)).code
    return (compact?'':projectComment(root))+code+(compact && code && !code.endsWith('\n')?'\n':'')
  }
  const modules=projectModuleOrder(env,root,graph)
  if(modules.length>1 && env.bundle && !env.omitRuntime) graph.cycles=projectCycles(modules,edges)
  function hostPath(dep) {
    return dep.loader==='copy'?JSON.stringify(projectAssetURL(env,dep,out)):JSON.stringify(projectExternalPath(env,dep,out))
  }
  // Some link paths combine requests into a single namespace import.
  // Keep its first commented clause. Separate imports use their own
  // layout even when the resolver returns the same module for both.
  const clauses=new Map()
  if(!compact && format==='esm') for(const node of modules) for(const edge of node.requests) {
    if(edge.attributeText && edges.has(edge) && !clauses.has(edge.dep)) clauses.set(edge.dep,edge.attributeText)
  }
  function spec(dep,dynamic=false,edge) {
    const path=hostPath(dep)
    const key=dep.assert?'assert':'with'
    const attrs=dep[key]
    if(!projectExternalModule(dep) || !dynamic && format!=='esm' || !Object.keys(attrs??{}).length ||
        env.frame.extra & (dep.assert?1:2)) return path
    const text=projectAttributeText(attrs,dynamic,!compact && (edge?edge.attributeText:clauses.get(dep)))
    return path+(dynamic?', { '+key+': '+text+' }':' '+key+' '+text)
  }
  const imports=node=>node.css?[]:node.requests.filter(e=>edges.has(e) && !e.local && (!e.dep.css || e.dep.classes || e.dep.styleStub))
  const asynchronous=modules.some(node=>node.topLevelAwait)
  if(asynchronous && (format!=='esm' || split))
    throw new Error('Unsupported asynchronous module graph with top-level await')
  const independent=asynchronous && (modules.some(node=>node.common || node.requests.some(e=>edges.has(e) &&
      e.kind!=='import-statement')) || modules.some(node=>node!==root && node.topLevelAwait) &&
      modules.some((node,i)=>{
        const deps=new Set(node.requests.filter(e=>edges.has(e)).map(e=>e.dep))
        return deps.size!==(i?1:0) || i && !deps.has(modules[i-1])
      }))
  // An explicit CommonJS self re-export aliases module.exports, including
  // the host marker. Keep this one object in the loader cache. A private
  // self import instead shares an ES namespace with dynamic imports.
  const publicSelf=format==='cjs' && root.origins &&
    [...root.origins.values()].some(origin=>origin?.node===root && origin.name===null)
  // A top-level await must stay in a native module, with the loader
  // initialized before the first executable statement.
  let host=''
  if(needsHost) {
    let mode=''
    if(asynchronous) {
      const bound=name=>modules.some(node=>node.hostBindings?.has(name) || node.imports?.has(name))
      if(bound('Error') || bound('Proxy') || bound('require')) {
        if(bound('globalThis')) throw new Error('Cannot isolate dynamic require from shadowed globals with top-level await')
        mode=bound('require')?'global ':'intrinsics '
      }
    }
    host=format==='esm' && o.platform==='node' && queue.some(node=>node.conditional && node.hostRequire)?
      projectRequire(env,env.hostRequire).trimEnd():projectExternalEdit(env,'host '+mode+env.hostRequire).trimEnd()
  }
  // A single native entry already owns the namespace that a dynamic
  // import of itself must resolve to. Preserve the host's URL, including
  // query and fragment, without inventing an output filename or a copy.
  if(!split && !asynchronous && !host && !env.omitRuntime && format==='esm' &&
      !(env.features&131072) && !(env.frame.extra&(1<<26)) &&
      modules.some(node=>node.requests.some(e=>edges.has(e) && e.kind==='dynamic-import' && e.dep===root))) {
    const part={...graph,ownURL:true,queue:modules,root,name:'entry',pattern:'[name]',dynamic:new Set()}
    const owner=new Map(modules.map(node=>[node,part]))
    try {
      const linked=projectBindingChunks(env,[part],owner,new Map([[root,part]]))
      if(linked?.length===1) {
        graph.sizes=linked[0].sizes
        graph.renamed=linked[0].renamed
        return linked[0].linked
      }
    } catch(error) {
      if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
    }
  }
  if(independent) {
    if(!host && !o.sourcemap && !o.preserveFormatting && !o.metafile) {
      const lazy=projectLazyScope(env,root,modules,graph)
      if(lazy!==undefined) return lazy
    }
    return projectAsyncBundle(env,root,modules,graph,out,spec,host)
  }
  const standaloneHost=modules.length===1 && root?.hostRequire && !root.indirect && !root.requests.length &&
    !root.common && !root.esm && !root.wrapperConflict
  const hostCalls=root?.hostRequire && !root.esm && !root.wrapperConflict && root.indirect
  const hostScope=asynchronous || (root?.conditional || standaloneHost || hostCalls) && format==='esm' && o.platform!=='node' &&
    !['Error','Proxy','require'].some(key=>root.hostBindings?.has(key) || root.imports.has(key))
  const flatHost=hostScope && host?host+'\n':''
  const flat=projectTryFlatLink(env,root,modules,graph,out,spec,host,hostScope)
  if(flat!==undefined) return flatHost+flat
  // An isolated ESM needs no loader. Its exported local declarations
  // are already native live bindings, including aliases and default.
  if((!host || asynchronous) && (graph.direct || !split && format==='esm' && projectDirectESM(root,needed))) {
    const names=[...needed.get(root)].map(key=>root.exports.get(key).local+' as '+exportName(key))
    return projectJoin(env,split?graph:root,out,[{node:root,before:flatHost+(compact?'':projectComment(root)),
      after:nl+'export{'+names.join(',')+'};'}],nl)+nl
  }
  const single=modules.filter(n=>n.code)
  if (!host && !split && format==='esm' && single.length===1 && !root.code &&
      modules.every(n=>!n.common && !n.indirect && !n.imports.size && !n.exports.size &&
        n.requests.every(e=>!e.local && !e.dep.external))) {
    const source=single[0]
    const lifted=o.sourcemap || o.preserveFormatting?undefined:projectHoist(env,source.code)
    const node=lifted?{...source,code:lifted}:source
    return projectJoin(env,root,out,[{node,before:compact?'':projectComment(node),after:''}],'')
  }
  const onlyStyles=!split && root.scriptSafe && format==='iife' && !root.common && root.requests.length &&
    root.requests.every(e=>e.dep.css && !e.dep.classes && !e.dep.styleStub && !e.local && !e.bound)
  if ((!host || asynchronous) && !split && modules.length===1 && (!root.esm || format==='esm' || onlyStyles) &&
      !(format==='cjs' && root.wrapperConflict) && !root.indirect && !root.exports.size && !root.imports.size &&
      root.requests.every(e=>!e.local && (e.dep.css || e.dep.external))) {
    // The discovery pass had no roots. A standalone script with no
    // imports/exports has an empty root set and can be pruned directly.
    if(o.treeShaking!==false && !root.requests.length && !root.common && !root.data &&
        root.source && !root.injected && !o.preserveFormatting && !o.sourcemap) {
      const entry={...root}
      projectRecords(env,entry,'\n\n')
      root=entry
      if(!entry.code && format==='iife' && !prefix) {
        return (!legacy && !compact?'(() => {':wrapper)+nl+'})();'+nl
      }
    }
    const head=imports(root).map(edge=>format==='esm'?(edge.star?'export * from ':'import ')+spec(edge.dep,false,edge)+';':'require('+spec(edge.dep)+');')
    const before=head.join(nl)+(head.length?nl:'')
    if (format!=='iife' && !(format==='esm' && root.common)) {
      if(format==='cjs' && !before && !o.sourcemap && !o.preserveFormatting && !o.metafile && root.code) {
        const {directives,body}=projectPrologue(env.module,root.code)
        if(directives.length) return directives.join('')+(body && !compact?nl+projectComment(root):'')+body
      }
      const comment=!compact && (before || root.code)?projectComment(root):''
      return projectJoin(env,root,out,[{node:root,before:flatHost+comment+before,after:''}],'')
    }
    // A lone script can require dynamic scope (with or direct eval).
    // Keep the entire body intact, even when scope merging was rejected.
    if(!compact && !root.common && !root.esm && !prefix && !before && !root.hashbang && !o.sourcemap &&
        !o.preserveFormatting && !o.metafile && root.code) {
      const text=projectComment(root)+root.code.trimEnd()
      const wrapped=projectIIFE(text,compact,legacy)
      if(wrapped!==undefined) return wrapped
    }
    if (!root.common) return projectJoin(env,root,out,[{node:root,before:prefix+wrapper+nl+before,after:nl+'})();'+nl}],'')
  }
  if(asynchronous)return projectAsyncBundle(env,root,modules,graph,out,spec,host)
  const used=new Set()
  for (const node of modules) {
    for (const match of (node.source??node.code).matchAll(/__rb\d+_/g)) used.add(match[0])
  }
  let serial=0
  while (used.has('__rb'+serial+'_')) serial++
  const p=graph.prefix??('__rb'+serial+'_')
  const ids=graph.ids??new Map(queue.map((node,i)=>[node,p+i]))
  const chunks=[],external=new Map()
  // An import-only script using top-level this is CommonJS even when
  // the target platform is a browser. Keep its initial exports object
  // identical to the one provided by the CommonJS host.
  const externalImports=format==='cjs' && root?.noExports && root.requests.length>0 &&
    root.requests.every(edge=>edge.kind==='import-statement' && edge.dep.external)
  const hostModule=format==='cjs' && root?.common && (o.platform==='node' || externalImports)?p+'entryModule':''
  if(hostModule) {
    const fallback=externalImports?'||typeof exports==="object"&&exports!==null&&{exports:exports}':''
    chunks.push(declare+hostModule+'='+nodeEntryModule+fallback+';')
  }
  const load=dep=>{
    if (!projectExternalModule(dep)) return ids.get(dep)+'()'
    external.set(dep,ids.get(dep))
    return ids.get(dep)+(format==='esm'?'':'()')
  }
  // CommonJS require returns the original value. Static and dynamic ESM
  // imports share a separate namespace with live reads of the properties.
  const namespaces=new Map(),requireViews=new Set()
  let copyNeeded=false,objectNeeded=false,viewNeeded=false
  const namespaceObject=p+'Object'
  const view=p+'Namespace'
  const views=graph.views
  const hostView=format==='cjs' && !publicSelf && root.esm && !root.common && !root.dynamicStar && views.has(root)
  if(hostView) copyNeeded=true
  const copy=p+'copy'
  function namespace(dep,nodeMode) {
    const name=ids.get(dep)+(nodeMode?'node':'esm')
    if(!namespaces.has(name)) {
      const value=load(dep)
      const addDefault=nodeMode?'true':'!v||!v.__esModule'
      namespaces.set(name,'var '+name+';function '+name+'Get(){if('+name+')return '+name+';'+declare+'v='+value+
        ',n=Object.create(v==null?null:Object.getPrototypeOf(v));if('+addDefault+
        ')Object.defineProperty(n,"default",{value:v,enumerable:true});return '+name+'='+copy+'(n,v,false)}')
    }
    copyNeeded=true
    return name+'Get()'
  }
  const common=dep=>projectExternalModule(dep)?format!=='esm':dep.common || !dep.esm && !dep.data && !dep.css && !dep.exports.size
  const ref=({edge:{dep},key},node)=>{
    const value=common(dep)?namespace(dep,node.nodeMode):load(dep)
    return key===null || dep.phase==='source'?value:value+'['+jsQuoted(key)+']'
  }
  const dynamicBridges=new Map(),dynamicLoaders=new Set()
  let needsRequire=false
  const loader=format==='esm'?p+'require':'require'
  function dynamicBridge(node) {
    const name=p+(node.nodeMode?'nodeImport':'import')
    if(!dynamicBridges.has(name)) dynamicBridges.set(name,projectModuleBridge(env,name,node.nodeMode))
    return name
  }
  function thunk({kind,dep,optional},node) {
    // Native ESM namespaces and CommonJS values are distinct. A host
    // require in Node ESM must use a loader rooted at the output URL.
    if(format==='esm' && o.platform==='node' && projectExternalModule(dep) &&
        (kind==='require-resolve' || kind==='require-call')) {
      needsRequire=true
      return callback(loader+(kind==='require-resolve'?'.resolve':'')+'('+hostPath(dep)+')')
    }
    if(node.conditional && dep.external && (kind==='require-call' || kind==='require-resolve')) {
      const callee=format==='cjs'?'require':env.hostRequire
      return callback(callee+(kind==='require-resolve'?'.resolve':'')+'('+hostPath(dep)+')')
    }
    if (kind==='require-resolve') return callback(dep.external?'require.resolve('+spec(dep)+')':JSON.stringify(dep.path+dep.suffix))
    if (kind==='dynamic-import') {
      if(projectExternalModule(dep)) {
        if(dep.phase || !(env.frame.extra&1<<26)) return callback(projectImportCall(dep,spec(dep,true)))
        const name=dynamicBridge(node)
        // Attributes have already participated in resolution. The host
        // loader takes a path, even when the output file itself is ESM.
        return callback('Promise.resolve().then('+callback(name+'('+loader+'('+hostPath(dep)+'))')+')')
      }
      if(split) {
        const part=graph.roots.get(dep)
        const url=JSON.stringify(projectChunkURL(env,out,part.path))
        // The loader's object is shared by namespace imports and by
        // repeated dynamic imports. Resolve it only after evaluation.
        const unwrap=part.live?'.then(function(m){return m.'+part.live+'})':''
        return callback('import('+url+')'+unwrap)
      }
      return callback('Promise.resolve().then('+callback(common(dep)?namespace(dep,node.nodeMode):load(dep))+')')
    }
    if(dep.loader==='copy' || dep.external && (format!=='esm' || optional)) return callback('require('+spec(dep)+')')
    if(dep.styleStub && !dep.styleNamespace) return callback(load(dep))
    if(dep.data || dep.classes || dep.styleNamespace) return callback(load(dep)+'.default')
    if(!dep.external && !common(dep)) {
      requireViews.add(dep)
      copyNeeded=true
      return callback(ids.get(dep)+'Require()')
    }
    return callback(load(dep))
  }
  function helpers() {
    if(viewNeeded) chunks.unshift(projectNamespaceRuntime(env,view))
    if(objectNeeded) chunks.unshift('var '+namespaceObject+'=Object;')
    if(format==='esm' && (dynamicBridges.size || needsRequire)) chunks.unshift(projectRequire(env,loader))
    if(dynamicBridges.size) {
      for(const code of dynamicBridges.values()) chunks.unshift(code)
      for(const name of dynamicLoaders) chunks.unshift(projectExternalEdit(env,'runtime '+name+' '+loader))
    }
    // Static ES module export names are enumerable by definition.
    // propertyIsEnumerable would read the live descriptor and trigger
    // the TDZ while a cyclic require is just installing forwarders.
    if(copyNeeded && legacy) {
      // Each callback owns its key, including in getters read after the loop.
      chunks.unshift('function '+copy+'(to,from,star,esm){if(from!=null)Object.getOwnPropertyNames(Object(from)).forEach(function(k){'+
        'if(star&&(k==="default"||k==="__esModule")||Object.prototype.hasOwnProperty.call(to,k))return;'+
        'Object.defineProperty(to,k,{enumerable:esm||Object.prototype.propertyIsEnumerable.call(from,k),get:function(){return from[k]}})});return to}')
    } else if(copyNeeded) chunks.unshift('function '+copy+'(to,from,star,esm){if(from!=null)for(const k of Object.getOwnPropertyNames(from)){'+
      'if(star&&(k==="default"||k==="__esModule")||Object.prototype.hasOwnProperty.call(to,k))continue;'+
      'Object.defineProperty(to,k,{enumerable:esm||Object.prototype.propertyIsEnumerable.call(from,k),get:()=>from[k]})}return to}')
    // Static imports must not capture a local variable called require.
    // Keep require() calls in user code separate, including retries.
    if(format!=='esm') for(const [dep,id] of external) {
      const cache=id+'c'
      chunks.push('var '+cache+';function '+id+'(){if(!'+cache+')'+cache+'={value:require('+spec(dep)+')};return '+cache+'.value}')
    }
    for(const text of namespaces.values()) chunks.push(text)
    for(const dep of requireViews) {
      const id=ids.get(dep)
      chunks.push('var '+id+'view;function '+id+'Require(){return '+id+'view||('+id+'view='+copy+
        '(Object.defineProperty({},"__esModule",{value:true}),'+load(dep)+',false'+(dep.esm && !dep.dynamicStar?',true':'')+'))}')
    }
  }

  for (const node of modules) {
    const id=ids.get(node),cache=id+'c',mod=id+'m'
    const params=[],args=[],props=[]
    // Put eval-visible bindings one scope outside the body. A local
    // lexical declaration can shadow either name without redeclaration.
    const evalScope=node.common && (node.importValues || node.wrapperConflict)
    if (node.common && !evalScope) {
      params.push('module','exports')
      args.push(mod,mod+'.exports')
    }
    for (const [name,binding] of node.imports) {
      if(!edges.has(binding.edge)) continue
      params.push(name)
      const value=ref(binding,node)
      args.push(node.importValues && !binding.injected?value:callback(value))
    }
    for (const edge of node.requests) if (edge.local && !edge.glob) {
      params.push(edge.local)
      args.push(thunk(edge,node))
    }
    for (const {request,matches} of node.indirect??[]) {
      if(!matches) {
        const name=dynamicBridge(node)
        dynamicLoaders.add(name)
        params.push(request.local)
        args.push(name+'Load')
        continue
      }
      const cases=matches.map(edge=>'case '+JSON.stringify(edge.path)+':return ('+thunk(edge,node)+')();').join(nl)
      const error='new Error("Module not found in bundle: "+path)'
      params.push(request.local)
      args.push('function(path){switch(path){'+cases+'}'+
        (request.kind==='dynamic-import'?'return Promise.reject('+error+')':'throw '+error)+'}')
    }
    for (const key of needed.get(node)) {
      const binding=node.exports.get(key)
      if (binding) {
        const value=binding.local??ref(binding,node)
        props.push(legacy?namespaceObject+'.defineProperty('+mod+'.exports,'+jsQuoted(key)+
          ',{enumerable:true,configurable:true,get:function(){return '+value+'}});':
          'get ['+jsQuoted(key)+'](){return '+value+'}')
      }
    }
    if(!compact) chunks.push(projectComment(node).trimEnd())
    // CommonJS namespace keys are captured at import time. The getters
    // read values live, but later additions cannot create new keys.
    const run=imports(node).map(e=>(e.bound && common(e.dep)?
      namespace(e.dep,node.nodeMode):load(e.dep))+';').join(nl)
    const stars=imports(node).filter(e=>e.star && (e.dep.common || e.dep.external || e.dep.dynamicStar))
    const dynamic=stars.map(e=>copy+'('+mod+'.exports,'+load(e.dep)+',true);').join(nl)
    if(dynamic) copyNeeded=true
    // Publish the namespace before the first statement. Re-entrant loads
    // then see getters for the partially initialized ES module.
    // A script loaded for its effects has its own directive prologue.
    // Do not insert a namespace setup or strict directive before it.
    const esm=!common(node)
    const inside=esm && !node.importValues
    const setup=legacy?mod+'.exports='+namespaceObject+'.create(null);'+props.join(''):
      mod+'.exports={__proto__:null,'+props.join(',')+'};'
    // Static namespace getters must already be non-configurable when a
    // cycle observes them. Runtime stars add their keys before sealing.
    // The CommonJS entry still needs its host marker after evaluation.
    const publish=node.esm && !(node===root && (format==='cjs' && !hostView || graph.live && dynamic))
    const exotic=publish && views.has(node) && !dynamic
    const seal=exotic?mod+'.exports='+view+'('+mod+'.exports);':
      publish?namespaceObject+'.freeze('+mod+'.exports);':''
    if(esm && exotic) viewNeeded=true
    if(esm && (legacy || publish && !exotic)) objectNeeded=true
    const initialize=esm?setup+(dynamic?'':seal)+(inside?run:'')+dynamic+(dynamic?seal:''):''
    // Cache a throw completion for ES modules, even if the thrown
    // value is undefined. CommonJS drops its partial exports on error.
    const failed=esm?'if('+cache+'.failed)throw '+cache+'.error;':''
    const onError=esm?cache+'={failed:true,error:error}':cache+'=void 0'
    const entryModule=node===root && hostModule?hostModule+'||':''
    // Name frames through property inference, without introducing an
    // __init or __require binding visible to the module. Split wrappers
    // must stay hoisted for re-entrant imports from other chunks.
    const named=!compact && !env.renamer?.identifiers && !split && !legacy && !env.omitRuntime && node!==root &&
      !node.data && !(env.frame.extra&4096) && o.charset!=='ascii'
    const frame=named?(esm?'__init':'__require'):''
    const key=named?jsQuoted(displayPath(node,'code')):''
    const wrapperHead=named?'var '+id+'={'+frame:'function '+id
    // A CommonJS bundle of external imports runs in the host script's
    // strictness mode, unless the entry requests strict mode explicitly.
    const externalEntry=esm && node===root && externalImports
    const strict=esm && (!externalEntry || ((node.config?.features??env.features)&33554432) ||
      projectPrologue(env.module,node.code).directives.some(strictDirective))
    // In a non-strict wrapper, .call(undefined) would expose globalThis.
    // An import-only CommonJS entry inherits the initial exports receiver.
    const receiver=externalEntry?'typeof exports==="object"&&exports!==null?exports:'+mod+'.exports':
      esm?'void 0':mod+'.exports'
    const before='var '+cache+';'+wrapperHead+'(){if('+cache+'){'+failed+'return '+cache+'.exports}'+nl+
      declare+mod+'='+cache+'='+entryModule+'{exports:{}'+(esm?',failed:false':'')+'};try{'+nl+(inside?'':run+nl)+
      (evalScope?'var module='+mod+',exports=module.exports;'+nl:'')+
      (named?'({['+key+']:':'(')+'function('+params.join(',')+'){'+(strict?'"use strict";':'')+initialize+nl
    const after=nl+(named?'}})['+key+']':'})')+'.call('+
      [receiver,...args].join(',')+');'+nl+
      'return '+mod+'.exports}catch(error){'+onError+';throw error}}'+(named?'}.'+frame+';':'')
    if(graph.lifted?.direct) {
      chunks.push({node,before:'',after:nl+before+after})
    } else if(graph.lifted) {
      const {header,body}=graph.lifted
      if(header) chunks.push(header)
      chunks.push({node:{...node,code:body},before,after})
    } else if(node.jsonMembers) {
      const code=projectJSONBindings(node,needed.get(node),declare)
      chunks.push({node:{...node,code},before,after})
    } else if(node.loader==='file') {
      const code=declare+'__rb_data='+JSON.stringify(projectAssetURL(env,node,out))+';'
      chunks.push({node:{...node,code},before,after})
    } else {
      const body=!split && node!==root?projectInjectedBody(env,node,needed.get(node)):node
      chunks.push({node:graph.cycles?.has(node)?projectCycleBody(env,body):body,before,after})
    }
  }
  helpers()
  if(host) chunks.unshift(host)
  const main=root?load(root):''
  if (format==='cjs') {
    if (!root.common && !root.exports.size && !root.dynamicStar) chunks.push(main+';')
    else {
      const value=hostView?copy+'(Object.create(null),'+main+',false,true)':main
      chunks.push(declare+p+'result='+value+';')
      if(!root.common && !root.exports.has('__esModule')) chunks.push('Object.defineProperty('+p+'result,"__esModule",{value:true});')
      const publish='if(typeof module!=="undefined")module.exports='+p+'result;else if(typeof exports!=="undefined")Object.assign(exports,'+p+'result);'
      chunks.push(hostModule?'if(!'+hostModule+'){'+publish+'}':publish)
    }
  } else if (format==='esm') {
    if (root?.common) chunks.push('export default '+main+';')
    else if(graph.bindings) {
      const exports=[...graph.bindings].map(([key,name])=>projectAlias(name,exportName(key)))
      chunks.push(main+';'+nl+'export{'+exports.join(',')+'};')
    } else if(root) {
      chunks.push(declare+p+'result='+main+';')
      if(graph.live) {
        // Only runtime stars still have an open getter table here. The
        // cached namespace must keep its writable data descriptors.
        const result=p+'result'
        chunks.push('if(Object.isExtensible('+result+')){if(typeof Symbol==="function"&&Symbol.toStringTag)'+
          'Object.defineProperty('+result+',Symbol.toStringTag,{value:"Module"});'+
          'Object.freeze('+result+')}export{'+result+' as '+graph.live+'};')
      }
      let i=0
      for (const name of needed.get(root)) {
        const local=p+'e'+i++
        const alias=exportName(name)
        chunks.push(declare+local+'='+p+'result['+jsQuoted(name)+'];export{'+local+' as '+alias+'};')
      }
    }
    if(split) {
      for(const [dep,names] of graph.imports) {
        const url=JSON.stringify(projectChunkURL(env,out,dep.path))
        chunks.unshift('import{'+[...names].join(',')+'}from '+url+';')
      }
      if(graph.symbols.size) chunks.push('export{'+[...graph.symbols].join(',')+'};')
    }
    for(const [dep,id] of external) chunks.unshift(dep.phase?projectPhaseImport(dep.phase,id,spec(dep)):'import * as '+id+' from '+spec(dep)+';')
  } else {
    chunks.unshift(prefix+wrapper)
    chunks.push('return '+main+'})();')
  }
  return projectJoin(env,split?graph:root,out,chunks,nl)+nl
}

function projectEnv(module,options,hooks,externalSettings,internal=false) {
  module=new BuildCompiler(module)
  const sys=projectSystem(options)
  let features
  const frame={}
  const config=rawConfig(options.tsconfigRaw,'Build')
  const bundle=options.bundle ?? !!options.files
  const format=options.format ?? (options.splitting?'esm':options.platform==='node'?'cjs':options.platform==='neutral'||options.files?'esm':'iife')
  const write=options.write ?? (!sys.virtual && !!(options.outfile || options.outdir))
  const files=[],result={errors:[],warnings:[],outputFiles:write?undefined:files}
  if(internal && (options.logLevel==='debug' || options.logLevel==='verbose'))
    Object.defineProperty(result,'debugMessages',{value:[]})
  if(options.metafile) result.metafile={inputs:{},outputs:{}}
  const legal=options.legalComments??(bundle && !internal?'eof':'inline')
  return {module,options,hooks,sys,legal,renamer:renameSettings(options,'Build'),annotations:annotationHeader(options,'Build'),definitions:defineHeader(options,'Build'),...projectPackages(sys,options,result,config,module,externalSettings,internal),bundle,format,write,result,files,state:{},graph:new Map(),loading:new Map(),labels:new Map(),globVisits:0,
    frame,get features(){return features??=compilerFeatures(options,'Build',config,frame)},jsx:jsxHeader(jsxConfig(options,config),'Build'),
    policy:logPolicy(options,'Build',frame),...minification(options)}
}

function projectEntries(env) {
  const {sys,options:o}=env
  const list=o.entryPoints??[]
  const entries=[]
  const inputs=Array.isArray(list)?list.map(x=>typeof x==='string'?{in:x}:x):Object.entries(list).map(([out,input])=>({in:input,out}))
  for (const entry of inputs) {
    if (!entry || typeof entry.in!=='string' || entry.out!==undefined && typeof entry.out!=='string') throw new Error('Invalid entry point')
    if(!entry.in.includes('*')) {
      entries.push(entry)
      continue
    }
    let raw=entry.in.replace(/\\/g,'/')
    if(!/^(\.{1,2})?\//.test(raw) && !sys.path?.isAbsolute(raw)) raw='./'+raw
    const parts=[],deep=[]
    let start=0
    for(const m of raw.matchAll(/\*+/g)){
      if(parts.length>=64) throw new Error('Entry pattern limit exceeded')
      parts.push(raw.slice(start,m.index))
      start=m.index+m[0].length
      const globstar=m[0]==='**' && raw[m.index-1]==='/'
      if(globstar && raw[start]==='/') {
        deep.push(2)
        start++
      } else deep.push(globstar && start===raw.length)
    }
    parts.push(raw.slice(start))
    const paths=projectPaths(env,sys.cwd,parts,deep)
    if(!paths?.length) throw new Error('The entry point pattern '+JSON.stringify(entry.in)+' did not match any files')
    if(paths.length>1 && entry.out!==undefined) throw new Error('Multiple input files cannot share an output path')
    for(const path of paths) entries.push({...entry,in:path})
  }
  if (o.stdin) {
    const stdin={...o.stdin}
    if (!stdin.resolveDir && o.files) stdin.resolveDir=sys.cwd
    const file=stdin.resolveDir && stdin.sourcefile
    entries.push({in:'stdin',ref:{stdin,namespace:file?'file':'',with:{},suffix:'',
      path:file?sys.absolute(stdin.sourcefile,sys.absolute(stdin.resolveDir)):stdin.sourcefile || '<stdin>'}})
  }
  if(entries.length>1 && !o.outdir) {
    // The in-memory pre-link printer can diagnose source errors before
    // selecting output paths. Public builds still validate before any I/O.
    const error=new Error('Must use "outdir" when there are multiple input files')
    if(!env.omitRuntime || !sys.virtual || o.readFile || env.hooks?.hasFileHooks) throw error
    env.outputError=error
  }
  return entries
}

// Sanitize names inferred from inputs. Explicit output stems are
// user-chosen and still go through the output root checks below.
function projectPortableName(name) {
  return name.replace(/[<>:"|?*\x00-\x1f]+/g,'_')
}

function projectPathFields(logical,ext) {
  const parts=logical.replace(/\\/g,'/').split('/').filter(x=>x&&x!=='.')
    .map(x=>x==='..'?'_.._':x)
  const emptyStem=logical==='' || logical.endsWith('/')
  const name=emptyStem?'':parts.pop()
  if(name===undefined || !name && !ext) throw new Error('Invalid output path')
  // [dir] begins with a separator even when it follows another placeholder.
  return {dir:'/'+parts.join('/'),name,ext:ext.slice(1)}
}

function projectPath(env,pattern,logical,ext,hash) {
  const {sys,options:o}=env
  const fields={...projectPathFields(logical,ext),hash}
  // Templates themselves are relative (validated in projectOptions).
  const file=(pattern.replace(/\[(dir|name|hash|ext)\]/g,(_,key)=>fields[key])+ext).replace(/^\/+/,'')
  const base=sys.absolute(o.outdir),dest=sys.absolute(file,base)
  if (!file || /^(?:\/|[a-z]:)/i.test(file) || file.split('/').includes('..') ||
      sys.path?.sep==='\\' && file.includes(':') || sys.relative(dest,base).startsWith('../')) throw new Error('Invalid output path')
  return dest
}

function projectBase(env,entries) {
  const {sys,options:o}=env
  if(o.outbase) return sys.absolute(o.outbase)
  let base
  for(const {entry,node} of entries) {
    if(entry.out!==undefined || node.namespace!=='file' || node.stdin) continue
    if(!base) base=sys.dirname(node.path)
    while(sys.relative(node.path,base).startsWith('../') && sys.dirname(base)!==base) base=sys.dirname(base)
  }
  return base??sys.cwd
}

function projectEntryName(env,entry,node,base) {
  if(entry.out!==undefined) {
    if(!entry.out || /[\\/]$|[\0-\x1f]/.test(entry.out)) throw new Error('Invalid output path')
    if(env.sys.path?.isAbsolute(entry.out) || entry.out.startsWith('/')) {
      const relative=env.sys.relative(entry.out,env.sys.absolute(env.options.outdir))
      if(!relative || relative==='..' || relative.startsWith('../')) throw new Error('Invalid output path')
      return relative
    }
    return entry.out
  }
  const input=node.namespace==='file' && !node.stdin ? env.sys.relative(node.path,base) : entry.in
  return projectPortableName(input.replace(/\\/g,'/').replace(/\.[^./]*$/,''))
}

// Hash extracted notices independently of the body so that changing
// just the license also invalidates a linked or external file's URL.
function noticeSignature(env,node) {
  if(env.legal==='none') return []
  if(node.notices?.size) return [env.legal,...node.notices]
  // Bundled sheets are printed only after the destination is known.
  if(node.css && env.bundle && /\/\*!|@license|@preserve/.test(node.source)) return [env.legal,node.source]
  return []
}

function projectSignature(env,node) {
  // Use logical labels instead of the absolute build directory. Bindings
  // have already been separated from the printed body by the parser.
  return [node.label,node.code,node.classCode,node.common,node.esm,node.loader,node.suffix,...noticeSignature(env,node),
    [...node.imports].map(([name,b])=>[name,b.key,b.edge.dep.label]),
    [...node.exports].map(([key,b])=>[key,b?.local,b?.key,b?.edge?.dep.label]),
    node.requests.map(e=>[e.kind,e.dep.label,e.with,e.local,e.star,e.dep.external,e.assert]),
    node.indirect?.map(({matches})=>matches?.map(e=>e.path))]
}

function projectContentHash(data) {
  return projectAssetHash(encoder.encode(JSON.stringify(data)))
}

// Match the linker's isolated chunk hash. String fields are UTF-8 with
// little-endian byte lengths, while xxHash's Sum writes big-endian bytes.
// Include the template before normalizing slashes for filesystem access.
function projectIsolatedHash(env,records,pattern,logical,ext,pieces,explicit=true) {
  const fields=projectPathFields(logical,ext)
  // Public options normalize templates with a leading "./". Internal
  // bundler options have already gone through template parsing.
  const template=(env.omitRuntime && explicit || pattern.startsWith('./')?'':'./')+pattern+ext
  const data=[]
  for(const {node,ranges} of records) for(let i=0;i<ranges.length;i+=2)
    data.push(node.namespace,node.namespace==='file'?node.label:node.path,ranges[i],ranges[i+1])
  for(const span of template.split('[hash]'))
    data.push(span.replace(/\[(dir|name|ext)\]/g,(_,key)=>fields[key]))
  if(env.options.publicPath) data.push(env.options.publicPath)
  // Slots are only substituted after hashing. For single spans the
  // exact wrapped bytes are already available and define the digest.
  if(pieces.length>1 && env.options.lineLimit) data.push('lineLimit='+env.options.lineLimit)
  for(const piece of pieces) data.push(piece)
  for(const node of new Set(records.map(item=>item.node)))
    for(const text of noticeSignature(env,node)) data.push(text)
  data.push('','','') // no source map prefix, mappings or suffix
  let size=0
  for(let i=0;i<data.length;i++) {
    size+=4
    if(typeof data[i]==='string') size+=(data[i]=encoder.encode(data[i])).length
  }
  const bytes=new Uint8Array(size),view=new DataView(bytes.buffer)
  let offset=0
  for(const field of data) {
    const number=typeof field==='number'
    view.setUint32(offset,number?field:field.length,true)
    offset+=4
    if(!number) {bytes.set(field,offset);offset+=field.length}
  }
  return projectDigest(bytes)
}

// Post-order each entry separately. A diamond contributes its dependency
// once and a dynamic back edge terminates without a hash fixed point.
function projectLinkedHash(root) {
  const order=[],seen=new Set(),stack=[{part:root}]
  while(stack.length) {
    const {part,done}=stack.pop()
    if(done) order.push(part)
    else if(!seen.has(part)) {
      seen.add(part)
      stack.push({part,done:true})
      for(let i=part.dependencies.length-1;i>=0;i--) stack.push({part:part.dependencies[i]})
    }
  }
  let size=order.length*8,offset=0
  for(const part of order) if(part.assetPaths)
    for(const path of part.assetPaths) size+=4+path.length
  const bytes=new Uint8Array(size),view=new DataView(bytes.buffer)
  for(const part of order) {
    if(part.assetPaths) for(const path of part.assetPaths) {
      view.setUint32(offset,path.length,true)
      bytes.set(path,offset+4)
      offset+=4+path.length
    }
    view.setBigUint64(offset,part.isolated)
    offset+=8
  }
  return projectAssetHash(bytes)
}

// esbuild 0.28.2, internal/runtime/runtime.go (MIT, see licenses/esbuild-MIT).
// The linker hashes the printed helper declarations and their source part
// indices. These bytes are filename metadata only and never run in a bundle.
const commonJSHashPrefix=`var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

`

// For a direct file re-export each imported module contributes one URL
// slot. Hash the surrounding code first, then link output-relative asset
// paths in evaluation order, independently of the sorted export names.
function projectFileEntryHash(env,node,graph,logical,ext) {
  const {options:o,format}=env
  if(format!=='esm' && format!=='cjs' || o.platform==='node' || o.sourcemap || o.splitting ||
      o.keepNames || o.charset==='ascii' || o.preserveFormatting || env.renamer.identifiers ||
      env.renamer.filter || env.compact || env.syntax || env.features || env.frame.extra ||
      !node.esm || node.common || node.code || node.hashbang || node.indirect || node.imports.size ||
      !node.requests.length || node.namespace!=='file' || node.stdin) return
  const exports=new Set(),assets=new Set()
  for(const binding of node.exports.values()) {
    if(binding?.key!=='default' || !binding.edge) return
    exports.add(binding.edge)
  }
  const records=[]
  if(format==='cjs') {
    records.push({node:{namespace:'',path:'<runtime>'},ranges:[3,4,5,6,7,8,10,11,29,31,33,34]})
    records.push({node,ranges:[0,1]})
  }
  for(const edge of node.requests) {
    const dep=edge.dep
    if(edge.kind!=='import-statement' || !exports.has(edge) || edge.local || edge.assert ||
        edge.attributeText || dep.namespace!=='file' || dep.loader!=='file' || !dep.asset ||
        assets.has(dep) || !graph.edges.has(edge)) return
    assets.add(dep)
    const i=assets.size
    // The last statement also owns the synthetic entry point part.
    records.push({node:dep,ranges:[1,3]},{node,ranges:[i,i+(i===node.requests.length?2:1)]})
  }
  const code=projectJS({...env,omitRuntime:true},node,'<stdout>',graph)
  const pieces=[],assetPaths=[]
  let offset=0
  for(const dep of assets) {
    const prefix=projectComment(dep)+'var '+projectDefaultName(env,dep)+' = '
    const literal=JSON.stringify(dep.value+(dep.suffix??''))
    const start=code.indexOf(prefix+literal+';\n',offset)
    if(start===-1) return
    const quote=start+prefix.length
    pieces.push(code.slice(offset,quote+1))
    // Query strings and fragments are printed after the URL slot.
    offset=quote+JSON.stringify(dep.value).length-1
    assetPaths.push(encoder.encode(dep.asset.name))
  }
  pieces.push(code.slice(offset))
  if(format==='cjs') pieces[0]=commonJSHashPrefix+pieces[0]
  // A leading file comment has a blank separator after the banner.
  if(o.banner?.js) pieces[0]=o.banner.js+(format==='esm'?'\n\n':'\n')+pieces[0]
  if(o.footer?.js) pieces[pieces.length-1]+=o.footer.js+'\n'
  const isolated=projectIsolatedHash(env,records,o.entryNames,logical,ext,pieces)
  return projectLinkedHash({isolated,dependencies:[],assetPaths})
}

function projectDestination(env,entry,node,base,graph) {
  const {options:o,sys}=env
  if(o.outfile) return sys.absolute(o.outfile)
  if(!o.outdir) return '<stdout>'
  if(node.loader==='copy'){
    const suffix=/\.[^./\\]+$/.exec(node.path)?.[0]??''
    return projectPath(env,o.entryNames??'[dir]/[name]',projectEntryName(env,entry,node,base),suffix,
      o.entryNames?.includes('[hash]')?projectAssetHash(node.asset.contents):'')
  }
  const ext=node.css?'.css':'.js'
  if(!env.bundle && !node.css && !node.data && !node.expression && !o.sourcemap &&
      !env.renamer.identifiers && o.entryNames?.includes('[hash]')) {
    const logical=projectEntryName(env,entry,node,base),suffix=o.outExtension?.[ext]??ext
    let body=node.code
    if(body && !body.endsWith('\n') && !o.preserveFormatting) body+='\n'
    const code=projectDecorate(wrapLines(env.module,body,o,false),o.banner?.js,o.footer?.js)
    // In pass-through mode the entire script is a single part followed by
    // the synthetic entry part. No statement-level tree shaking takes place.
    const isolated=projectIsolatedHash(env,[{node,ranges:code?[1,3]:[1,2]}],o.entryNames,logical,suffix,[code])
    return projectPath(env,o.entryNames,logical,suffix,projectLinkedHash({isolated,dependencies:[]}))
  }
  if(env.bundle && !node.css && o.entryNames?.includes('[hash]')) {
    const logical=projectEntryName(env,entry,node,base),suffix=o.outExtension?.[ext]??ext
    const hash=projectFileEntryHash(env,node,graph,logical,suffix)
    if(hash) return projectPath(env,o.entryNames,logical,suffix,hash)
  }
  const hash=o.entryNames?.includes('[hash]')?projectContentHash([graph.queue.map(n=>projectSignature(env,n)),
    ...(node.hashbang?[node.hashbang]:[]),
    o.banner,o.footer,o.format,o.publicPath,env.compact,o.outExtension,...o.lineLimit?[o.lineLimit]:[]]):''
  return projectPath(env,o.entryNames??'[dir]/[name]',projectEntryName(env,entry,node,base),o.outExtension?.[ext]??ext,hash)
}

function projectChunkURL(env,from,to) {
  const {options:o,sys}=env
  const relative=sys.relative(to,o.publicPath?sys.absolute(o.outdir):sys.dirname(from))
  const url=relative.split('/').map(part=>encodeURIComponent(part).replaceAll('%3D','=')).join('/')
  return o.publicPath ? o.publicPath.replace(/\/?$/,'/')+url : url.startsWith('../')?url:'./'+url
}

// Keep specialized chunk printers in priority order. The mixed printer
// handles host requires but cannot lower any target-specific syntax.
function projectLinkChunks(env,parts,owner,roots,entryRoots) {
  const {options:o}=env
  if(!o.sourcemap && !o.preserveFormatting && !o.keepNames && o.treeShaking!==false &&
      !env.renamer.identifiers && !env.renamer.filter && !env.syntax && !env.compact && o.charset!=='ascii') {
    if(!env.features && !env.frame.extra) {
      const mixed=projectMixedChunks(env,parts,owner,roots,entryRoots)
      if(mixed!=null) return mixed
    }
    if(!env.hostRequire && !(env.features&134217728) && !(env.frame.extra&4096)) {
      const linked=projectCommonJSChunks(env,parts,owner,roots,entryRoots) ??
        projectHybridChunks(env,parts,roots,entryRoots)
      if(linked!=null) return linked
    }
  }
  return projectBindingChunks(env,parts,owner,roots)
}

// Assign a CommonJS leaf to a single factory. A dynamic root either
// owns the factory or calls it through the same binding as a require.
// Leave graphs with wrapper cycles and mixed ESM exports to the linker.
function projectCommonJSChunks(env,parts,owner,roots,entryRoots) {
  const {options:o}=env
  const plans=new Map(),leaves=new Map(),names=new Set()
  let glob=false,bridge=false
  for(const part of parts) {
    const node=part.queue[0]
    if(part.queue.length>1 || !node && !part.root?.common) return
    const plan={...part,node,imports:new Map(),symbols:new Set(),expose:[],targets:[],records:[],body:''}
    plans.set(part,plan)
    if(!node) continue
    if(node.css || node.data || node.topLevelAwait || node.exports.size || node.injected ||
        node.importValues || node.wrapperConflict || node.code.includes('\0') || node.label.includes('\0') ||
        node.code.includes('\\u') || node.source?.startsWith('#!')) return
    if(node.common) {
      if(node.esm || node.requests.length || node.indirect || entryRoots.has(node)) return
      leaves.set(node,plan)
    } else {
      if(!entryRoots.has(node) || part.root!==node || node.indirect?.some(({request,matches})=>
          !matches?.length || request.phase || !['require-call','dynamic-import'].includes(request.kind))) return
      if(node.indirect?.length) glob=true
      for(const edge of node.requests) {
        if(!part.edges.has(edge) || !edge.dep.common || edge.dep.external || edge.phase || edge.assert ||
            Object.keys(edge.with??{}).length || !['import-statement','require-call','dynamic-import'].includes(edge.kind)) return
        if(edge.kind==='import-statement') {
          if(node.nodeMode || edge.star) return
          bridge=true
        } else if(!edge.local) return
      }
    }
    projectReserveNames(names,node.code)
    for(const key of node.imports.keys()) names.add(key)
  }
  if(!leaves.size || glob && (names.has('Error') || names.has('Promise'))) return
  const fresh=projectNameAllocator(names)
  const helper=fresh('__commonJS'),dispatch=fresh('__glob'),convert=fresh('__toESM')
  // Multiple independent factory chunks can share the runtime without
  // importing one another. A single factory can carry its own helpers.
  let runtime=leaves.values().next().value
  if(leaves.size>1 || glob && runtime.root) {
    const shared={root:null,queue:[],owner,roots,explicitTemplate:o.chunkNames!==undefined,name:'chunk',pattern:o.chunkNames??'[name]-[hash]',
      edges:runtime.edges,needed:runtime.needed,views:runtime.views,imports:new Map(),symbols:new Set(),
      dynamic:new Set(),targets:[],records:[],body:'',expose:[]}
    plans.set(shared,shared)
    runtime=shared
  }
  // Part numbers in the pinned unminified runtime participate in output
  // naming even in printer mode. Executable hashes also include the actual
  // Rattle helper bodies. Keep adjacent property utilities in one range.
  const utilities=bridge?[1,2,3,4,5,6,7,8,9,11]:[7,8]
  const ranges=[...utilities,...(glob?[22,23]:[]),27,28,...(bridge?[30,31,32,33]:[])]
  runtime.records.push({node:{namespace:'',path:'<runtime>'},ranges})
  if(!env.omitRuntime) {
    runtime.preamble=((glob?projectFactory(env,'dispatch '+dispatch):'')+
      projectFactory(env,'runtime '+helper)+(bridge?projectModuleBridge(env,convert,false):'')).trimEnd()
  }
  function use(part,other,name) {
    if(part!==other) {
      if(!part.imports.has(other)) part.imports.set(other,new Set())
      if(name) {
        part.imports.get(other).add(name)
        other.symbols.add(name)
      }
    }
    return name
  }
  for(const [node,part] of leaves) {
    part.loader=fresh('require_'+projectDefaultName(env,node).slice(0,-8))
    use(part,runtime,helper)
  }
  for(const part of plans.values()) {
    const {node,root}=part
    if(root?.common) {
      const factory=leaves.get(root)
      if(!factory) return
      part.tail='export default '+use(part,factory,factory.loader)+'();'
      if(factory!==runtime) use(part,runtime)
    }
    if(!node) continue
    const copy={...node}
    const records=projectRecords(env,copy,(roots.has(node)?'#entry ':'#chunk ')+'\n'+[...node.imports.keys()].join(' ')+'\n',false)
    const range=records.find(line=>line.startsWith('K '))
    if(!range) return
    const ranges=range.split(' ').slice(1).map(Number)
    if(node.common) {
      // The module namespace and the enclosing wrapper are both live.
      if(ranges.length!==2 || ranges[0]!==1) return
      part.records.push({node,ranges:[0,ranges[1]+1]})
      const result=projectFactory(env,helper+' '+part.loader+' '+jsQuoted(displayPath(node,'code'))+'\n'+copy.code)
      if(!result) return
      part.body=result.slice(1).trimEnd()
      continue
    }
    const edits=[],before=[],tables=new Map(),views=new Map()
    const request=edge=>{
      const target=leaves.get(edge.dep)
      if(edge.kind!=='dynamic-import') return use(part,target,target.loader)+'()'
      const index=part.targets.push({other:plans.get(roots.get(edge.dep))})-1
      return 'import("\0'+index+'\0")'
    }
    for(const edge of node.requests) {
      const factory=leaves.get(edge.dep)
      if(!factory) return
      if(edge.glob) {
        if(edge.kind==='require-call') use(part,factory,factory.loader)
      } else if(edge.kind==='import-statement') {
        if(!views.has(edge.dep)) {
          const local=fresh('import_'+projectDefaultName(env,edge.dep).slice(0,-8))
          views.set(edge.dep,local)
          before.push('var '+local+' = '+use(part,runtime,convert)+'('+request(edge)+');')
        }
      } else edits.push('call '+edge.local+' '+request(edge))
    }
    for(const [name,{key,edge,injected}] of node.imports) {
      const view=views.get(edge.dep)
      if(injected || key===null || !view) return
      const field=/^[$A-Z_a-z][$\w]*$/.test(key)?'.'+key:'['+jsQuoted(key)+']'
      edits.push('read '+name+' '+view+field)
    }
    const blocks=[]
    for(const {request:pattern,matches} of node.indirect??[]) {
      let name=tables.get(matches)
      if(!name) {
        const later=pattern.kind==='dynamic-import'
        const path=projectGlobPattern(pattern.segments)
        const words=path.match(/[a-zA-Z0-9]+/g)
        name=fresh((later?'globImport':'globRequire')+(words?'_'+words.join('_'):''))
        tables.set(matches,name)
        const title=(later?'import':'require')+'('+jsQuoted(path)+') in '+projectComment(node).slice(3).trimEnd()
        const rows=matches.map(e=>'  '+jsQuoted(e.path)+': () => '+request(e))
        const mode=later && !env.omitRuntime?', true':''
        blocks.push('// '+title+'\nvar '+name+' = '+use(part,runtime,dispatch)+'({\n'+rows.join(',\n')+'\n}'+mode+');')
        part.records.push({node:{namespace:'file',label:title},ranges:[matches.length,matches.length+1]})
      }
      edits.push('alias '+pattern.local+' '+name)
    }
    if(blocks.length) part.preamble=blocks.join('\n\n')
    if(!edits.length) return
    const input=edits.join('\n')+'\n\n'+copy.code
    if(encoder.encode(input).length>maxInput) return
    const linked=projectExternalEdit(env,input)
    if(!linked) return
    const result=projectFactory(env,'entry\n'+linked.slice(1))
    if(!result) return
    part.body=[...before,result.slice(result.indexOf('\n')+1).trimEnd()].join('\n')
    // Live static imports start the entry range. Each interned table
    // contributes a synthetic import ahead of the entry statements.
    if(views.size) ranges[0]=1
    part.records.push({node,ranges:ranges.map(i=>i+tables.size)})
  }
  for(const part of plans.values()) if(!part.root) {
    part.expose=[dispatch,helper,convert,part.loader].filter(key=>part.symbols.has(key))
  }
  return projectFinishChunks(env,plans,roots,o.outExtension?.['.js']??'.js')
}

// Native live bindings keep the entry exports connected to the defining
// modules, including when several roots re-export each other. If merging
// scopes would expose a local or reorder effects, try separate ES modules.
function projectBindingChunks(env,parts,owner,roots) {
  const {options:o}=env
  if(env.hostRequire || o.sourcemap || o.preserveFormatting || o.treeShaking===false ||
      env.renamer.filter) return
  // A private entry with only asset imports does not need a shared
  // loader. Keep its real output path until asset names are finalized.
  // Other components still use the normal binding and hash passes.
  const referenced=new Set()
  for(const part of parts) for(const target of part.links??[]) referenced.add(target)
  const independent=new Map()
  for(const part of parts) {
    const root=part.root
    if(!root?.esm || root.common || !part.links || part.links.size || referenced.has(part) ||
        part.pattern.includes('[hash]') || !root.requests.length ||
        !root.requests.every(e=>e.kind==='import-statement' && e.dep.asset) ||
        !part.queue.every(n=>n===root || n.asset)) continue
    const path=projectPath(env,part.pattern,part.name,o.outExtension?.['.js']??'.js','')
    independent.set(root,{...part,path,owner:undefined})
  }
  if(independent.size) {
    const remaining=parts.filter(part=>!independent.has(part.root))
    const otherRoots=new Map([...roots].filter(([node])=>!independent.has(node)))
    const linked=remaining.length?projectBindingChunks(env,remaining,owner,otherRoots):[]
    if(!linked) return
    const combined=[...independent.values(),...linked]
    const byRoot=new Map(combined.map(part=>[part.root,part]))
    // Restore the original entry bit positions, including dynamic roots.
    return projectSortChunks(new Map(combined.map(p=>[p,p])),
      new Map([...roots.keys()].map(node=>[node,byRoot.get(node)])))
  }
  const names=new Map()
  for(const part of parts) for(const node of part.queue) {
    if(node.css || node.data || node.common || !node.origins || node.importValues ||
        node.indirect || node.injected || node.topLevelAwait || node.code.includes('\0') ||
        node.label.includes('\0') || node.requests.some(e=>e.dep.external || e.dep.loader==='copy' ||
          e.assert || Object.keys(e.with??{}).length || !['import-statement','dynamic-import'].includes(e.kind))) return
    if(node.generatedDefault) {
      if(o.keepNames) return
      names.set(node,projectDefaultName(env,node))
    }
  }
  const grouped=parts.some(part=>part.queue.length>1)
  const linked=projectLinkBindings(env,parts,owner,roots,names,grouped,false)
  if(linked || !grouped) return linked

  // A private group must keep its entry path. Shared groups can only
  // split when their filenames distinguish the additional chunks.
  // Otherwise the wrapper linker can keep the original group together.
  if(parts.some(part=>part.queue.length>1 && (part.root || !part.pattern.includes('[hash]')))) return

  // Separate files keep lexical declarations and their TDZ intact. The
  // original entry still owns its path and any dynamic import targeting it.
  const split=[],separate=new Map(owner)
  for(const part of parts) {
    if(part.queue.length<=1) split.push(part)
    else for(const node of part.queue) {
      const single={...part,queue:[node]}
      split.push(single)
      separate.set(node,single)
    }
  }
  return projectLinkBindings(env,split,separate,roots,names,false,true)
}

// Stable source indices follow dependencies before importers. A back edge
// ends the walk without allocating a duplicate symbol for a star export.
function projectSourceOrder(roots,edges) {
  const seen=new Set(),order=new Map()
  for(const root of roots.keys()) {
    const stack=[root]
    while(stack.length) {
      const node=stack[stack.length-1]
      if(seen.has(node)) {
        stack.pop()
        if(!order.has(node)) order.set(node,order.size)
        continue
      }
      seen.add(node)
      for(let i=node.requests.length-1;i>=0;i--) {
        const edge=node.requests[i]
        if(edges.has(edge) && edge.kind==='import-statement' && !seen.has(edge.dep)) stack.push(edge.dep)
      }
    }
  }
  return order
}

function projectLinkBindings(env,parts,owner,roots,names,grouped,separate) {
  const plans=new Map()
  const order=grouped?projectSourceOrder(roots,parts[0].edges):undefined
  for(const part of parts) {
    plans.set(part,{...part,node:part.queue[0],owner,roots,live:undefined,imports:new Map(),symbols:new Set(),
      expose:[],targets:[],assigned:new Map(),locals:new Map(),units:[],dynamic:new Set()})
  }
  function symbol(node,name) {
    return node.generatedDefault===name?names.get(node):name
  }
  for(const part of plans.values()) {
    const {root,imports,assigned,units:records}=part
    // Part zero represents the module namespace. Reserve it only when
    // the object escapes, even if the source consists solely of a marker.
    const views=new Map()
    function vacant(node) {
      return !root && node.esm && !node.requests.length && !node.exports.size &&
        !node.dynamicStar && !roots.has(node) && plans.get(owner.get(node))===part &&
        (!node.code.trim() || node.code.trim()==='import.meta;')
    }
    function dependency(dep) {
      const other=plans.get(owner.get(dep))
      if(other && other!==part && !imports.has(other)) imports.set(other,new Set())
      return other
    }
    function read(origin) {
      if(!origin?.name) return
      const other=dependency(origin.node)
      if(!other) return
      const name=symbol(origin.node,origin.name)
      if(assigned.has(name) && assigned.get(name)!==origin.node) return
      assigned.set(name,origin.node)
      if(other!==part) {
        imports.get(other).add(name)
        other.symbols.add(name)
      }
      return name
    }
    if(root && !part.queue.includes(root) && !dependency(root)) return
    for(const node of part.queue) {
      const aliases=separate?['^']:[]
      if(part.ownURL) aliases.push(':self')
      const targetOffset=part.targets.length
      for(const edge of node.requests) {
        if(!part.edges.has(edge)) continue
        if(edge.kind==='import-statement') {
          if(!dependency(edge.dep)) return
        } else {
          const other=roots.get(edge.dep)
          if(!edge.local || !other) return
          if(!part.ownURL) {
            part.dynamic.add(other)
            part.targets.push({local:edge.local,other:plans.get(other)})
          }
          aliases.push('?'+edge.local)
        }
      }
      const keep=new Set()
      for(const key of part.needed.get(node)) {
        const origin=node.origins.get(key)
        if(origin?.node===node) keep.add(origin.name)
      }
      const header=(roots.has(node)?'#entry ':'#chunk ')+[...keep].join(' ')+'\n'+[...node.imports.keys()].join(' ')+'\n'
      const copy={...node}
      const lines=projectRecords(env,copy,header,false)
      const range=lines.find(line=>line==='K' || line.startsWith('K '))
      if(!range) return
      const ranges=range.split(' ').slice(1).map(Number)
      const used=new Set(lines.filter(line=>line.startsWith('U ')).map(line=>line.slice(2)))
      for(const name of keep) if(name!==node.generatedDefault || roots.has(node) || node.requests.length)
        aliases.push('!'+symbol(node,name))
      if(node.generatedDefault) aliases.push('~'+node.generatedDefault+'='+names.get(node))
      if(vacant(node)) {
        copy.code=''
        ranges.length=0
      }
      const locals=new Map(),projections=new Map()
      for(const [local,{edge,key,injected}] of node.imports) {
        if(injected) return
        if(!used.has(local)) continue
        if(key===null) {
          if(!vacant(edge.dep)) return
          projections.set(local,false)
          continue
        }
        const name=read(edge.dep.origins.get(key))
        if(!name) return
        locals.set(local,name)
        aliases.push(local+'='+name)
      }
      if(projections.size) {
        const edits=[]
        const projected=projectStaticProperties(env,node,copy.code,projections,edits)
        if(!projected) return
        copy.code=projected.code
        if(edits.length) {
          const input=edits.join('\n')+'\n\n'+copy.code
          if(encoder.encode(input).length>maxInput) return
          const linked=projectExternalEdit(env,input)
          if(!linked) return
          copy.code=linked.slice(1)
        }
        for(const local of projected.captured) {
          const dep=node.imports.get(local).edge.dep
          const name=projectDefaultName(env,dep).slice(0,-8)+'_exports'
          if(assigned.has(name) && assigned.get(name)!==dep) return
          assigned.set(name,dep)
          views.set(dep,name)
          locals.set(local,name)
          aliases.push(local+'='+name)
        }
      }
      const input=encoder.encode('w'+aliases.join(' ')+'\n'+copy.code)
      if(input.length>maxInput) return
      const result=run(env.module,input)
      if(!result) return
      const first=result.indexOf('\n'),second=result.indexOf('\n',first+1),third=result.indexOf('\n',second+1)
      if(first<0 || second<0 || third<0 || result[0]!=='D' || result[first+1]!=='R' || result[second+1]!=='F') return
      const declarations=result.slice(0,first).split(' ').slice(1)
      const references=result.slice(first+1,second).split(' ').slice(1)
      const context=result.slice(second+2,third)
      if(!node.esm && (!context.includes('P') || context.includes('T'))) return
      if(grouped && !root && !context.includes('D')) return
      if(grouped && root && part.queue.length>1 && node.requests.some(edge=>
          edge.kind==='import-statement' && part.edges.has(edge) &&
          (owner.get(edge.dep)!==owner.get(node) || order.get(edge.dep)>=order.get(node)))) return
      for(const name of declarations) {
        const previous=part.locals.get(name)
        if(previous && previous!==node) return
        part.locals.set(name,node)
      }
      for(const key of keep) if(!declarations.includes(symbol(node,key))) return
      // The native linker numbers path slots within each source. Convert
      // to chunk slots before dependency ordering moves the units.
      let body=result.slice(third+1).trim()
      if(targetOffset) body=body.replace(/\0(\d+)\0/g,(_,i)=>'\0'+(targetOffset+Number(i))+'\0')
      records.push({node,ranges,references,locals,declarations,body})
    }
    if(views.size) {
      if(env.renamer.identifiers) return
      const helper='__namespace'
      if(!env.omitRuntime) {
        for(const item of records)
          if([helper,'Object','Symbol','Proxy','Reflect'].some(k=>item.declarations.includes(k) ||
              assigned.has(k) || k===helper && item.references.includes(k))) return
        part.preamble=projectNamespaceRuntime(env,helper)
      }
      for(const record of records) if(views.has(record.node)) {
        const name=views.get(record.node)
        record.body='var '+name+(env.compact?'=':' = ')+(env.omitRuntime?'{}':helper+'({})')+';'
        record.ranges.push(0,1)
        record.declarations.push(name)
        part.locals.set(name,record.node)
      }
    }
    if(root) for(const key of [...part.needed.get(root)].sort()) {
      const name=read(root.origins.get(key))
      if(!name) return
      part.expose.push([name,exportName(key)])
    }
    // A bare read in one file must never resolve to a declaration
    // introduced by a sibling, including private and imported bindings.
    for(const [name,node] of assigned) if(part.locals.has(name) && part.locals.get(name)!==node) return
    for(const {node,references,locals} of records) for(const name of references) {
      const source=part.locals.get(name)??assigned.get(name)
      if(source && source!==node && locals.get(name)!==name) return
    }
  }
  for(const part of plans.values()) {
    const {root,units:records,symbols}=part
    if(records.length>1) records.sort((a,b)=>order.get(a.node)-order.get(b.node))
    if(!root) {
      part.expose=[...new Set(records.flatMap(r=>r.declarations).filter(name=>symbols.has(name)))]
      if(part.expose.length!==symbols.size) return
      if(env.renamer.identifiers) {
        part.short=new Map(part.expose.map((name,i)=>[name,projectShortName(i)]))
        part.symbols=new Set(part.short.values())
      }
      part.expose=part.expose.map(name=>[name,part.short?.get(name)??name])
    }
    // Independent declarations in a component of entry points print
    // in input order. Symbol allocation still uses stable source order.
    if(records.length>1 && records.every(r=>roots.has(r.node)))
      records.sort((a,b)=>part.queue.indexOf(a.node)-part.queue.indexOf(b.node))
    if(records.length===1) part.body=records[0].body
    if(env.renamer.identifiers && !projectRenameChunk(env,part)) return
    part.expose=part.expose.map(([name,key])=>projectAlias(part.renamed?.get(name)??name,key))
  }
  if(grouped) {
    // Entry imports include indirect chunks. All shared initializers have
    // been checked above, so these imports cannot reorder user effects.
    const sorted=projectSortChunks(plans,roots)
    const index=new Map(sorted.map((part,i)=>[part,i]))
    for(const part of plans.values()) {
      if(part.root) for(const dep of part.imports.keys())
        for(const nested of dep.imports.keys()) if(nested!==part && !part.imports.has(nested)) part.imports.set(nested,new Set())
      part.imports=new Map([...part.imports].sort(([a],[b])=>index.get(a)-index.get(b)))
    }
  }
  return projectFinishChunks(env,plans,roots,env.options.outExtension?.['.js']??'.js')
}

function projectAlias(local,key) {
  return local===key?local:local+' as '+key
}

// Public export names, compact inter-chunk aliases and local identifiers
// occupy separate namespaces. Choose local names before hashing any files.
function projectRenameChunk(env,part) {
  part.renamed=new Map()
  if(!part.units.some(unit=>unit.body)) return true
  const names=[...new Set([...part.locals.keys(),...part.assigned.keys()])]
  if(!names.length) return true
  const sources=part.units.map(r=>r.node.source)
  const mask=128|64|1|(env.compact?2:0)
  const header=mask+' '+sources.map(s=>encoder.encode(s).length).join(',')+' '+names.join(',')
  // The rename pass changes identifier spans only. Preserve a boundary
  // outside those spans to recover individual byte counts and comments.
  const boundary='\n/*\0*/\n'
  const body=part.units.map(r=>r.body).join(boundary)
  const input=sources.join('')+body
  if(encoder.encode(header+'\n'+input).length>=maxInput) return false
  const result=renameRun(env.module,header,input)
  const end=result.indexOf('\n')
  if(end===-1) return false
  for(const item of result.slice(0,end).split(' ')) if(item) {
    const [key,value]=item.split('=')
    part.renamed.set(key,value)
  }
  const units=result.slice(end+1).split(boundary)
  if(units.length!==part.units.length) return false
  for(const [i,unit] of part.units.entries()) unit.body=units[i]
  if(units.length===1) part.body=units[0]
  return true
}

// Use path slots only in generated syntax. Keep static import order and
// sort specifiers within each import. Shared exports use declaration order.
function projectFinishChunks(env,plans,roots,ext) {
  const {compact,options:o}=env
  const nl=compact?'':'\n'
  for(const part of plans.values()) {
    const head=[],{node,root,targets}=part
    for(const [dep,keys] of part.imports) {
      const path='"\0'+targets.length+'\0"'
      targets.push({other:dep})
      const sorted=[...keys].map(name=>projectAlias(dep.short?.get(name)??name,part.renamed?.get(name)??name)).sort()
      head.push(!keys.size?'import'+(compact?'':' ')+path+';':compact?
        'import{'+sorted.join(',')+'}from'+path+';':'import {\n  '+sorted.join(',\n  ')+'\n} from '+path+';')
    }
    let code=head.join(nl)
    if(part.preamble) code+=(code?nl+nl:'')+part.preamble
    if(part.units?.length>1) {
      for(const unit of part.units) if(unit.body)
        code+=(code?nl+nl:'')+(compact?'':projectComment(unit.node))+unit.body
    } else if(part.body) code+=(code?nl+nl:'')+(compact?'':projectComment(node))+part.body
    if(part.tail) code+=(code?nl:'')+part.tail
    if(part.expose.length) code+=(code?root?nl:nl+nl:'')+(compact?
      'export{'+part.expose.join(',')+'};':'export {\n  '+part.expose.join(',\n  ')+'\n};')
    if(code) code+='\n'
    part.code=code
    // A single entry using import.meta.url has no chunk path slots.
    // It can be written to stdout without an output directory.
    if(part.ownURL) {
      if(targets.length) return
      continue
    }
    const pieces=code.split(/\0\d+\0/)
    if(pieces.length!==targets.length+1) return
    if(!targets.length && part.pattern.includes('[hash]'))
      pieces[0]=wrapLines(env.module,code,o,false)
    pieces[0]=(root?.hashbang??'')+(o.banner?.js?o.banner.js+'\n':'')+pieces[0]
    if(o.footer?.js) pieces[pieces.length-1]+=o.footer.js+'\n'
    let records=part.records??part.units
    if(part.styleImports?.size) {
      const visited=new Set()
      // A CSS import contributes the one synthetic JS stub part to
      // the source ranges, independently of the stylesheet contents.
      records=records.flatMap(record=>{
        const items=[]
        for(const edge of record.node.requests) if(part.styleImports.has(edge) && !visited.has(edge.dep)) {
          visited.add(edge.dep)
          items.push({node:edge.dep,ranges:[1,2]})
        }
        return [...items,record]
      })
    }
    part.isolated=projectIsolatedHash(env,records,part.pattern,part.name,ext,pieces,!!part.explicitTemplate)
    // CommonJS request records include dynamic roots before the static
    // imports generated during linking.
    const deps=part.records?[...part.dynamic,...part.imports.keys()]:[...part.imports.keys(),...part.dynamic]
    part.dependencies=[...new Set(deps.map(dep=>plans.get(dep)??dep))]
  }
  for(const part of plans.values()) {
    if(part.ownURL) continue
    const hash=part.pattern.includes('[hash]')?projectLinkedHash(part):''
    part.path=projectPath(env,part.pattern,part.name,ext,hash)
  }
  for(const part of plans.values()) {
    const render=text=>text.replace(/\0(\d+)\0/g,(_,i)=>
      jsQuoted(projectChunkURL(env,part.path,part.targets[i].other.path)).slice(1,-1))
    part.linked=render(part.code)
    part.bodyBytes=part.body?encoder.encode(render(part.body)+'\n').length:0
    if(part.units?.length>1) {
      // Imports and executable statements may be separated by inlined
      // dependencies. Count every fragment of a source exactly once.
      part.sizes=new Map()
      for(const {node,body} of part.units) {
        const size=body?encoder.encode(render(body)+'\n').length:0
        part.sizes.set(node,(part.sizes.get(node)??0)+size)
      }
    }
    part.dynamic=new Set([...part.dynamic].map(dep=>plans.get(dep)))
  }
  return projectSortChunks(plans,roots)
}

function projectSortChunks(plans,roots) {
  // Compare the entry bit sets byte by byte. When two independent groups
  // of entries each share a module, the first shared output can precede
  // later entries. A lazy edge starts another root instead of adding a bit.
  const sorted=[...plans.values()]
  for(const part of sorted) part.bits=new Uint8Array(Math.ceil(roots.size/8))
  let index=0
  for(const entry of roots.values()) {
    const reachable=new Set([plans.get(entry)])
    for(const part of reachable) {
      part.bits[index>>3]|=1<<(index&7)
      for(const dep of part.imports.keys()) reachable.add(dep)
    }
    index++
  }
  return sorted.sort((a,b)=>{
    for(let i=0;i<a.bits.length;i++) if(a.bits[i]!==b.bits[i]) return a.bits[i]-b.bits[i]
    return 0
  })
}

// Scope analysis owns reference checks, TDZ barriers and the division
// between declarations and executable statements. Both split linkers
// must retain lexical declarations if that analysis declines to lift.
function projectSplitScope(env,code,exposed=[],shared=false) {
  const input=encoder.encode((shared?'w:shared ':'w')+exposed.map(name=>'!'+name).join(' ')+'\n'+code)
  if(input.length>maxInput) return
  const [decls,,flags,...lines]=run(env.module,input).split('\n')
  if(!decls.startsWith('D ') || !flags?.startsWith('F') || /S|T/.test(flags)) return
  const names=new Set(decls.split(' ').slice(1))
  return {names,pure:flags.includes('D'),code:lines.join('\n')}
}

function projectSplitInitializer(env,{code}) {
  const input=encoder.encode('w#initialize\n'+code)
  if(input.length>maxInput) return
  const plan=run(env.module,input)
  if(!plan) return
  const [,vars,hoisted,...rest]=plan.split('\n')
  const slots=vars?vars.split(' '):[]
  return {slots,hoisted:JSON.parse(hoisted),body:rest.join('\n')}
}

// A single independent ESM entry can be required by any number of other
// entries. The shared chunk owns the native declarations and the one-shot
// initializer. Importing it from a reader must not run the module body.
function projectHybridChunks(env,parts,roots,entryRoots) {
  const {options:o}=env
  if(roots.size!==entryRoots.size) return
  const shared=parts.filter(part=>!part.root)
  if(shared.length!==1 || shared[0].queue.length!==1 || parts.length<3) return
  const leaf=shared[0].queue[0],facade=roots.get(leaf)
  if(!facade || facade.queue.length || !projectDirectESM(leaf,facade.needed)) return
  const plans=new Map(),reserved=new Set()
  for(const part of parts) {
    const node=part.queue[0]
    const plan={...part,node,imports:new Map(),symbols:new Set(),expose:[],targets:[],records:[]}
    plans.set(part,plan)
    if(part===facade) continue
    if(part.queue.length!==1 || node!==leaf && part.root!==node || !node.esm || node.common || node.css ||
        node.data || node.imports.size || node.injected || node.indirect || node.importValues || node.hostRequire ||
        node.wrapperConflict || node.source?.startsWith('#!') || node.code.includes('\0') || node.label.includes('\0')) return
    if(node!==leaf && (!node.requests.length || node.requests.some(edge=>!part.edges.has(edge) ||
        edge.dep!==leaf || edge.kind!=='require-call' || !edge.local || edge.glob || edge.phase || edge.assert ||
        Object.keys(edge.with??{}).length))) return
    const locals=new Set()
    for(const key of [...part.needed.get(node)].sort()) {
      const local=node.exports.get(key)?.local
      if(!local) return
      locals.add(local)
      plan.expose.push(projectAlias(local,exportName(key)))
    }
    const copy={...node}
    const lines=projectRecords(env,copy,'#entry '+[...locals].join(' ')+'\n\n',false)
    const record=lines.find(line=>line.startsWith('K '))
    if(!record) return
    const ranges=record.split(' ').slice(1).map(Number)
    // A wrapped source includes its namespace, body and initializer.
    plan.records.push({node,ranges:node===leaf?[0,ranges.at(-1)+1]:ranges})
    // A callback inside a producer initializer can re-enter require.
    // Keep the TDZ of every visible binding across such a call.
    const scope=projectSplitScope(env,copy.code,env.omitRuntime && node!==leaf?[]:[...locals],node===leaf)
    if(!scope || [...locals].some(name=>!scope.names.has(name))) return
    plan.scope=scope
    plan.locals=locals
    projectReserveNames(reserved,copy.code)
  }
  const fresh=projectNameAllocator(reserved)
  const chunk=plans.get(shared[0]),entry=plans.get(facade)
  const lifted=projectSplitInitializer(env,chunk.scope)
  if(!lifted) return
  const base=projectDefaultName(env,leaf).slice(0,-8)
  const init=fresh('init_'+base),table=fresh(base+'_exports')
  const initialize=fresh('__esm'),register=fresh('__export'),convert=fresh('__toCommonJS')
  // Part indices of the pinned unminified runtime. The property
  // utilities, ESM initializer, export table and CommonJS conversion
  // participate in the hash even before runtime helper linking.
  chunk.records.unshift({node:{namespace:'',path:'<runtime>'},ranges:[3,4,5,6,7,8,10,11,25,26,29,31,33,34]})
  const getters=[]
  for(const key of [...facade.needed.get(leaf)].sort()) {
    if(key==='__esModule') return
    getters.push('  '+(key==='__proto__'?'["__proto__"]':exportName(key))+': () => '+leaf.exports.get(key).local)
  }
  let code='var '+table+' = {};\n'+register+'('+table+', {\n'+getters.join(',\n')+'\n});\n'+lifted.hoisted
  if(lifted.slots.length) code+='var '+lifted.slots.join(', ')+';\n'
  code+='var '+init+' = '+initialize+'({\n  '+jsQuoted(displayPath(leaf,'code'))+'() {\n'
  const statements=lifted.body.trim()
  if(statements) code+=statements.split('\n').map(line=>line?'    '+line:line).join('\n')+'\n'
  code+='  }\n});'
  const locals=[...chunk.scope.names].filter(name=>chunk.locals.has(name))
  entry.imports.set(chunk,new Set([...locals,init]))
  entry.tail=init+'();'
  entry.expose=chunk.expose
  let request='('+init+'(), '+convert+'('+table+'))'
  let imports=[convert,table,init]
  chunk.expose=[convert,...locals,table,init]
  if(!env.omitRuntime) {
    chunk.preamble=projectExternalEdit(env,'esm '+initialize+' ')+'\n'+projectNamespaceRuntime(env,'',register)+
      '\n'+projectFactory(env,'isolated '+convert+' ')
    // Cache the converted view here, not in each importing chunk.
    // A throw from initialization must precede every cache lookup.
    const cache=fresh(base+'_view'),require=fresh('require_'+base)
    code+='\nvar '+cache+';\nfunction '+require+'() {\n  '+init+'();\n  return '+cache+' || ('+
      cache+' = '+convert+'('+table+'));\n}'
    request=require+'()'
    imports=[require]
    chunk.expose=[...locals,init,require]
  }
  chunk.body=code
  chunk.symbols=new Set(chunk.expose)
  for(const plan of plans.values()) if(plan!==chunk && plan!==entry) {
    plan.imports.set(chunk,new Set(imports))
    const edits=plan.node.requests.map(edge=>'call '+edge.local+' '+request)
    const input=edits.join('\n')+'\n\n'+plan.scope.code
    if(encoder.encode(input).length>maxInput) return
    const linked=projectExternalEdit(env,input)
    if(!linked) return
    plan.body=linked.slice(1).trimEnd()
  }
  return projectFinishChunks(env,plans,roots,o.outExtension?.['.js']??'.js')
}

// A require of another entry can place its ESM body in a shared
// loader. Import its declarations into the entry facade instead of
// copying the getter values once. Only lift an isolated leaf whose
// declarations the native scope analysis can separate from evaluation.
function projectSharedESM(env,entry,owner) {
  const node=entry.root
  if(entry.queue.length || !owner || owner.root || owner.queue.length!==1 ||
      !entry.imports.has(owner) || !projectDirectESM(node,entry.needed) ||
      node.injected || node.importValues || node.hostRequire || node.wrapperConflict ||
      env.options.preserveFormatting) return
  const exposed=[...entry.needed.get(node)].map(key=>node.exports.get(key).local)
  const scope=projectSplitScope(env,node.code,exposed,true)
  if(!scope) return
  const {names}=scope
  // The loader and namespace helpers use these intrinsic bindings.
  if([...names].some(name=>name.startsWith(entry.prefix) || ['Object','Proxy','Symbol','Reflect'].includes(name))) return
  const bindings=new Map()
  for(const key of entry.needed.get(node)) {
    const local=node.exports.get(key).local
    if(!names.has(local)) return
    bindings.set(key,local)
  }
  let lifted={direct:true}
  // D means only function declarations and primitive or empty initializers.
  // Otherwise leave all effects inside the existing once-only loader,
  // including errors cached for later require and import calls.
  if(!scope.pure) {
    if(env.options.sourcemap) return
    const plan=projectSplitInitializer(env,scope)
    if(!plan) return
    const {slots,hoisted,body}=plan
    const header=hoisted+(slots.length?'var '+slots.join(',')+';':'')
    lifted={header,body}
  }
  owner.lifted=lifted
  entry.bindings=bindings
  for(const local of bindings.values()) {
    owner.symbols.add(local)
    entry.imports.get(owner).add(local)
  }
}

// A side-effect-only relay has no bindings or body. Its dynamic entry
// still needs its own namespace, but an awaited leaf can be shared by all
// the entry facades that reach it. Leave cycles and observable intermediate
// modules to the one-file-per-module linker below.
function projectAsyncFacades(env,nodes,groups,roots,entryRoots,chunk,edges) {
  const {options:o}=env
  if(o.sourcemap || o.metafile || o.preserveFormatting || o.treeShaking===false || o.banner?.js || o.footer?.js ||
      env.syntax || env.compact || env.renamer.identifiers || env.renamer.filter ||
      o.chunkNames!==undefined && !o.chunkNames.includes('[hash]')) return
  const partition=groups.map(row=>row.split(' ').map(Number))
  if(partition.every(([,root])=>root)) return
  const next=new Map()
  for(const node of nodes) {
    if(!node.esm || node.exports.size || node.imports.size || node.dynamicStar || node.hashbang ||
        node.code.includes('\0') || node.label.includes('\0') || node.requests.some(edge=>edge.dep.external ||
          edge.phase || edge.assert || Object.keys(edge.with??{}).length || !edges.has(edge))) return
    if(node.topLevelAwait) {
      if(node.requests.some(edge=>edge.kind!=='dynamic-import' || !edge.local)) return
    } else {
      const [edge]=node.requests
      if(node.code.trim() || node.requests.length!==1 || edge.kind!=='import-statement' || !edge.bare) return
      next.set(node,edge.dep)
    }
  }
  if(!next.size) return
  const order=projectSourceOrder(roots,edges)
  const lazy=[...roots.keys()].filter(n=>!entryRoots.has(n)).sort((a,b)=>order.get(a)-order.get(b))
  const entries=new Map(),owner=new Map(),shared=new Map(),plans=new Map()
  function create(root,name,pattern) {
    const p={...chunk(root,name,pattern),owner,roots:entries,records:[],targets:[],expose:[],body:''}
    plans.set(p,p)
    return p
  }
  for(const node of [...entryRoots,...lazy]) {
    const {name,pattern}=roots.get(node)
    entries.set(node,create(node,name,pattern))
  }
  for(const [i,node] of nodes.entries()) {
    const [id,root]=partition[i]
    if(!root && !shared.has(id)) shared.set(id,create(null,'chunk',o.chunkNames??'[name]-[hash]'))
    const part=root?entries.get(nodes[root-1]):shared.get(id)
    part.queue.push(node)
    owner.set(node,part)
  }
  for(const [node,part] of entries) {
    const seen=new Set()
    for(let current=node;current;current=next.get(current)) {
      if(seen.has(current)) return
      seen.add(current)
      const dep=owner.get(current)
      if(dep!==part) part.imports.set(dep,new Set())
    }
  }
  // All static dependencies are pure relays except the terminal leaf.
  // Each facade directly imports the chunks in its reachability bit set.
  const rank=new Map(projectSortChunks(plans,entries).map((p,i)=>[p,i]))
  for(const part of plans.values()) {
    part.imports=new Map([...part.imports].sort(([a],[b])=>rank.get(a)-rank.get(b)))
    for(const node of part.queue.slice().sort((a,b)=>order.get(a)-order.get(b))) {
      const copy={...node}
      const header=entries.has(node)?'#entry \n\n':'#chunk \n\n'
      const range=projectRecords(env,copy,header,false).find(x=>x==='K' || x.startsWith('K '))
      if(!range) return
      part.records.push({node,ranges:range.split(' ').slice(1).map(Number)})
      if(next.has(node)) {
        if(copy.code.trim()) return
        continue
      }
      if(part.node || !copy.code.trim()) return
      part.node=node
      if(node.requests.length) {
        // Only the native scope pass can mark a request call. User strings
        // and template contents may spell a synthetic local verbatim.
        if(copy.code.includes('\0') || node.requests.some(e=>!entries.has(e.dep))) return
        const edits=node.requests.map((e,i)=>'call '+e.local+' \0'+i+'\0')
        const input=edits.join('\n')+'\n\n'+copy.code
        if(encoder.encode(input).length>maxInput) return
        const linked=projectExternalEdit(env,input)
        if(!linked) return
        const loader='require_'+projectDefaultName(env,node).slice(0,-8)
        const wrapper=env.omitRuntime && !copy.code.includes(loader)
        copy.code=linked.slice(1).replace(/\0(\d+)\0/g,(slot,i,at,code)=>{
          const dep=node.requests[i].dep
          // Only the pre-link printer emits the async wrapper for an
          // unused self import. Executable chunks await the real module job.
          if(wrapper && dep===node && (!at || code[at-1]==='\n') &&
              code.startsWith(';\n',at+slot.length)) return loader+'()'
          const other=entries.get(dep)
          part.dynamic.add(other)
          const index=part.targets.push({other})-1
          return 'import("\0'+index+'\0")'
        })
      }
      part.body=copy.code.trim()
    }
  }
  return projectFinishChunks(env,plans,entries,o.outExtension?.['.js']??'.js')
}

// A dynamic ESM tree can have a shared runtime even when none of its
// authored modules are shared. Keep import slots unresolved until the
// runtime and lazy chunks have both contributed to the linked hash.
function projectMixedChunks(env,parts,owner,roots,entryRoots) {
  const {options:o}=env
  if(entryRoots.size!==1 || roots.size<2 || parts.length!==roots.size ||
      o.platform==='node' || o.entryNames?.includes('[hash]')) return
  const [root]=entryRoots,entry=roots.get(root)
  const active=root.requests.filter(e=>entry.edges.has(e))
  if(!active.some(e=>e.kind==='require-call' && e.dep.external) ||
      !active.some(e=>e.kind==='require-call' && e.dep.common)) return
  const names=new Set(),plans=new Map(),ext=o.outExtension?.['.js']??'.js'
  for(const part of parts) {
    if(!part.root?.esm || part.root.common || part.imports.size || part.symbols.size ||
        part!==entry && (part.queue.length!==1 || part.root.requests.length)) return
    for(const n of part.queue) {
      if(n.hashbang || n.injected || n.wrapperConflict || n.indirect || n.importValues ||
          n.css || n.dynamicStar || n.topLevelAwait || n!==root && n.requests.length) return
      projectReserveNames(names,n.code??'')
    }
    plans.set(part,{...part,node:part.root,units:[],imports:new Map(),expose:[],targets:[],records:[]})
  }
  const fresh=projectNameAllocator(names)
  const helper=fresh('__commonJS'),load=fresh('__require')
  // Unminified runtime part numbers for getOwnPropertyNames, the host
  // require shim and CommonJS factories (internal/runtime/runtime.go).
  const runtime={root:null,queue:[],owner,roots,explicitTemplate:o.chunkNames!==undefined,
    name:'chunk',pattern:o.chunkNames??'[name]-[hash]',edges:entry.edges,needed:entry.needed,
    imports:new Map(),symbols:new Set([helper,load]),dynamic:new Set(),targets:[],expose:[load,helper],
    records:[{node:{namespace:'',path:'<runtime>'},ranges:[7,8,21,22,27,28]}]}
  if(!env.omitRuntime) runtime.preamble=projectExternalEdit(env,'host '+load)+projectFactory(env,'runtime '+helper)
  plans.set(runtime,runtime)
  const out=projectPath(env,entry.pattern,entry.name,ext,'')
  // Chunk planning precedes the normal asset emission pass.
  const resolved=dep=>dep.asset && !dep.assetOutput?
    {...dep,assetOutput:env.sys.absolute(dep.asset.name,env.sys.absolute(o.outdir))}:dep
  const symbols=new Map(),loaders=new Map()
  function append(plan,node,body) {
    const last=plan.units.at(-1)
    if(last?.node===node) last.body+='\n'+body
    else plan.units.push({node,body})
  }
  for(const part of parts) {
    const plan=plans.get(part),node=part.root
    plan.imports.set(runtime,part===entry?runtime.symbols:new Set())
    for(const n of part.queue) if(n.common) {
      if(n.esm || n.exports.size || n.requests.length) return
      const local=fresh('require_'+projectDefaultName(env,n).slice(0,-8))
      const copy=projectDirectBody(env,n,part,'#chunk ')
      if(copy.ranges?.length!==2) return
      const factory=projectFactory(env,helper+' '+local+' '+jsQuoted(displayPath(n,'code'))+'\n'+copy.code)
      if(!factory) return
      loaders.set(n,local)
      append(plan,n,factory.slice(1).trimEnd())
      plan.records.push({node:n,ranges:[0,copy.ranges[1]+1]})
    }
    const copy=projectDirectBody(env,node,part,'#entry ')
    if(!copy.ranges) return
    const edits=[],aliases=[':before']
    for(const edge of copy.edges) {
      const dep=edge.dep
      if(edge.phase || edge.glob || edge.star || edge.assert || Object.keys(edge.with??{}).length) return
      if(edge.kind==='dynamic-import') {
        if(!edge.local || !roots.has(dep) || dep===root) return
        const index=plan.targets.push({other:plans.get(roots.get(dep))})-1
        edits.push('call '+edge.local+' import("\0'+index+'\0")')
      } else if(edge.kind==='require-call') {
        if(!edge.local || !dep.external && !loaders.has(dep)) return
        const call=dep.external?load+'('+jsQuoted(projectExternalPath(env,dep,out))+')':loaders.get(dep)+'()'
        edits.push('call '+edge.local+' '+call)
      } else if(edge.kind==='import-statement') {
        const items=[]
        for(const [local,b] of node.imports) if(b.edge===edge) items.push({local,key:b.key})
        if(dep.external || dep.loader==='copy') {
          const path=dep.external?projectExternalPath(env,dep,out):projectAssetURL(env,resolved(dep),out)
          append(plan,node,projectImportStatement(jsQuoted(path),items))
          continue
        }
        if(dep.common || dep.exports.size!==1 || !dep.exports.has('default') || items.some(b=>b.key!=='default')) return
        let name=symbols.get(dep)
        if(!name) {
          const value=projectStaticValue(env,resolved(dep),out,new Set(['default']))
          if(value===undefined || !dep.data && !dep.generatedDefault) return
          name=fresh(projectDefaultName(env,dep))
          symbols.set(dep,name)
          append(plan,dep,'var '+name+' = '+value+';')
          plan.records.push({node:dep,ranges:[1,2]})
        }
        for(const item of items) aliases.push(item.local+'='+name)
      } else return
    }
    const generated=node.generatedDefault && fresh(projectDefaultName(env,node))
    if(generated) aliases.push('~'+node.generatedDefault+'='+generated)
    for(const key of [...node.exports.keys()].sort()) {
      const local=node.exports.get(key)?.local
      if(!local) return
      plan.expose.push(projectAlias(local===node.generatedDefault?generated:local,exportName(key)))
    }
    const scoped=projectScopeEdit(env,aliases.join(' '),copy.code)
    if(!scoped.startsWith('D')) return
    const code=projectDirectEdit(env,scoped.split('\n').slice(3).join('\n'),edits)
    if(code===undefined) return
    append(plan,node,code.trimEnd())
    plan.records.push(copy)
    if(plan.units.length===1) plan.body=plan.units[0].body
    plan.emittedInputs=[...new Set(plan.units.map(u=>u.node))]
    plan.lateDynamic=true
  }
  return projectFinishChunks(env,plans,roots,ext)
}

function projectSplit(env,entries,base,existing) {
  const {options:o}=env
  const roots=new Map(),owner=new Map(),shared=new Map()
  const graph=existing||projectReachable(entries.map(item=>item.node),o.treeShaking!==false,o.ignoreAnnotations)
  const entryNodes=new Set(entries.map(item=>item.node))
  const asyncChunks=graph.queue.some(node=>node.topLevelAwait)
  // JS chunks referencing stylesheets own separate CSS outputs. Keep
  // these sheets and their url() dependencies in the style traversal
  // only, including for lazy roots with no JS statements of their own.
  let queue=graph.queue
  const styleImports=new Set()
  const bareSheets=queue.some(n=>n.css) && queue.every(n=>n.css?
    !n.classes && !n.styleStub:n.requests.every(e=>!e.dep.css || e.kind==='import-statement' && !e.bound && !e.local))
  if(asyncChunks || bareSheets) {
    const executable=new Set(entryNodes)
    for(const node of executable) for(const edge of node.requests) {
      if(!graph.edges.has(edge) || edge.dep.external) continue
      if(edge.dep.css && !edge.dep.classes && !edge.dep.styleStub && !edge.bound && !edge.local) {
        if(bareSheets) {
          styleImports.add(edge)
          graph.edges.delete(edge)
        }
        continue
      }
      executable.add(edge.dep)
    }
    queue=queue.filter(node=>executable.has(node))
  }
  const nodes=queue.filter(n=>!n.external && (n.loader!=='copy' || entryNodes.has(n)))
  const index=new Map(nodes.map((n,i)=>[n,i]))
  const chunk=(root,name,pattern)=>({root,name,pattern,owner,roots,queue:[],edges:graph.edges,styleImports,
    explicitTemplate:(entryNodes.has(root)?o.entryNames:o.chunkNames)!==undefined,
    needed:graph.needed,views:graph.views,imports:new Map(),symbols:new Set(),links:new Set(),dynamic:new Set()})
  for(const {entry,node} of entries) {
    roots.set(node,chunk(node,projectEntryName(env,entry,node,base),o.entryNames??'[dir]/[name]'))
  }
  const entryRoots=new Set(roots.keys())
  const rows=[]
  for(const node of nodes) {
    const deps=[]
    for(const edge of node.requests) {
      if(!graph.edges.has(edge)||!index.has(edge.dep)||edge.dep.loader==='copy') continue
      if(edge.kind==='dynamic-import') {
        if(!roots.has(edge.dep)) {
          const path=edge.dep.namespace==='file'?env.sys.relative(edge.dep.path,base):edge.dep.path
          const stem=path.replace(/\\/g,'/').replace(/\.[^./]*$/,'')
          const file=stem.endsWith('/index') && !stem.endsWith('../index')?stem.slice(0,-6).replace(/\.[^./]*$/,''):stem
          roots.set(edge.dep,chunk(edge.dep,projectPortableName(file||'chunk'),o.chunkNames??'[name]-[hash]'))
        }
      } else deps.push(index.get(edge.dep))
    }
    rows.push(deps.join(' '))
  }
  if(!nodes.length) return []
  const input=encoder.encode(' '+nodes.length+'\n'+[...roots.keys()].map(n=>index.get(n)).join(' ')+'\n'+rows.join('\n')+'\n')
  input[0]=126 // Static dependency partition in chunks.rt
  const groups=run(env.module,input).trimEnd().split('\n')
  if(asyncChunks) {
    projectAsyncPlan(env,nodes,graph.edges,'__rb0_')
    if(nodes.some(node=>node.common || node.data && node.loader!=='json' || node.css || node.injected || node.indirect ||
        node.requests.some(e=>graph.edges.has(e) && (e.dep.loader==='copy' ||
          !['dynamic-import','import-statement'].includes(e.kind))))) {
      throw new Error('Unsupported asynchronous module graph with top-level await and non-ESM chunks')
    }
  }
  if(groups.length!==nodes.length) throw new Error('Invalid split graph')
  if(asyncChunks && !styleImports.size) try {
    const linked=projectAsyncFacades(env,nodes,groups,roots,entryRoots,chunk,graph.edges)
    if(linked) return linked
  } catch(error) {
    if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
  }
  const used=new Set()
  for(const node of nodes) {
    for(const match of (node.source??node.code).matchAll(/__rb\d+_/g)) used.add(match[0])
  }
  let serial=0
  while(used.has('__rb'+serial+'_')) serial++
  const prefix='__rb'+serial+'_'
  const ids=new Map(graph.queue.map((n,i)=>[n,prefix+i]))
  for(const [i,node] of nodes.entries()) {
    const [group,root]=groups[i].split(' ').map(Number)
    if(!root && !shared.has(group)) shared.set(group,chunk(null,'chunk',o.chunkNames??'[name]-[hash]'))
    const part=asyncChunks?(roots.get(node)??chunk(null,'chunk',o.chunkNames??'[name]-[hash]')):
      root?roots.get(nodes[root-1]):shared.get(group)
    if(asyncChunks && !roots.has(node))shared.set(node,part)
    if(!part) throw new Error('Missing split group')
    part.queue.push(node)
    owner.set(node,part)
  }
  const parts=[...roots.values(),...[...shared.values()].filter(part=>part.queue.length)]
  const link=(part,node)=>{
    const other=owner.get(node)
    if(part===other || !other) return
    part.links.add(other)
    if(node.css && !node.classes && !node.styleStub) return
    if(!part.imports.has(other)) part.imports.set(other,new Set())
    part.imports.get(other).add(ids.get(node))
    other.symbols.add(ids.get(node))
  }
  for(const part of parts) {
    part.prefix=prefix
    part.ids=ids
    if(part.root) link(part,part.root)
    const copies=new Set()
    for(const node of part.queue) for(const edge of node.requests) {
      if(!graph.edges.has(edge) || edge.dep.external) continue
      if(edge.dep.loader==='copy') {
        copies.add(edge.dep)
        continue
      }
      if(edge.kind==='dynamic-import') {
        const other=roots.get(edge.dep)
        part.dynamic.add(other)
        part.links.add(other)
      } else link(part,edge.dep)
    }
    // Copied modules are referenced by URL. Include the bytes in the
    // digest and output set, without assigning an executable chunk.
    for(const dep of copies) part.queue.push(dep)
  }
  if(!asyncChunks) try {
    const linked=projectLinkChunks(env,parts,owner,roots,entryRoots)
    if(linked) return linked
  } catch(error) {
    if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error
  }
  const requiredEntries=new Set()
  if(!asyncChunks) for(const edge of graph.edges) {
    if(edge.kind==='require-call' && entryRoots.has(edge.dep)) requiredEntries.add(edge.dep)
  }
  // Native module exports require lexical bindings. For a dynamic
  // facade over one or more wrapped modules, expose a private bridge
  // to the existing namespace getters. Never add names to user entries.
  if(!asyncChunks) for(const part of roots.values()) {
    const node=part.root
    if(node.common || node.css || node.data || !node.esm || !node.exports.size) continue
    if(requiredEntries.has(node)) {
      try {projectSharedESM(env,part,owner.get(node))}
      catch(error) {if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error}
    }
    if(part.queue.length===1 && part.queue[0]===node && !part.symbols.size &&
        !part.imports.size && projectDirectESM(node,graph.needed)) {
      part.direct=true
    } else if(!entryRoots.has(node) && !node.exports.has('then')) {
      let live=prefix+'live'
      while(node.exports.has(live) || part.symbols.has(live)) live+='_'
      part.live=live
    }
  }
  // The loader names and exported symbols are part of the actual bytes.
  // Build digests after all consumers have registered what they import.
  for(const part of parts) {
    const members=part.queue.map(n=>[ids.get(n),projectSignature(env,n),[...graph.needed.get(n)],
      n.requests.map(e=>graph.edges.has(e)?ids.get(e.dep):null)])
    part.digest=projectContentHash([part.pattern,part.name,part.root?.label,members,[...part.symbols],
      ...(part.root?.hashbang?[part.root.hashbang]:[]),
      ...(part.direct || part.live?[part.direct,part.live]:[]),
      ...(part.lifted?[part.lifted]:[]),...(part.bindings?[[...part.bindings]]:[]),
      o.banner,o.footer,o.publicPath,o.outExtension,env.compact,o.sourcemap,o.sourcesContent,o.sourceRoot,prefix,...o.lineLimit?[o.lineLimit]:[]])
  }
  // Include transitive dependencies in the digest, including lazy edges.
  // Traversing each reachable chunk once handles cycles without requiring
  // a hash fixed point or coupling unrelated subgraphs.
  for(const part of parts) {
    const closure=new Set([part])
    for(const current of closure) for(const dep of current.links) closure.add(dep)
    const hash=projectContentHash([...closure].map(c=>c.digest))
    const ext=part.root?.css?'.css':'.js'
    const suffix=part.root?.loader==='copy'?(/\.[^./\\]+$/.exec(part.root.path)?.[0]??''):o.outExtension?.[ext]??ext
    part.path=projectPath(env,part.pattern,part.name,suffix,hash)
  }
  if(asyncChunks) for(const part of parts) part.linked=projectAsyncChunk(env,part,owner)
  return parts
}

function projectMetadata(env,root,graph,file,css) {
  const meta=env.result.metafile
  if(!meta) return
  const imports=css?.imports??root?.outputImports??[],inputs=[]
  const outputName=part=>metaPath(env,part.path)
  if(graph.owner) {
    for(const dep of graph.imports.keys()) imports.push({path:outputName(dep),kind:'import-statement'})
    if(!graph.lateDynamic) for(const dep of graph.dynamic) imports.push({path:outputName(dep),kind:'dynamic-import'})
  }
  const reachable=new Set(graph.emittedInputs??graph.queue),reportedFiles=new Set()
  // A pruned module still contributed an input to the build. Exclude
  // its bytes and external imports from this output only.
  const scanned=new Set(graph.emittedInputs?[...graph.emittedInputs,...graph.queue]:graph.queue)
  for(const node of scanned) {
    if(node.external) continue
    const dependencies=[]
    for(const edge of node.requests) {
      const item={path:edge.dep.external?projectExternalPath(env,edge.dep,file.path):displayPath(edge.dep,'metafile'),kind:edge.kind}
      if(edge.dep.external) {
        item.external=true
        if(!css && !node.css && reachable.has(node) && (!graph.edges || graph.edges.has(edge))) imports.push(item)
      } else {
        item.original=edge.path
        if(graph.edges && !graph.edges.has(edge)) scanned.add(edge.dep)
        else if(!css && !node.css && reachable.has(node) && edge.dep.assetOutput) {
          if(edge.dep.loader==='copy') imports.push({path:metaPath(env,edge.dep.assetOutput)+(edge.dep.suffix??''),kind:edge.kind})
          else if(edge.dep.loader==='file' && reachable.has(edge.dep) && !reportedFiles.has(edge.dep)) {
            imports.push({path:metaPath(env,edge.dep.assetOutput),kind:'file-loader'})
            reportedFiles.add(edge.dep)
          }
        }
      }
      if(edge.with && Object.keys(edge.with).length) item.with=edge.with
      dependencies.push(item)
    }
    const info={bytes:node.bytes,imports:dependencies}
    if(node.common) info.format='cjs'
    else if(node.standardJSON || !node.data && !node.css && (node.esm||node.exports.size||node.imports.size)) info.format='esm'
    if(Object.keys(node.with??{}).length) info.with={...node.with}
    const label=displayPath(node,'metafile')
    Object.defineProperty(meta.inputs,label,{value:info,enumerable:true,configurable:true})
    if(css) {
      if(css.contributions.has(node)) inputs.push([label,{bytesInOutput:css.contributions.get(node)}])
    } else if(reachable.has(node) && (root===node || node.loader!=='copy')) {
      const body=node.css && !root?.css?node.classCode??'':node.code
      inputs.push([label,{bytesInOutput:graph.sizes?.get(node)??graph.bodyBytes??node.ruleBytes??(node.loader==='copy'?node.bytes:encoder.encode(body).length)}])
    }
  }
  if(graph.lateDynamic) for(const dep of graph.dynamic) imports.push({path:outputName(dep),kind:'dynamic-import'})
  const name=metaPath(env,file.path)
  let exported=root?.loader==='copy'?[]:root?.outputExports
  if(!exported && env.format==='esm') {
    if(!root) exported=[...graph.symbols].sort()
    else if(root.common) exported=['default']
    else exported=[...root.exports.keys(),...(graph.live?[graph.live]:[])].sort()
  }
  Object.defineProperty(meta.outputs,name,{enumerable:true,configurable:true,value:{imports,...(css || root?.css?{}:{exports:exported??[]}),
    ...(root?{entryPoint:displayPath(root,'metafile')}:{}),inputs:Object.fromEntries(inputs),bytes:file.contents.length}})
}

// Walk the scanned graph in import order. A JS bridge can be pruned
// while its stylesheet still contributes to the cascade. A dynamic
// import in a split build owns its own CSS output.
// Each JS entry needs all transitively reachable styles in import order.
// A dynamic edge creates another entry but never loads a <style> at runtime.
function projectStyles(root) {
  const seen=new Set(),styles=[]
  function visit(node) {
    if(seen.has(node) || node.external) return
    seen.add(node)
    if(node.css) styles.push(node)
    else for(const edge of node.requests) visit(edge.dep)
  }
  if(root && !root.css) visit(root)
  return styles
}

function* projectBuild(env) {
  const {options:o,sys,state,files,result}=env
  env.configFor('')
  defineWarnings(o,env.policy,result.warnings)
  if(o.inject?.length) {
    yield* projectInject(env)
    if(result.errors.length) return
  }
  const paths=new Map()
  function add(path,contents) {
    const output=projectOutput(path,contents)
    const prior=paths.get(path)
    if(prior) {
      if(output.contents.length===prior.contents.length &&
          output.contents.every((b,i)=>b===prior.contents[i])) return prior
      throw new Error('Two output files share the same path: '+path)
    }
    paths.set(path,output)
    files.push(output)
    return output
  }
  function addSidecar(path,contents) {
    const file=add(path,contents)
    if(result.metafile) {
      const info={imports:[],exports:[],inputs:{},bytes:file.contents.length}
      Object.defineProperty(result.metafile.outputs,metaPath(env,file.path),{value:info,enumerable:true,configurable:true})
    }
    return file
  }
  function appendNotices(path,code,type,notices) {
    if(env.legal==='inline' || env.legal==='none' || !notices.size) return code
    const text=legalText(o,type,notices,env.legal==='eof')
    if(!text) return code
    let suffix=text
    if(env.legal!=='eof') {
      const file=addSidecar(path+'.LEGAL.txt',text)
      if(env.legal==='external') return code && !code.endsWith('\n')?code+'\n':code
      const name=file.path.split(/[\\/]/).pop().replace(/[\r\n\u2028\u2029]/g,encodeURIComponent)
      suffix='/*! For license information please see '+name+' */\n'
    }
    return code+(code && !code.endsWith('\n')?'\n':'')+suffix
  }
  function attachMap(path,code,parsed,css,banner,before) {
    parsed.mappings=projectShift(';'.repeat(before)+parsed.mappings,banner,code)
    const map=sourceMapText(parsed,o.charset!=='utf8')
    if(o.sourcemap!=='inline') {
      addSidecar(path+'.map',map)
    }
    if(o.sourcemap!=='external') {
      const url=o.sourcemap==='inline'||o.sourcemap==='both'?'data:application/json;base64,'+inlineBase64(map):
        encodeURIComponent(path.split(/[\\/]/).pop())+'.map'
      if(code && !code.endsWith('\n')) code+='\n'
      code+=css?'/*# sourceMappingURL='+url+' */\n':'//# sourceMappingURL='+url+'\n'
    }
    return code
  }
  const entries=[],issues=[]
  try {
    for (const entry of projectEntries(env)) {
      const ref=entry.ref ?? (yield* projectResolve(env,{path:entry.in,namespace:'file',kind:'entry-point',with:{},
        importer:'',resolveDir:sys.cwd,pluginData:undefined},result))
      if(!ref || result.errors.length) return
      if(ref.external) throw new Error('The entry point '+JSON.stringify(entry.in)+' cannot be marked as external')
      const node=yield* projectVisit(env,ref)
      if(result.errors.length) {
        if(env.hooks?.hasFileHooks || o.readFile || issues.length+result.errors.length>4096) return
        issues.push(...result.errors.splice(0))
        continue
      }
      // Only an actual script entry contributes its hashbang. Bundle
      // records omit it so dependencies cannot add one in the middle.
      if(!node.css && !node.data && node.source?.startsWith('#!')) {
        const end=node.source.search(/[\n\r\u2028\u2029]/)
        const line=end<0?node.source:node.source.slice(0,end)
        node.hashbang=transformWith(env.module,line,{loader:'js'},false,'Build').code
      }
      entries.push({entry,node})
    }
  } finally {
    if(issues.length) result.errors.unshift(...issues)
  }
  if(result.errors.length) return
  if(env.outputError) throw env.outputError
  if(env.bundle) {
    projectCheckAssertions(env)
    projectRequireAwait(env)
    projectSideEffectWarnings(env)
    projectCheckCSSImports(env)
    if(result.errors.length) return
  }
  // Only a successful scan enters the linker. Retain the warning
  // boundary for callers of the internal pre-link printer.
  env.scanWarningCount=result.warnings.length
  env.scanDebugCount=result.debugMessages?.length
  if(env.linkErrors) {
    for(const error of env.linkErrors) result.errors.push(error)
    return
  }
  if(env.bundle) {
    projectLinkModules(env)
    projectCheckNames(env,entries)
    projectLinkCSS(env)
    projectHostRequire(env)
  }
  if(result.errors.length) return
  const renamer=env.renamer
  if((renamer.filter || renamer.identifiers) && (o.sourcemap || o.preserveFormatting ||
      renamer.preserveJSX && (env.bundle ? renamer.filter || env.format!=='esm' || o.splitting :
        o.minifyIdentifiers || renamer.identifiers || o.format && o.format!=='esm'))) {
    throw new Error('Cannot rename while preserving source positions or JSX')
  }
  if(renamer.filter) {
    const nodes=[...env.graph.values()].filter(n=>!n.external && !n.css && !n.data && n.code)
    const authored=n=>n.loader==='ts'?{source:n.source,loader:n.loader}:n.loader==='jsx' || n.loader==='tsx'
      ?{source:n.source,loader:n.loader,config:jsxConfig(o,n.config?.compilerOptions??{})}:undefined
    if(!env.bundle && (!renamer.identifiers || !renamer.implicit) && o.mangleCache===undefined) {
      // Standalone outputs have independent name spaces. Resolve lexical
      // and property aliases together, while shorthand is still visible.
      for(const node of nodes) {
        node.propertySettings={...renamer,cache:new Map()}
        renameProperties(env.module,node.propertySettings,[node.code],[authored(node)])
        if(!renamer.identifiers) node.code=renameJS(env.module,node.propertySettings,node.code,false,true)
      }
    } else {
      renameProperties(env.module,renamer,nodes.map(n=>n.code),nodes.map(authored))
      for(const node of nodes) node.code=renameJS(env.module,renamer,node.code,false,true)
    }
  }
  if(o.mangleCache!==undefined) result.mangleCache=Object.fromEntries(renamer.cache)
  const base=projectBase(env,entries)
  env.outputBase=base
  for(const [item,bytes] of env.pendingAssets??[]) projectData(env,item,bytes)
  // A stylesheet entry owns its full cascade, including shared imports
  // and URL assets. Only script entries participate in JS chunk partitioning.
  // A CSS module imported by a script still has its JS bindings in that graph.
  function standalone({entry,node},existing) {
    const graph=existing||projectReachable(node,o.treeShaking!==false,o.ignoreAnnotations)
    // With only bare stylesheet dependencies, JS is one independent
    // chunk. Reuse the linked ranges for the hash in both split modes.
    // Keep the original graph for CSS traversal and input accounting.
    if(env.bundle && !o.splitting && env.format==='esm' && o.entryNames?.includes('[hash]') &&
        !node.css && node.requests.length && node.requests.every(e=>e.kind==='import-statement' &&
          !e.local && !e.bound && e.dep.css && !e.dep.classes && !e.dep.styleStub)) {
      const [part]=projectSplit(env,[{entry,node}],base)
      if(part?.linked!==undefined) {
        const queue=[...graph.queue.slice(1),node]
        return {...graph,root:node,queue,linked:part.linked,renamed:part.renamed,
          path:part.path,name:part.name,pattern:part.pattern,explicitTemplate:true,
          sizes:new Map(queue.map(n=>[n,n===node?part.bodyBytes:0]))}
      }
    }
    return {...graph,path:projectDestination(env,entry,node,base,graph),root:node,
      ...o.outdir && o.entryNames && {name:projectEntryName(env,entry,node,base),pattern:o.entryNames,explicitTemplate:true}}
  }
  let parts
  if(o.splitting) {
    const seen=new Set(),scripts=[],styles=[]
    for(const item of entries) {
      if(seen.has(item.node)) throw new Error('Duplicate splitting entry point')
      seen.add(item.node)
      if(item.node.css) styles.push(item)
      else scripts.push(item)
    }
    // One static async graph can keep top-level await in its entry.
    // Only a second root or an internal dynamic import needs a chunk.
    const single=scripts.length===1 && projectReachable(scripts[0].node,o.treeShaking!==false,o.ignoreAnnotations)
    if(single && single.queue.some(n=>n.topLevelAwait) &&
        ![...single.edges].some(e=>e.kind==='dynamic-import' && !e.dep.external))
      parts=[standalone(scripts[0],single)]
    else parts=scripts.length?projectSplit(env,scripts,base,single):[]
    for(const item of styles) parts.push(standalone(item))
  } else parts=entries.map(item=>standalone(item))
  // A copy entry may be referenced before its own turn in the output
  // list. Both JS and CSS must use the entry path, even when assetNames
  // requests a different template for files that aren't entry points.
  const copiedEntries=new Map()
  for(const {root,path} of parts) if(root?.loader==='copy' && !copiedEntries.has(root.asset))
    copiedEntries.set(root.asset,path)
  // Split output emits the script chunks before their sibling styles.
  const pendingStyles=[]
  function flushStyles() {
    for(const emit of pendingStyles) {
      projectCheck(state)
      emit()
    }
    pendingStyles.length=0
  }
  for(const graph of parts) {
    const {root:node,path}=graph
    if(node?.css) flushStyles()
    if(node?.loader==='copy'){
      projectMetadata(env,node,graph,add(path,node.asset.contents))
      continue
    }
    const styles=projectStyles(node)
    // Include URLs and nested imports of styles reachable only through
    // dead JS in the asset pass, without making that JS live again.
    const sheets=new Set(styles)
    for(const sheet of sheets) for(const {dep} of sheet.requests) {
      if(!dep.external && (dep.css || dep.asset)) sheets.add(dep)
    }
    const assets=new Set(graph.queue)
    for(const sheet of sheets) if(sheet.asset) assets.add(sheet)
    for(const dep of assets) {
      if(dep.asset && !dep.assetOutput) {
        const base=o.outdir?sys.absolute(o.outdir):path==='<stdout>'?sys.cwd:sys.dirname(path)
        const entryPath=copiedEntries.get(dep.asset)
        dep.assetOutput=entryPath??sys.absolute(dep.asset.name,base)
        if(entryPath && o.publicPath) dep.value=o.publicPath.replace(/\/?$/,'/')+sys.relative(entryPath,base)
        const prior=paths.has(dep.assetOutput)
        const file=add(dep.assetOutput,dep.asset.contents)
        if(result.metafile && !prior) {
          const info={imports:[],exports:[],inputs:{[displayPath(dep,'metafile')]:{bytesInOutput:dep.bytes}},bytes:file.contents.length}
          Object.defineProperty(result.metafile.outputs,metaPath(env,file.path),{value:info,configurable:true,enumerable:true})
        }
      }
    }
    if(!node && !graph.symbols.size && graph.linked===undefined) continue
    const sheet=node?.css && env.bundle && graph.linked===undefined?projectCSS(env,[node],path):undefined
    let code=graph.linked!==undefined?graph.linked:node?.css?(sheet?.code??node.code):env.bundle?projectJS(env,node,path,graph):
      node.expression?'module.exports = '+node.expression+';\n':node.code
    const type=node?.css?'css':'js'
    if(type==='js' && renamer.identifiers && !graph.renamed) {
      // Use one histogram per linked output before a default import
      // acquires a filename-derived spelling.
      const importedDefault=env.bundle && env.format==='esm' && !o.splitting &&
        graph.queue.some(n=>n.imports?.size) && graph.queue.some(n=>n.generatedDefault && n.loader==='js')
      const typedEntry=env.bundle && graph.queue.length===1 && node?.loader==='ts' && !o.splitting
      const original=graph.styleSlots || importedDefault || typedEntry || renamer.preserveJSX?
        graph.queue.filter(n=>!n.css && !n.external && !n.data).map(n=>n.source):
        !env.bundle && node?.loader==='ts' && /\b(?:enum|namespace|module)\b/.test(node.source)?[node.source]:[]
      code=renameJS(env.module,node?.propertySettings??renamer,code,true,!!node?.propertySettings,env.bundle && env.format==='esm' && !o.splitting,original,graph.styleSlots)
    }
    // SetFunctionName must run after pruning and local name allocation.
    // Keep source-position-sensitive output and generated module loaders
    // on their existing native naming path.
    if(type==='js' && o.keepNames && node?.loader==='js' && !node.common && !node.injected &&
        !env.compact && !o.sourcemap && !o.preserveFormatting && !o.splitting &&
        !(env.features&4) && (!env.bundle || graph.queue.length===1) && !node.requests.length) {
      const mode=(env.syntax?1:0)|(env.omitRuntime?2:0)
      const input=encoder.encode('w#names '+mode+'\n'+code)
      if(input.length<=maxInput) {
        try {code=run(env.module,input)||code}
        catch(error) {if(!(error instanceof SyntaxError || error instanceof RangeError)) throw error}
      }
    }
    if(type==='js' && node?.esm && !node.common && env.format==='cjs' && o.platform==='node') {
      const hint=env.bundle?projectNodeAnnotation(env,node,path,graph):node.nodeHint
      if(hint) code+=(!env.compact && code && !code.endsWith('\n')?'\n':'')+hint
    }
    // Non-bundled CSS goes through the fragment printer too, but this
    // is the final file boundary, even when whitespace was minified.
    if((type==='js' || !env.bundle && o.lineLimit) && (env.bundle || !o.preserveFormatting) && code && !code.endsWith('\n')) code+='\n'
    const banner=o.banner?.[type],footer=o.footer?.[type]
    const outputMap=sheet?.map??(o.splitting?graph.map:node.map)
    const parsed=outputMap && typeof outputMap==='string'?JSON.parse(outputMap):outputMap
    code=wrapLines(env.module,code,o,type==='css',parsed,assets,env,path,graph.targets)
    let before=0
    if(env.bundle && node && Object.hasOwn(node,'hashbang') && !code.startsWith('#!')) {
      const gap=!env.compact && code.startsWith('// ')
      before=gap?2:1
      code=node.hashbang+(gap?'\n':'')+code
    }
    const notices=type==='js'?scriptNotices(graph):sheet?.notices??(node.notices?new Map([[node,node.notices]]):new Map())
    code=appendNotices(path,code,type,notices)
    code=projectDecorate(code,banner,footer)
    if(parsed) {
      if(!env.bundle && node.namespace==='file' && !node.stdin && path!=='<stdout>' && parsed.sources.length)
        parsed.sources=[sys.relative(node.path,sys.dirname(path))]
      code=attachMap(path,code,parsed,type==='css',banner,before)
    }
    const output=add(path,code)
    if(node && Object.hasOwn(node,'hashbang') && code.startsWith('#!') && !output.isAsset)
      Object.defineProperty(output,'isExecutable',{value:true})
    projectMetadata(env,node,graph,output,sheet)
    function emitStyles() {
      if(path==='<stdout>') throw new Error('Cannot import CSS into JavaScript without an output path')
      const ext=o.outExtension?.['.css']??'.css'
      const {pattern,name,explicitTemplate}=graph
      let cssPath=pattern?projectPath(env,pattern,name,ext,'[hash]'):path.replace(/(\.[^./]*)?$/,ext)
      let css=projectCSS(env,styles,cssPath)
      if(pattern?.includes('[hash]')) {
        // The stylesheet is a separate chunk. Its digest includes its
        // own rendered URLs, banner and footer but no JS source ranges.
        const body=projectDecorate(wrapLines(env.module,css.code,o,true,undefined,sheets,env,cssPath),o.banner?.css,o.footer?.css)
        const isolated=projectIsolatedHash(env,[],pattern,name,ext,[body],explicitTemplate)
        let hash=projectLinkedHash({isolated,dependencies:[]})
        if(css.map || css.notices.size) hash=projectContentHash([hash,css.map,o.sourcemap,o.charset,
          env.legal,[...css.notices.values()].map(set=>[...set])])
        const finalPath=projectPath(env,pattern,name,ext,hash)
        // A hash in a directory name can change the common prefix
        // with an asset or source path. Resolve URLs from the final dir.
        if(sys.dirname(cssPath)!==sys.dirname(finalPath)) css=projectCSS(env,styles,finalPath)
        cssPath=finalPath
      }
      const styled=wrapLines(env.module,css.code,o,true,css.map,sheets,env,cssPath)
      let text=projectDecorate(appendNotices(cssPath,styled,'css',css.notices),o.banner?.css,o.footer?.css)
      if(css.map) text=attachMap(cssPath,text,css.map,true,o.banner?.css,0)
      const file=add(cssPath,text)
      if(result.metafile) {
        const name=metaPath(env,path)
        const {inputs,bytes,...info}=result.metafile.outputs[name]
        // Serialize related output paths before the input contributions.
        Object.defineProperty(result.metafile.outputs,name,{enumerable:true,configurable:true,
          value:{...info,cssBundle:metaPath(env,file.path),inputs,bytes}})
        projectMetadata(env,null,{queue:[...sheets].filter(dep=>dep.css),symbols:new Set()},file,css)
      }
    }
    if(styles.length) {
      if(o.splitting) pendingStyles.push(emitStyles)
      else emitStyles()
    }
    projectCheck(state)
  }
  flushStyles()
  // The internal printer models the Go bundler before the public
  // API implicitly allows overwrites for in-memory results. Disk
  // writes still perform their own real-path checks during commit.
  if(env.omitRuntime && !o.allowOverwrite) {
    const inputs=new Set()
    for(const node of env.graph.values())
      if(node.namespace==='file' && !node.external && !node.stdin) inputs.add(node.path)
    for(const path of paths.keys()) if(inputs.has(path)) result.errors.push(projectMessage(
      'Refusing to overwrite input file '+JSON.stringify(o.absPaths?.includes('log')?path:sys.relative(path))+
      ' (use "AllowOverwrite: true" to allow this)'))
    if(result.errors.length) return
  }
  if(result.metafile) {
    // Record each input after its dependencies, independent of chunk
    // generation order. Mark it on entry to terminate cycles.
    const {inputs}=result.metafile
    const ordered=new Map(),seen=new Set()
    function visit(node) {
      if(node.external || seen.has(node)) return
      seen.add(node)
      for(const {dep} of node.requests) visit(dep)
      const label=displayPath(node,'metafile')
      if(Object.hasOwn(inputs,label)) ordered.set(label,inputs[label])
    }
    for(const {node} of entries) visit(node)
    result.metafile.inputs=Object.fromEntries(ordered)
  }
}

function projectFinish(env) {
  const {state,files,sys,write,result}=env
  if(state.canceled) result.errors=[projectMessage('The build was canceled')]
  if(!result.errors.length && write) {
    try {state.written=sys.commit(files)} catch(error){projectError(result,error)}
  }
  if(result.errors.length) files.length=0
  state.finished=true
  if(env.module instanceof BuildCompiler) env.module.execute=undefined
}

const ESBUILD_PACKAGE_PATH=import.meta.url.startsWith('file:') && typeof process!=='undefined' &&
  process.getBuiltinModule ? process.getBuiltinModule('node:url').fileURLToPath(import.meta.url) : import.meta.url

async function context(options={}) {
  const copy=projectSnapshot(options)
  let env,active,closing,module,settings,timer,watchDelay=0,changedAt
  const hooks=await setupPlugins(copy,projectAPI,(...args)=>projectResolveAPI(env,...args))
  try {
    settings=projectOptions(projectSnapshot(copy))
    module=await compile()
    env=projectEnv(module,settings,hooks)
  } catch(error) {
    await hooks.dispose()
    throw error
  }
  let previous=new Map(),firstWatch=true,trigger,serving,server,watcher,startingWatch,notify
  async function execute(job) {
    try {
      await hooks.start(job.result)
      if(!job.result.errors.length) await projectAsync(projectBuild(job))
    } catch(error){projectError(job.result,error)}
    const stdout=timer && !job.sys.virtual && !job.options.outfile && !job.options.outdir && job.options.write!==false
    if(stdout) job.write=false
    projectFinish(job)
    if(stdout && !job.state.canceled && !job.result.errors.length) {
      job.result.outputFiles=undefined
      for(const file of job.files) process.stdout.write(file.contents)
    }
    if (timer && !job.state.canceled && job.write) {
      if (job.state.written) previous=job.state.written
      else if(job.result.errors.length) {
        job.sys.removeStale(previous)
        previous.clear()
      }
    }
    const reported=await hooks.end(job.result)
    logResult(job.options,reported)
    if(timer && !closing && job.options.logLevel==='info' && !job.sys.virtual) {
      process.stderr.write(firstWatch?'[watch] build finished, watching for changes...\n':'[watch] build finished\n')
      firstWatch=false
    }
    if(reported.errors.length) throw pluginFailure(reported)
    if(!closing){
      server?.publish(job.files)
      notify?.(job.files)
    }
    return job.result
  }
  function rebuild() {
    if(closing) return Promise.reject(new Error('Cannot rebuild'))
    if(startingWatch)return startingWatch.then(rebuild)
    if(watcher){
      if(!active)active=watcher.call('rebuild').finally(()=>{active=undefined})
      return active
    }
    if(!active) {
      env=projectEnv(module,settings,hooks)
      const job=env
      job.state.watching=!!timer
      changedAt=undefined
      active=Promise.resolve().then(()=>execute(job)).finally(()=>{active=undefined})
    }
    return active
  }
  async function cancel() {
    if(startingWatch)await startingWatch
    if(watcher)return watcher.call('cancel')
    if(active && !env.state.finished) env.state.canceled=true
    await active?.catch(()=>{})
  }
  async function watch(options={}) {
    const {delay=0}=options
    if(closing) throw new Error('Cannot watch')
    if(timer || watcher || startingWatch) throw new Error('Watch mode has already been enabled')
    if(!Number.isInteger(delay) || delay<0) throw new Error('Invalid watch delay')
    if(env.sys.fs && env.write && (settings.outfile||settings.outdir) && !settings.plugins?.length) {
      const {isMainThread}=process.getBuiltinModule('node:worker_threads')
      startingWatch=import('./lib/watch.mjs').then(async({startWatching,observe})=>{
        if(!isMainThread){notify=options[observe];return}
        await active?.catch(()=>{})
        if(closing)throw new Error('Cannot watch')
        const next=startWatching({...settings,absWorkingDir:env.sys.cwd},delay,files=>{
          if(!closing)server?.publish(files)
        })
        await next.ready
        watcher=next
      })
      try{await startingWatch}finally{startingWatch=undefined}
      if(closing)throw new Error('Cannot watch')
      if(watcher)return
    }
    watchDelay=delay
    timer=setInterval(()=>{
      if(closing || active) return
      if(changedAt===undefined) {
        for(const [file,changed] of env.sys.watched) if(changed()) {
          trigger=env.sys.relative(file)
          changedAt=Date.now()
          break
        }
      }
      if(changedAt!==undefined && Date.now()-changedAt>=watchDelay) {
        if(settings.logLevel==='info') process.stderr.write('[watch] build started (change: '+JSON.stringify(trigger)+')\n')
        rebuild().catch(()=>{})
      }
    },watchInterval)
    rebuild().catch(()=>{})
  }
  async function serve(options={}) {
    if(closing)throw new Error('Cannot serve')
    if(serving)throw new Error('Serve mode has already been enabled')
    if(!env.sys.path)throw new Error('Serve mode requires Node.js')
    if(!pluginObject(options))throw new Error('Expected an object for serve options')
    const config={...options}
    if(pluginObject(config.cors)){
      config.cors={...config.cors}
      if(Array.isArray(config.cors.origin))config.cors.origin=[...config.cors.origin]
    }
    const pending=import('./lib/serve.mjs').then(async({startServe})=>{
      if(closing)throw new Error('Cannot serve')
      const listener=await startServe(config,settings,env.sys,rebuild)
      if(closing){
        await listener.close()
        throw new Error('Cannot serve')
      }
      server=listener
      return listener.result
    })
    serving=pending
    try {return await pending}
    catch(error){serving=undefined;throw error}
  }
  function dispose() {
    if (!closing) {
      clearInterval(timer)
      closing=Promise.allSettled([active,serving,server?.close(),startingWatch]).then(async()=>{
        try{await watcher?.close()}finally{await hooks.dispose()}
      })
    }
    return closing
  }
  return {rebuild,cancel,watch,serve,dispose}
}

async function build(options = {}) {
  const copy=projectSnapshot(options)
  if (!projectRequired(copy)) {
    const module=await compile()
    return logged(copy,()=>buildWith(module,copy))
  }
  const ctx=await context(copy)
  try { return await ctx.rebuild() }
  finally { await ctx.dispose() }
}

function buildSync(options = {}) {
  return logged(options,()=>syncBuild(options,false))
}

// Mirrors the internal bundle printer. It uses the same resolver, linker,
// diagnostics and output files, with runtime declarations omitted at emission.
function printBundle(options,externalSettings,originalTargetEnv,convertPreserve=false,filePrefix) {
  const input={...options}
  if(!pluginObject(input.files) || input.write!==false || input.readFile!==undefined || input.plugins!==undefined)
    fail('Build','The bundle printer requires a read-only virtual file map')
  if(originalTargetEnv!==undefined && (typeof originalTargetEnv!=='string' || /[\r\n\0]/.test(originalTargetEnv)))
    fail('Build','Invalid diagnostic target label')
  if(typeof convertPreserve!=='boolean' || convertPreserve && (input.bundle!==false || input.format || input.sourcemap || input.preserveFormatting))
    fail('Build','Invalid format conversion')
  // A literal prefix replacement is the only synchronous resolution hook.
  // Copy data properties before resolving. Never invoke a plugin callback.
  if(filePrefix!==undefined) {
    const prefix=pluginObject(filePrefix) && Object.getOwnPropertyDescriptor(filePrefix,'prefix')?.value
    const replacement=pluginObject(filePrefix) && Object.getOwnPropertyDescriptor(filePrefix,'replacement')?.value
    if(typeof prefix!=='string' || typeof replacement!=='string' || Reflect.ownKeys(filePrefix).length!==2 ||
        !/^(?:[a-zA-Z0-9_@-]+\/)+$/.test(prefix) || !/^\/(?:[a-zA-Z0-9_@-]+\/)+$/.test(replacement))
      fail('Build','Invalid virtual file prefix')
    filePrefix={prefix,replacement}
  }
  return syncBuild(input,true,externalSettings,originalTargetEnv,convertPreserve,filePrefix)
}

function syncBuild(options,omitRuntime,externalSettings,originalTargetEnv,convertPreserve=false,filePrefix) {
  if(options.plugins?.length) fail('Build','Cannot use plugins in synchronous API calls')
  if(!projectRequired(options)) return buildWith(compileSync(),options)
  if(options.plugins!==undefined && !Array.isArray(options.plugins)) fail('Build','"plugins" must be an array')
  const env=projectEnv(compileSync(),projectOptions(projectSnapshot(options)),null,externalSettings,omitRuntime)
  env.omitRuntime=omitRuntime
  env.filePrefix=filePrefix
  env.convertPreserve=convertPreserve
  // OriginalTargetEnv is a message label, independent of target selection.
  if(originalTargetEnv) env.policy={scope:'Build',overrides:new Map(),...env.policy,originalTargetEnv}
  try {
    if(!projectBuild(env).next().done) throw new Error('Unexpected asynchronous operation in buildSync')
  } catch(error){projectError(env.result,error)}
  projectFinish(env)
  const output=env.result.errors.length?pluginFailure(env.result):env.result
  if(omitRuntime) Object.defineProperty(output,'scanWarningCount',{value:env.scanWarningCount??null})
  if(omitRuntime && env.result.debugMessages) {
    if(output!==env.result) Object.defineProperty(output,'debugMessages',{value:env.result.debugMessages})
    Object.defineProperty(output,'scanDebugCount',{value:env.scanDebugCount??null})
  }
  if(env.result.errors.length) throw output
  return output
}

// The JavaScript API uses zero-based UTF-8 byte columns even in browsers.
// Clamp the drawn range to the available line, keeping the reported position.
const diagnosticNumbers={'assert-to-with':1,'assert-type-json':2,'assign-to-constant':3,'assign-to-define':4,'bigint':6,'class-name-will-throw':8,'confusing-typescript-cast':10,'delete-super-property':11,'direct-eval':12,'duplicate-case':13,'duplicate-class-member':14,'duplicate-object-key':15,'empty-import-meta':16,'equals-nan':17,'equals-negative-zero':18,'equals-new-object':19,'html-comment-in-js':20,'different-path-case':46,'empty-glob':47,'ignored-bare-import':48,'import-is-undefined':50,'require-resolve-not-external':51,'impossible-typeof':21,'private-name-will-throw':23,'semicolon-after-return':24,'unsupported-require-call':33,'suspicious-boolean-not':25,'suspicious-define':26,'suspicious-logical-operator':27,'suspicious-nullish-coalescing':28,
  'assign-to-import':5,'call-import-namespace':7,'commonjs-variable-in-esm':9,
  'undefined-composes-from':40,'unsupported-css-nesting':44,'css-syntax-error':34,'invalid-@layer':37,'unsupported-@namespace':42,'unsupported-css-property':43,'package.json':55,'tsconfig.json':56}

function sourceExcerpt(loc,terminalWidth,color) {
  if (!loc) return ''
  const {file,line,column,length,lineText,suggestion}=loc
  const newline=lineText.indexOf('\n')
  const raw=encoder.encode(newline<0?lineText:lineText.slice(0,newline))
  const expand=size=>{
    let result='',width=0
    for(const ch of new TextDecoder().decode(raw.subarray(0,size))) {
      if(ch==='\t') {
        const padding=2-width%2
        result+=' '.repeat(padding)
        width+=padding
      } else {result+=ch;width++}
    }
    return result
  }
  const a=Math.max(0,column),b=a+Math.max(0,length)
  const margin=' '.repeat(String(line).length+7)
  const width=Math.max(1,(terminalWidth||80)-margin.length-2-Number(a===raw.length))
  const chars=Array.from(expand(raw.length))
  const start=Array.from(expand(a)).length
  const end=Array.from(expand(b)).length
  // Center a short span. For a long one keep some context to its left.
  const first=Math.max(0,Math.min(Math.floor((start+end-width)/2),start-Math.floor(width/5),chars.length-width))
  const last=first+width
  const left=first>0 && width>3,right=chars.length>last && width>3
  const visibleEnd=right?last-3:last
  const markerEnd=Math.max(start,Math.min(end,visibleEnd))
  const before=(left?'...':'')+chars.slice(first+(left?3:0),start).join('')
  const marked=chars.slice(start,markerEnd).join('')
  const after=chars.slice(markerEnd,visibleEnd).join('')+(right?'...':'')
  const indent=' '.repeat(Array.from(before).length)
  const marker=Array.from(marked).length>1?'~'.repeat(Array.from(marked).length):'^'
  const green=value=>color?'\x1b[32m'+value+'\x1b[0m':value
  let message='\n    '+file+':'+line+':'+column+':\n      '+line+' │ '+before+green(marked)+after+'\n'
  if(suggestion) message+=margin+'│ '+indent+green(marker)+'\n'
  message+=margin+'╵ '+indent+green(suggestion||marker)+'\n'
  if(newline>=0) message+=lineText.slice(newline)+(lineText.endsWith('\n')?'':'\n')
  return message
}

function formatMessagesSync(messages,options) {
  const {kind,logStyle='default',color=false,terminalWidth=0}=pluginFields(options,
    {kind:'string',logStyle:'string',color:'boolean',terminalWidth:'integer'},'in formatMessages()')
  if(!Array.isArray(messages)) throw new TypeError('Expected an array of messages')
  if(!['error','warning'].includes(kind)) throw new TypeError('Expected kind to be "error" or "warning"')
  if(!['default','visualstudio'].includes(logStyle)) throw new TypeError('Invalid logStyle')
  if(terminalWidth<0) throw new TypeError('Invalid terminalWidth')
  const windows=typeof process!=='undefined' && process.platform==='win32'
  return pluginMessages(messages,'messages','',true).map(({id,location:loc,pluginName,text,notes})=>{
    const number=Object.hasOwn(diagnosticNumbers,id)?diagnosticNumbers[id]:0
    if(logStyle==='visualstudio') {
      const origin=loc?loc.file+(loc.line>0?'('+loc.line+','+(loc.column+1)+')':''):'esbuild'
      return origin+': '+kind+' ES'+String(number).padStart(4,'0')+': '+text+'\n'
    }
    const icon=kind==='error'?(windows?'X':'✘'):'▲'
    const label=icon+' ['+kind.toUpperCase()+']'
    let message=(color?(kind==='error'?'\x1b[31m':'\x1b[33m')+label+'\x1b[0m':label)+' '+text
    if(pluginName) message+=' [plugin '+pluginName+']'
    if(id) message+=' ['+id+']'
    message+='\n'+sourceExcerpt(loc,terminalWidth,color)
    let space=true
    for(const note of notes) {
      if(space) message+='\n'
      message+='  '+note.text.replaceAll('\n','\n  ')+'\n'+sourceExcerpt(note.location,terminalWidth,color)
      space=note.location || note.text.includes('\n')
    }
    return message+'\n'
  })
}

async function formatMessages(messages,options) {
  return formatMessagesSync(messages,options)
}

function byteLabel(n) {
  if(n<1024) return n+'b '
  const power=n<1024**2?1:n<1024**3?2:3
  return (n/1024**power).toFixed(1)+['','kb','mb','gb'][power]
}

// A breadth-first traversal selects a shortest path for each input. Use a
// separate predecessor map per entry point, including for cyclic graphs.
function importPaths(inputs,roots) {
  const parent=new Map()
  const queue=[]
  for(const path of roots) if(path && !parent.has(path)) {
    parent.set(path,null)
    queue.push(path)
  }
  for(const path of queue) {
    const edges=inputs.get(path)?.imports
    if(!Array.isArray(edges)) continue
    for(const edge of edges) if(edge && !edge.external && inputs.has(edge.path) && !parent.has(edge.path)) {
      parent.set(edge.path,path)
      queue.push(edge.path)
    }
  }
  return parent
}

function analyzeMetafileSync(metafile,options={}) {
  const {verbose=false,color=false}=pluginFields(options,{verbose:'boolean',color:'boolean'},'in analyzeMetafile()')
  let data=metafile
  if(typeof data==='string') {
    try { data=JSON.parse(data) } catch { return '' }
  }
  if(!pluginObject(data?.outputs)) return ''
  function sorted(obj,field) {
    return Object.entries(obj??{}).filter(([,info])=>Number.isFinite(info?.[field]))
      .sort(([a,x],[b,y])=>y[field]-x[field] || (a<b?-1:a>b?1:0))
  }
  const inputs=new Map(Object.entries(data.inputs??{}))
  const outputs=sorted(data.outputs,'bytes').filter(([file])=>!file.endsWith('.map'))
  const roots=outputs.map(([,out])=>out.entryPoint)
  const rows=[]
  let w1=0,w2=0,w3=0
  function row(name,size,percent,top=false) {
    const label=byteLabel(size),width=Array.from(name).length
    w1=Math.max(w1,width)
    w2=Math.max(w2,label.length)
    w3=Math.max(w3,percent.length)
    rows.push({name,width,label,percent,top})
  }
  for(const [file,out] of outputs) {
    row(file,out.bytes,'100.0%',true)
    const parents=verbose && importPaths(inputs,out.entryPoint?[out.entryPoint]:roots)
    const parts=sorted(out.inputs,'bytesInOutput').filter(([,info])=>info.bytesInOutput>0)
    for(const [i,[name,part]] of parts.entries()) {
      const last=i===parts.length-1
      row((last?' └ ':' ├ ')+name,part.bytesInOutput,(100*part.bytesInOutput/out.bytes).toFixed(1)+'%')
      if(verbose) {
        let indent=last?'   ':' │ '
        for(let from=parents.get(name);from!=null;from=parents.get(from)) {
          rows.push({name:indent+' └ '+from})
          indent+='   '
        }
      }
    }
  }
  function gap(n) {
    const text=verbose?'─'.repeat(n+1):' '.repeat(n)
    return ' '+(color?'\x1b[2m'+text+'\x1b[0m':text)+' '
  }
  let result=''
  for(const {name,width,label,percent,top} of rows) {
    if(!label) {result+='  '+name+'\n'; continue}
    const paint=value=>color && top?'\x1b[1m'+value+'\x1b[0m':value
    const size=label.trimEnd()
    result+=(top?'\n':'')+'  '+paint(name)+gap(w1-width+w2-label.length)+paint(size)+gap(w3-percent.length+label.length-size.length)+paint(percent)+'\n'
  }
  return result
}

async function analyzeMetafile(metafile,options) {
  return analyzeMetafileSync(metafile,options)
}

function defineWarnings({define},policy,warnings) {
  const value=define?.['process.env.NODE_ENV']
  const id='suspicious-define'
  const level=policy?.overrides.get(id)??'warning'
  if(!['error','warning'].includes(level) || !value || !/^[a-z_$][\w$]*$/i.test(value) ||
     ['true','false','null','undefined','NaN','Infinity','this'].includes(value)) return
  const prefix="define: { 'process.env.NODE_ENV': "
  const text='"process.env.NODE_ENV" is defined as an identifier instead of a string (surround "'+value+'" with quotes to get a string)'
  const location={file:'<js>',namespace:'',line:1,column:prefix.length,length:value.length+2,
    lineText:prefix+"'"+value+"' }",suggestion:"'"+JSON.stringify(value)+"'"}
  const item={id,pluginName:'',text,location,notes:[],detail:undefined}
  if(level==='error') throw pluginFailure({errors:[item],warnings},policy.scope)
  warnings.push(item)
}

// Let consumers importing only transform drop the unused plugin API.
const projectAPI=/* @__PURE__ */ Object.freeze({build,buildSync,context,transform,transformSync,version,rattlebuildVersion,initialize,stop,
  scanFirst,quoteCSSString,printLocalCSS,printJSON,printParsed,printBundle,relativePath,stripDirPrefix,
  ESBUILD_PACKAGE_PATH,formatMessages,formatMessagesSync,
  analyzeMetafile,analyzeMetafileSync,get default(){return projectAPI}})
// The standalone browser entry uses the same implementation with a
// smaller export list and separate caches for scripts and stylesheets.
export {
  version,rattlebuildVersion,initialize,stop,quoteCSSString,printLocalCSS,printJSON,scanFirst,printParsed,
  transform,transformSync,relativePath,stripDirPrefix,ESBUILD_PACKAGE_PATH,context,build,
  buildSync,printBundle,formatMessagesSync,formatMessages,analyzeMetafileSync,analyzeMetafile,
  projectAPI as default,
}
