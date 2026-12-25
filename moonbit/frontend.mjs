// The front end supplies transformed code and lexical offsets only.
// MoonBit decides reachability, paths, static closure and output text.
export function compiler(parse,newSession,transform) {
 let cache=new Map()
 return async function rebuild({entry,files}) {
  const advance=newSession(JSON.stringify({
    roots:Array.isArray(entry)?entry:[entry], names:Object.keys(files)
  }))
  const next=new Map()
  let step=JSON.parse(advance(''))
  while(!step.error && step.need) {
    const path=step.need
    const raw=files[path]
    if(typeof raw!=='string') throw Error('Expected source string: '+path)
    const previous=cache.get(path)
    if (previous&&previous.raw===raw) {
      next.set(path,previous)
      step=JSON.parse(advance(previous.serialized))
      continue
    }
    const loader = path.split('.').at(-1)
    if(!['mjs','js','jsx','ts','tsx'].includes(loader)) throw Error('Not a JS/TS source: '+path)
    let code=raw
    if (loader!=='js' && loader!=='mjs') {
      code=(await transform(raw,{loader,sourcefile:path})).code
    }
    const refs = parse(code)[0].map(i=>{
      if(!['static','dynamic','reexport-star'].includes(i.type) || !i.specifier || i.attributes || i.phase) throw Error('Literal ESM imports only: '+path)
      const deferred=i.type==='dynamic'
      const lo=i.start+Number(deferred),hi=i.end-Number(deferred)
      if(code.slice(lo,hi)!==i.specifier) throw Error('Unsupported import expression: '+path)
      return {lo,hi,spec:i.specifier,deferred}
    })
    const serialized=JSON.stringify({path,code,refs})
    next.set(path,{raw,serialized})
    step=JSON.parse(advance(serialized))
  }
  if(step.error)throw Error(step.error)
  if(!Array.isArray(step.files))throw Error('Incomplete linker response')
  cache=next
  return step
 }
}
