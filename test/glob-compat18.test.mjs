import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync,context} from '../index.mjs'
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const esm={entryPoints:['app.js'],bundle:true,write:false,format:'esm'}
const load=code=>import('data:text/javascript;charset=utf-8,'+encodeURIComponent(code))
test('dynamic relative imports dispatch by evaluated path and full attributes',async()=>{
  const seen=[]
  const files={'app.js':[
    'export const read=ext=>Promise.all([',
    'import("./flavor"+ext,{with:{type:"red"}}),',
    'import("./flavor"+ext,{with:{type:"blue"}}),',
    'import("./flavor"+ext,{with:{type:"red"}})])',
  ].join('\n'),'flavor.js':'throw new Error("omitted plugin")','sub/flavor.js':'throw 0'}
  const result=await build({...esm,files,metafile:true,plugins:[{name:'fixture',setup(api){
    api.onLoad({filter:/flavor/},args=>{
      seen.push([args.path,args.with.type])
      return {contents:args.with.type==='red'?'export default 41':'export default 1'}
    })
  }}]})
  assert.deepEqual(seen,[['/flavor.js','red'],['/flavor.js','blue']])
  const {read}=await load(result.outputFiles[0].text)
  const [a,b,c]=await read('.js')
  assert.equal(a.default+b.default,42)
  assert.equal(a,c)
  assert.notEqual(a,b)
  await assert.rejects(read('/other.js'),/Module not found/)
  assert.deepEqual(Object.keys(result.metafile.inputs).sort(),['app.js',"flavor.js with { type: 'blue' }","flavor.js with { type: 'red' }"])
})

test('template and concatenated paths run once and lazily, and retain import vs require semantics',async()=>{
  for(const minify of [false,true]){
    const files={'app.js':[
      'export function read(get){return import(\x60./choices/\x24{get()}.js\x60)}',
      'export function now(name){return require("./choices/"+name+".js").default}',
      'export function local(require){return require("./choices/"+3+".js")}',
    ].join('\n'),'choices/nested/b.js':'export default 42','choices/r.js':'export default 3',
      'choices/boom.js':'throw new Error("lazy failure")','choices/wrong.css':'badcss'}
    const {outputFiles}=buildSync({...esm,files,metafile:true,minify})
    const m=await load(outputFiles[0].text)
    let calls=0
    assert.equal((await m.read(()=>{calls++;return 'nested/b'})).default,42)
    assert.equal(calls,1)
    assert.equal(m.now('r'),3)
    assert.equal(m.local(s=>s),'./choices/3.js')
    assert.throws(()=>m.now('../app'),/Module not found/)
    await assert.rejects(m.read(()=>'boom'),/lazy failure/)
    assert.throws(()=>m.now('boom'),/lazy failure/)
  }
})

test('fixed prefixes constrain wildcard traversal and each rebuild enumerates its own files',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rb-glob-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  mkdirSync(join(dir,'nested'))
  writeFileSync(join(dir,'app.js'),'export const read=n=>import("./page-"+n+".js")')
  writeFileSync(join(dir,'page-a.js'),'export default "A"')
  writeFileSync(join(dir,'nested','x.js'),'throw 0')
  symlinkSync(join(dir,'nested'),join(dir,'page-d'),'dir')
  const ctx=await context({...esm,absWorkingDir:dir,metafile:true})
  try{
    const first=await ctx.rebuild()
    const a=await load(first.outputFiles[0].text)
    assert.deepEqual(Object.keys(first.metafile.inputs).sort(),['app.js','page-a.js'])
    assert.equal((await a.read('a')).default,'A')
    await assert.rejects(a.read('d/x'),/Module not found/)
    rmSync(join(dir,'page-a.js'))
    writeFileSync(join(dir,'page-b.js'),'export default "B"')
    const b=await load((await ctx.rebuild()).outputFiles[0].text)
    assert.equal((await b.read('b')).default,'B')
    await assert.rejects(b.read('a'),/Module not found/)
    assert.equal((await a.read('a')).default,'A')
  }finally{await ctx.dispose()}
})

test('equivalent patterns resolve once but still execute both arguments',async()=>{
  const files={'app.js':'export function both(next){return Promise.all([import("./p/"+next()+".js"),import("./p/"+next()+".js")])}','p/x.js':'export default 42'}
  const called=[]
  const r=await build({...esm,files,plugins:[{name:'trace',setup(api){
    api.onResolve({filter:/^\.\/p\//},args=>{called.push(args.path)})
  }}]})
  const {both}=await load(r.outputFiles[0].text)
  let n=0
  const [a,b]=await both(()=>{n++;return 'x'})
  assert.deepEqual(called,['./p/x.js'])
  assert.equal(n,2)
  assert.equal(a,b)
  assert.equal(a.default,42)
})

test('empty imports keep their own call-time failures and emit one source diagnostic',async()=>{
  const files={'app.js':'const π=1;\nexport const read=k=>import("./p/"+k+".js");export const again=n=>import("./p/"+n+".js")'}
  const r=buildSync({...esm,files,metafile:true})
  assert.equal(r.warnings.length,1)
  const [w]=r.warnings
  assert.equal(w.id,'empty-glob')
  assert.equal(w.text,'The glob pattern import("./p/**/*.js") did not match any files')
  assert.deepEqual([w.location.line,w.location.column,w.location.length],[2,28,14])
  const m=await load(r.outputFiles[0].text)
  await assert.rejects(m.read('x'),/Module not found/)
  await assert.rejects(m.again('x'),/Module not found/)
  assert.throws(()=>buildSync({...esm,files,logOverride:{'empty-glob':'error'},metafile:true}),/did not match/)
})

test('ordinary virtual file maps match dynamic imports without a metadata option',async()=>{
  const files={'app.js':'export const get=k=>import("./lib/"+k+".js")','lib/q.js':'export default 42'}
  const {get}=await load(buildSync({...esm,files}).outputFiles[0].text)
  assert.equal((await get('q')).default,42)
})

test('unknown leading components and dynamically scoped module bindings stay unresolved',()=>{
  const files={'app.js':'module.exports=function(obj,x){with(obj){return module.require("./item-"+x+".js")}}','item-q.js':'module.exports=42'}
  const {outputFiles}=buildSync({...esm,files,format:'cjs',metafile:true})
  const mod={}
  Function('module',outputFiles[0].text)(mod)
  assert.equal(mod.exports({module:{require:v=>v}},'q'),'./item-q.js')
  for(const arg of ['""+prefix+"./lib/"+name+".js"','\x60\x24{prefix}./lib/\x24{name}.js\x60']){
    const r=buildSync({...esm,metafile:true,files:{'app.js':'export function get(prefix,name){return import('+arg+')}','lib/a.js':'throw 0'}})
    assert.deepEqual(Object.keys(r.metafile.inputs),['app.js'])
    assert.match(r.outputFiles[0].text,/import\(/)
  }
})

test('empty glob ranges use original source bytes or omit unavailable positions',()=>{
  function check(file,code){
    const [w]=buildSync({...esm,entryPoints:[file],files:{[file]:code}}).warnings
    assert.equal(w.id,'empty-glob')
    return w.location
  }
  const pos=check('app.js','export const load=n0=>import("./dir/"+n\\u0030+".js")')
  assert.deepEqual([pos.column,pos.length],[29,22])
  assert.equal(check('app.jsx','const a=<div/>; export const load=n=>import("./dir/"+n+".js")'),null)
})
