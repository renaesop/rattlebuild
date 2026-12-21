import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,symlinkSync,rmSync,unlinkSync} from 'node:fs'
import {join,resolve,dirname,delimiter} from 'node:path'
import {tmpdir} from 'node:os'
import {build,buildSync,context} from '../index.mjs'

function fixture(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rb-alias-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'app')
  function at(name){return join(root,name)}
  function write(name,source){
    mkdirSync(dirname(at(name)),{recursive:true})
    writeFileSync(at(name),source)
  }
  function link(name,to,type='file'){
    mkdirSync(dirname(at(name)),{recursive:true})
    symlinkSync(to,at(name),type)
  }
  const cmd=resolve('bin/rattlebuild.mjs')
  const run=(...args)=>spawnSync(process.execPath,[cmd,'main.js','--bundle','--format=cjs',...args],
    {encoding:'utf8',cwd:root,env:{...process.env,NODE_PATH:['missing','lib'].join(delimiter)}})
  const opts={absWorkingDir:root,entryPoints:['main.js'],bundle:true,write:false,format:'cjs',metafile:true}
  return {at,write,link,run,opts}
}

function value(code){
  const module={exports:{}}
  Function('module','exports',code)(module,module.exports)
  return module.exports
}

test('CLI resolves dependencies from real file and directory targets unless explicitly preserved',t=>{
  const {at,write,link,run}=fixture(t)
  write('main.js','module.exports=[require("one"),require("two"),require("three")]')
  write('registry/pkg/index.js','module.exports=require("chosen")')
  write('registry/node_modules/chosen/index.js','module.exports="physical"')
  write('node_modules/chosen/index.js','module.exports="logical"')
  link('node_modules/one','../registry/pkg','dir')
  link('node_modules/two/index.js',at('registry/pkg/index.js'))
  link('node_modules/three','one','dir')
  for(const [flags,expected] of [[[],'physical'],[['--preserve-symlinks'],'logical'],[['--preserve-symlinks=false'],'physical']]){
    const r=run(...flags)
    assert.equal(r.status,0,r.stderr)
    assert.deepEqual(value(r.stdout),[expected,expected,expected])
  }
})

test('disk builds unify module instances and retain logical inputs in preserve mode',async t=>{
  const {opts,write,link}=fixture(t)
  write('main.js','module.exports=require("./target")===require("./other")')
  write('target.js','module.exports={}')
  link('other.js','target.js')
  for(const fn of [build,buildSync]){
    const unified=await fn(opts)
    assert.equal(value(unified.outputFiles[0].text),true)
    assert.deepEqual(Object.keys(unified.metafile.inputs).sort(),['main.js','target.js'])
    const separate=await fn({...opts,preserveSymlinks:true})
    assert.equal(value(separate.outputFiles[0].text),false)
    assert.deepEqual(Object.keys(separate.metafile.inputs).sort(),['main.js','other.js','target.js'])
  }
  await assert.rejects(build({...opts,preserveSymlinks:'true'}),/boolean preserveSymlinks/)
})

test('rebuild resolves a replaced link again after a missing target',async t=>{
  const {at,opts,write,link}=fixture(t)
  write('main.js','module.exports=require("./alias")')
  write('a.js','module.exports=require("./alias")===require("./a")')
  write('b.js','module.exports=2')
  link('alias.js','a.js')
  const ctx=await context(opts)
  try {
    assert.equal(value((await ctx.rebuild()).outputFiles[0].text),true)
    unlinkSync(at('alias.js'))
    await assert.rejects(ctx.rebuild(),/Could not resolve/)
    link('alias.js','b.js')
    assert.equal(value((await ctx.rebuild()).outputFiles[0].text),2)
  } finally {await ctx.dispose()}
})

test('CLI searches NODE_PATH after local dependencies and rejects escaping links in either mode',t=>{
  const {at,write,link,run}=fixture(t)
  write('main.js','module.exports=require("item")')
  write('lib/item.js','module.exports=40')
  assert.equal(value(run().stdout),40)
  write('node_modules/item.js','module.exports=42')
  assert.equal(value(run().stdout),42)
  write('../private.js','module.exports=100')
  write('prev.js','previous')
  write('main.js','module.exports=require("bridge")')
  link('lib/bridge.js','inside.js')
  link('lib/inside.js','../../private.js')
  for(const flags of [[],['--preserve-symlinks=true']]){
    const r=run(...flags,'--outfile=prev.js')
    assert.notEqual(r.status,0)
    assert.match(r.stderr,/Invalid input path/)
    assert.equal(readFileSync(at('prev.js'),'utf8'),'previous')
  }
})
