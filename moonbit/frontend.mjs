// The front end supplies transformed code and lexical offsets only.
// MoonBit decides reachability, paths, static closure and output text.
export function compiler(parse,newSession,transform) {
 let cache=new Map()
 return async function rebuild({entry,files,imports={},external=[],packages=[],jsx='classic',jsxFactory,jsxFragment,target}) {
  if(jsx!=='classic' && jsx!=='automatic') throw Error('Expected classic or automatic JSX')
  if(jsx==='automatic' && (jsxFactory!==undefined || jsxFragment!==undefined))
    throw Error('jsxFactory and jsxFragment require classic JSX')
  for(const [key,value] of Object.entries({jsxFactory,jsxFragment,target})){
    if(value!==undefined && (typeof value!=='string'||!value.trim())) throw Error('Expected a non-empty string for '+key)
  }
  if(!imports || typeof imports!=='object' || Array.isArray(imports)) throw Error('Expected an import mapping')
  if(!Array.isArray(external)||external.some(id=>typeof id!=='string')) throw Error('Expected a list of host imports')
  if(!Array.isArray(packages)||packages.some(id=>typeof id!=='string')) throw Error('Expected a list of package names')
  const bindings=Object.entries(imports).map(([name,file])=>{
    if(typeof file!=='string') throw Error('Expected a filename for '+name)
    return {name,file}
  })
  // Capture ordinary source strings before transform can yield to the editor.
  // Keep accessors lazy so an unused draft never invokes its getter.
  const names=Object.keys(files), sources=Object.create(null)
  for(const name of names)sources[name]=Object.getOwnPropertyDescriptor(files,name)
  const advance=newSession(JSON.stringify({
    roots:Array.isArray(entry)?entry:[entry],names,bindings,external,packages
  }))
  const next=new Map()
  let step=JSON.parse(advance(''))
  while(!step.error && step.need) {
    const path=step.need
    const asText=path.endsWith('?raw')
    const physical=asText?path.slice(0,-4):path
    const source=sources[physical]
    // A compiled module and its ?raw view must see the same read.
    if(source&&!Object.hasOwn(source,'value'))source.value=source.get?.call(files)
    const raw=source?.value
    if(typeof raw!=='string') throw Error('Expected source string: '+path)
    const loader = physical.split('.').at(-1)
    const markup=!asText && (loader==='jsx'||loader==='tsx')
    const compile=markup||(!asText && loader==='ts')
    // Key the cache by the effective options, including the transform target.
    // A new JSX factory can change which imports survive TS erasure.
    const options={loader,sourcefile:path}
    if(compile && target!==undefined)options.target=target
    if(markup && jsx==='automatic')options.jsx='automatic'
    if(markup && jsxFactory!==undefined)options.jsxFactory=jsxFactory
    if(markup && jsxFragment!==undefined)options.jsxFragment=jsxFragment
    const settings=compile?JSON.stringify(options):''
    const previous=cache.get(path)
    if (previous&&previous.raw===raw&&previous.settings===settings) {
      next.set(path,previous)
      step=JSON.parse(advance(previous.serialized))
      continue
    }
    if(!['mjs','js','jsx','ts','tsx','css'].includes(loader)) throw Error('Not a JS/TS source: '+path)
    let code=raw
    if(compile)code=(await transform(raw,options)).code
    const refs = asText || loader==='css' ? [] : parse(code)[0].map(i=>{
      if(!['static','dynamic','reexport-star'].includes(i.type) || !i.specifier || i.attributes || i.phase) throw Error('Literal ESM imports only: '+path)
      const deferred=i.type==='dynamic'
      // The lexer leaves attributes null for dynamic imports. A trailing
      // comma alone puts attributesStart on the closing parenthesis.
      if(deferred && i.attributesStart>=0 && i.attributesStart<i.importEnd-1)
        throw Error('Unsupported dynamic import options: '+path)
      const lo=i.start+Number(deferred),hi=i.end-Number(deferred)
      if(code.slice(lo,hi)!==i.specifier) throw Error('Unsupported import expression: '+path)
      // Use the lexer's boundaries. Only an import keyword followed by
      // whitespace or comments and a string literal is a side-effect import.
      const sideEffect = i.type==='static' &&
        code.slice(i.importStart,lo-1).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n\u2028\u2029]*/gu,'').trim()==='import'
      return {lo,hi,spec:i.specifier,deferred,sideEffect}
    })
    const serialized=JSON.stringify({path,code,refs})
    next.set(path,{raw,serialized,settings})
    step=JSON.parse(advance(serialized))
  }
  if(step.error)throw Error(step.error)
  if(!Array.isArray(step.files))throw Error('Incomplete linker response')
  cache=next
  return step
 }
}
