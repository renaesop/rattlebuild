import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as api from '../index.mjs'

function directory(t) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'rb-project-')))
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}))
  return dir
}

const evaluate=code=>{
  const mod={exports:{}}
  Function('module','exports','require',code)(mod,mod.exports,()=>{throw new Error('Unexpected external')})
  return mod.exports
}

test('async loader metadata is passed by identity, resolves once per edge, loads once per unique module',async()=>{
  const metadata={}
  const loads=[], resolved=[]
  const opts={bundle:true,format:'cjs',write:false,entryPoints:['app'],plugins:[{
    name:'test',
    async setup(build) {
      await Promise.resolve()
      build.onResolve({filter:/.*/},args=>{
        resolved.push([args.kind,args.importer,args.path])
        if(args.importer) assert.equal(args.pluginData,metadata)
        return {path:args.path,namespace:'sample',pluginData:metadata}
      })
      build.onLoad({filter:/.*/,namespace:'sample'},async args=>{
        assert.equal(args.pluginData,metadata)
        loads.push(args.path)
        if(args.path==='app') return {contents:'import a from "x y"; import b from "alt"; export default a + b',pluginData:metadata}
        if(args.path==='alt') return {contents:'export {default} from "x y"',pluginData:metadata}
        return {contents:'export default 21'}
      })
    }
  }]}
  const job=api.build(opts)
  opts.entryPoints[0]='changed'
  opts.plugins.length=0
  const {outputFiles:[file]}=await job
  assert.equal(evaluate(file.text).default,42)
  assert.deepEqual(loads,['app','x y','alt'])
  assert.deepEqual(resolved,[['entry-point','','app'],['import-statement','app','x y'],['import-statement','app','alt'],['import-statement','alt','x y']])
})

test('file builds use the working directory and never overwrite an input or follow a symlink output',async t=>{
  const dir=directory(t)
  fs.writeFileSync(path.join(dir,'app.ts'),'import {n} from "./lib"; export default n*2')
  fs.writeFileSync(path.join(dir,'lib.ts'),'export const n:number=21')
  const opts={absWorkingDir:dir,bundle:true,entryPoints:['app.ts'],format:'cjs',outfile:'out/demo.cjs'}
  for(const build of [api.build,api.buildSync]) {
    const {outputFiles:[file]}=await build({...opts,write:false,plugins:[]})
    assert.equal(file.path,path.join(dir,'out/demo.cjs'))
    assert.equal(evaluate(file.text).default,42)
    assert.equal(fs.existsSync(file.path),false)
  }
  await api.build(opts)
  assert.equal(evaluate(fs.readFileSync(path.join(dir,opts.outfile),'utf8')).default,42)
  await assert.rejects(api.build({...opts,outfile:'lib.ts'}),/overwrite|input/i)
  fs.symlinkSync('lib.ts',path.join(dir,'alias'))
  await assert.rejects(api.build({...opts,outfile:'alias'}),/output|symlink/i)
  assert.equal(fs.readFileSync(path.join(dir,'lib.ts'),'utf8'),'export const n:number=21')
})

test('a virtual graph cannot open a host file or write an output implicitly',async t=>{
  const dir=directory(t)
  fs.writeFileSync(path.join(dir,'private.js'),'export default 42')
  const opts={absWorkingDir:dir,files:{'app.js':'import "./private"'},entryPoints:['app.js'],plugins:[{name:'virtual',setup(){}}],bundle:true,outfile:'output.js'}
  await assert.rejects(api.build(opts),/resolve|Missing module/)
  await api.build({...opts,files:{'app.js':'export default 12'}})
  assert.equal(fs.existsSync(path.join(dir,'output.js')),false)
})

test('a canceled rebuild waits for its pending hook, reports cancellation once and never commits stale output',async t=>{
  const dir=directory(t)
  const out=path.join(dir,'result.js')
  fs.writeFileSync(out,'previous')
  let unblock, pending, first=true, disposed=0
  const started=new Promise(r=>pending=r), release=new Promise(r=>unblock=r)
  const events=[]
  const ctx=await api.context({entryPoints:['app'],outfile:out,plugins:[{name:'gate',setup(build){
    build.onResolve({filter:/.*/},()=>({path:'app',namespace:'app'}))
    build.onLoad({filter:/.*/},async()=>{
      if(first){first=false;pending();await release;return {contents:'stale()'}}
      return {contents:'fresh()'}
    })
    build.onEnd(result=>{events.push(result.errors.map(e=>e.text))})
    build.onDispose(()=>{disposed++})
  }}]})
  const old=ctx.rebuild()
  const second=ctx.rebuild()
  await started
  const canceled=ctx.cancel()
  unblock()
  await Promise.all([assert.rejects(old,/canceled/),assert.rejects(second,/canceled/),canceled])
  assert.equal(fs.readFileSync(out,'utf8'),'previous')
  await ctx.rebuild()
  assert.equal(fs.readFileSync(out,'utf8'),'fresh();\n')
  await Promise.all([ctx.dispose(),ctx.dispose()])
  await assert.rejects(ctx.rebuild(),/Cannot rebuild/)
  assert.equal(disposed,1)
  assert.deepEqual(events,[['The build was canceled'],[]])
})

test('lazy require, dynamic import, and distinct import attributes are observable at runtime',async()=>{
  const seen=[]
  const r=await api.build({bundle:true,format:'cjs',write:false,stdin:{contents:
    'import a from "one" with { type:"a" }; import b from "one" with { type:"b" }; export const pair=[a,b]; export function get(){return require("other")} export function later(){return import("third")}'},
    plugins:[{name:'loaded',setup(build){
      build.onResolve({filter:/.*/},args=>({path:args.path,namespace:'box'}))
      build.onLoad({filter:/.*/},args=>{
        seen.push([args.path,args.with.type])
        if(args.path==='one')return {contents:'export default '+JSON.stringify(args.with.type)}
        if(args.path==='other')return {contents:'mark();module.exports=42'}
        return {contents:'mark();export default 21'}
      })
    }}]})
  const mod={exports:{}}
  let calls=0
  Function('module','mark',r.outputFiles[0].text)(mod,()=>calls++)
  assert.deepEqual(mod.exports.pair,['a','b'])
  assert.equal(calls,0)
  assert.equal(mod.exports.get(),42)
  assert.equal(mod.exports.get(),42)
  assert.equal(calls,1)
  assert.equal((await mod.exports.later()).default,21)
  assert.equal(calls,2)
  assert.equal(seen.length,4)
})

test('extensionless inputs, configured output extensions and explicit overwrites',async t=>{
  const dir=directory(t)
  const file=path.join(dir,'main')
  fs.writeFileSync(file,'print(42)')
  const opts={absWorkingDir:dir,entryPoints:['main'],write:false,outdir:'build',outExtension:{'.js':'.mjs'}}
  const {outputFiles:[js]}=await api.build(opts)
  assert.equal(js.path,path.join(dir,'build/main.mjs'))
  assert.equal(js.text,'print(42);\n')
  await assert.rejects(api.build({...opts,loader:{'':'default'}}),/Do not know how to load path/)
  await assert.rejects(api.build({...opts,outExtension:{'.js':'./../../main'}}),/Invalid output extension/)
  await assert.rejects(api.build({...opts,allowOverwrite:'yes'}),/boolean/)
  await api.build({absWorkingDir:dir,entryPoints:['main'],outfile:'main',allowOverwrite:true})
  assert.equal(fs.readFileSync(file,'utf8'),'print(42);\n')
})

test('an invalid destination leaves earlier outputs intact and symlink parents cannot redirect writes',async t=>{
  const dir=directory(t)
  fs.writeFileSync(path.join(dir,'app.js'),'before()')
  fs.writeFileSync(path.join(dir,'one.js'),'one()')
  fs.writeFileSync(path.join(dir,'two.js'),'two()')
  fs.mkdirSync(path.join(dir,'elsewhere'))
  fs.symlinkSync('elsewhere',path.join(dir,'redirect'))
  await assert.rejects(api.build({absWorkingDir:dir,entryPoints:{app:'one.js','redirect/two':'two.js'},outdir:'.'}),/symlink/i)
  assert.equal(fs.readFileSync(path.join(dir,'app.js'),'utf8'),'before()')
  assert.equal(fs.existsSync(path.join(dir,'elsewhere/two.js')),false)
})

test('require of data modules returns the value and does not evaluate a lazy dependency twice',async()=>{
  const opts={files:{'a.js':'module.exports=[require("./x.json"), require("./readme.txt"), require("./x.json")]',
    'x.json':'{"value":42}', 'readme.txt':'text'},entryPoints:['a.js'],format:'cjs',plugins:[]}
  const [json,text,again]=evaluate((await api.build(opts)).outputFiles[0].text)
  assert.equal(json.value,42)
  assert.equal(text,'text')
  assert.equal(json,again)
})

test('stdin file builds and non-bundled contexts use the current contents on each rebuild',async t=>{
  const dir=directory(t)
  const file=path.join(dir,'stdin.js')
  await api.build({stdin:{contents:'throw 1'},outfile:file,write:true})
  assert.equal(fs.readFileSync(file,'utf8'),'throw 1;\n')
  const ctx=await api.context({entryPoints:[file],write:false,metafile:true,absWorkingDir:dir})
  t.after(()=>ctx.dispose())
  assert.equal((await ctx.rebuild()).metafile.inputs['stdin.js'].bytes,9)
  fs.unlinkSync(file)
  await assert.rejects(ctx.rebuild(),/resolve/)
  fs.writeFileSync(file,'throw 42')
  const result=await ctx.rebuild()
  assert.equal(result.outputFiles[0].text,'throw 42;\n')
  assert.equal(result.metafile.inputs['stdin.js'].bytes,8)
})

test('watch mode removes its own invalid output, preserves external edits, and recovers after input deletion', {timeout:8000},async t=>{
  const dir=directory(t)
  const input=path.join(dir,'entry.js'), output=path.join(dir,'out.js')
  fs.writeFileSync(input,'throw 1')
  let done
  const next=async change=>{
    const event=new Promise(resolve=>done=resolve)
    await change()
    return await event
  }
  const ctx=await api.context({entryPoints:[input],outfile:output,plugins:[{
    name:'signal',setup(b){b.onEnd(result=>{done(result.errors.map(e=>e.text))})},
  }]})
  t.after(()=>ctx.dispose())
  assert.deepEqual(await next(()=>ctx.watch()),[])
  assert.equal(fs.readFileSync(output,'utf8'),'throw 1;\n')
  assert.deepEqual(await next(()=>fs.writeFileSync(input,'throw 1 2')),['Expected ";" but found "2"'])
  assert.equal(fs.existsSync(output),false)
  assert.deepEqual(await next(()=>fs.writeFileSync(input,'throw 3')),[])
  fs.writeFileSync(output,'user edit')
  const errors=await next(()=>fs.unlinkSync(input))
  assert.equal(errors.length,1)
  assert.equal(fs.readFileSync(output,'utf8'),'user edit')
  assert.deepEqual(await next(()=>fs.writeFileSync(input,'throw 4')),[])
  assert.equal(fs.readFileSync(output,'utf8'),'throw 4;\n')
  await ctx.dispose()
  await assert.rejects(ctx.watch(),/Cannot watch/)
})

test('plugin watchFiles recovers from a missing input reported as a loader error', {timeout:6000},async t=>{
  const dir=directory(t)
  const file=path.join(dir,'value')
  const trace=[]
  let changed
  const ctx=await api.context({entryPoints:['virtual'],write:false,plugins:[{name:'watch',setup(b){
    b.onResolve({filter:/.*/},()=>({path:'main',namespace:'virtual'}))
    b.onLoad({filter:/.*/},()=>fs.existsSync(file)?{contents:'answer(42)',watchFiles:[file]}:
      {errors:[{text:'missing'}],watchFiles:[file]})
    b.onEnd(result=>{
      trace.push(result.errors[0]?.text??result.outputFiles[0].text)
      changed()
    })
  }}]})
  t.after(()=>ctx.dispose())
  const start=new Promise(r=>changed=r)
  await ctx.watch()
  await start
  const recovered=new Promise(r=>changed=r)
  fs.writeFileSync(file,'ok')
  await recovered
  assert.deepEqual(trace,['missing','answer(42);\n'])
})

test('file source maps refer to the source relative to the generated map',async t=>{
  const dir=directory(t)
  fs.writeFileSync(path.join(dir,'entry.js'),'exports.x=42')
  for(const sourcemap of [true,'linked','external','inline','both']) {
    const {outputFiles}=await api.build({entryPoints:['entry.js'],absWorkingDir:dir,outfile:'lib/app.js',write:false,sourcemap})
    const code=outputFiles.at(-1).text
    if(sourcemap!== 'inline') {
      const map=JSON.parse(outputFiles[0].text)
      assert.deepEqual(map.sources,['../entry.js'])
      assert.deepEqual(map.sourcesContent,['exports.x=42'])
    }
    if(sourcemap==='inline'||sourcemap==='both') {
      const data=code.split('base64,')[1]
      assert.deepEqual(JSON.parse(Buffer.from(data,'base64')).sources,['../entry.js'])
    } else if(sourcemap==='external') assert.doesNotMatch(code,/sourceMappingURL/)
    else assert.match(code,/\/\/# sourceMappingURL=app\.js\.map\n$/)
  }
})

test('linked source maps carry original UTF-16 positions across module wrappers and plugin namespaces',async()=>{
  const {SourceMap}=await import('node:module')
  for(const minifyWhitespace of [false,true]) {
    const {outputFiles:[map,file]}=await api.build({
      files:{'src/main.ts':'import "demo"\nentry(21)'},entryPoints:['src/main.ts'],outfile:'out/bundle.js',
      bundle:true,format:'iife',minifyWhitespace,sourcemap:true,plugins:[{name:'demo',setup(b){
        b.onResolve({filter:/^demo$/},()=>({path:'dep',namespace:'example'}))
        b.onLoad({filter:/.*/,namespace:'example'},()=>({contents:'\n  marker("🚀"); run(42)'}))
      }}],
    })
    const parsed=JSON.parse(map.text)
    assert.deepEqual(parsed.sources,['example:dep','../src/main.ts'])
    const lookup=new SourceMap(parsed)
    for(const [word,source,line,column] of [['marker(','example:dep',1,2],['run(','example:dep',1,16],['entry(','../src/main.ts',1,0]]) {
      const index=file.text.indexOf(word)
      assert.notEqual(index,-1)
      const before=file.text.slice(0,index).split('\n')
      const at=lookup.findEntry(before.length-1,before.at(-1).length)
      assert.deepEqual([at.originalSource,at.originalLine,at.originalColumn],[source,line,column])
    }
  }
})

test('a plugin side effect flag drops only unused edges and reports a side-effect-only import',async()=>{
  const seen=[]
  const result=await api.build({bundle:true,format:'esm',write:false,stdin:{contents:'import "./noop"; import "./run"'},
    plugins:[{name:'fixture',setup(b){
      b.onResolve({filter:/.*/},a=>({path:a.path,namespace:'demo',sideEffects:a.path!=='./noop'}))
      b.onLoad({filter:/.*/},a=>({contents:a.path==='./noop'?'skipped()':'run()'}))
    }}]})
  assert.equal(result.outputFiles[0].text,'// demo:./run\nrun();\n')
  Function('run',result.outputFiles[0].text)(()=>seen.push('ran'))
  assert.deepEqual(seen,['ran'])
  assert.equal(result.warnings.length,1)
  assert.equal(result.warnings[0].text,'Ignoring this import because "demo:./noop" was marked as having no side effects by plugin "fixture"')
})
