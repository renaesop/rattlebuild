import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {buildSync,context,printBundle} from '../index.mjs'

const options={entryPoints:['ui/app.js'],outdir:'out',bundle:true,format:'esm',write:false}
const source='send(n=>require("../items/"+n+".json"),n=>import(`../items/${n}.json`))'
const missing=[
  'Could not resolve require("../items/**/*.json")',
  'Could not resolve import("../items/**/*.json")',
]
const empty=[
  'The glob pattern require("../items/**/*.json") did not match any files',
  'The glob pattern import("../items/**/*.json") did not match any files',
]
function unresolved(error) {
  assert.deepEqual(error.errors.map(e=>e.text),missing)
  assert.deepEqual(error.errors.map(({location:p})=>[p.file,p.line,p.column,p.length]),[
    ['ui/app.js',1,16,21],['ui/app.js',1,49,20]
  ])
  assert.deepEqual(error.warnings,[])
  return true
}

test('the internal file map has inferred directories, while public virtual inputs can have empty ones',()=>{
  const files={'ui/app.js':source+';send(n=>import("../items/"+n+".json"))','items-extra/file.json':'{}'}
  assert.throws(()=>printBundle({...options,files,logOverride:{'empty-glob':'silent'}}),unresolved)
  assert.deepEqual(buildSync({...options,files}).warnings.map(w=>w.text),empty)
  files['items/nested/file.txt']=''
  const result=printBundle({...options,files})
  assert.deepEqual(result.warnings.map(w=>w.text),empty)
  assert.deepEqual(result.warnings.map(w=>w.id),['empty-glob','empty-glob'])
})

test('a split entry with no matching chunks shares empty dispatch tables, preserving each call',async()=>{
  const files={'ui/app.js':'send(n=>require("../items/"+n+".json"),n=>import("../items/"+n+".json"),'+
    'f=>import(`../items/${f()}.json`))','items/x.js':'throw 1'}
  for(const splitting of [true,false]){
    const build={...options,files,splitting}
    const result=printBundle(build)
    assert.deepEqual(result.warnings.map(w=>w.text),empty)
    const text=result.outputFiles[0].text
    assert.ok(text.includes('var globRequire_items_json = __glob({});'))
    assert.ok(text.includes('var globImport_items_json = __glob({});'))
    assert.equal(text.split(' = __glob(').length,3)
    const {outputFiles}=buildSync(build)
    assert.equal(outputFiles.length,1)
    let api
    Function('send',outputFiles[0].text)((...values)=>{api=values})
    assert.throws(()=>api[0]('x'),/Module not found in bundle: \.\.\/items\/x\.json/)
    await assert.rejects(api[1]('y'),/Module not found in bundle: \.\.\/items\/y\.json/)
    let count=0
    await assert.rejects(api[2](()=>{count++;return 'z'}),/Module not found in bundle: \.\.\/items\/z\.json/)
    assert.equal(count,1)
  }
})

test('directory providers distinguish missing, empty and inaccessible paths and never receive escapes',()=>{
  const files={'ui/app.js':source}
  const readFile=()=>undefined
  const build=()=>buildSync({...options,files,readFile,absWorkingDir:resolve('fixture')})
  const calls=[]
  readFile.readDir=dir=>{calls.push(dir);return []}
  assert.deepEqual(build().warnings.map(w=>w.text),empty)
  assert.deepEqual([...new Set(calls)],['items'])
  readFile.readDir=()=>undefined
  assert.throws(build,unresolved)
  const nested={name:'sub',isFile:()=>false,isDirectory:()=>true,isSymbolicLink:()=>false}
  readFile.readDir=dir=>{
    if(dir==='items')return [nested]
    throw Object.assign(new Error('disappeared'),{code:'ENOENT'})
  }
  assert.deepEqual(build().warnings.map(w=>w.text),empty)
  readFile.readDir=()=>{throw Object.assign(new Error('blocked directory'),{code:'EACCES'})}
  assert.throws(build,/blocked directory/)
  files['ui/app.js']='send(n=>require("../../outside/"+n))'
  calls.length=0
  readFile.readDir=dir=>{calls.push(dir);return []}
  assert.throws(build,/escapes working directory/)
  assert.deepEqual(calls,[])
})

test('an on-disk directory can appear and disappear between rebuilds, including in the CLI',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'rb-glob-'))
  const path=name=>join(cwd,name)
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  mkdirSync(path('ui'))
  writeFileSync(path('ui/app.js'),source)
  const cli=()=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),'ui/app.js','--bundle'],
    {cwd,input:'',encoding:'utf8',timeout:10000})
  const ctx=await context({...options,absWorkingDir:cwd})
  try {
    await assert.rejects(ctx.rebuild(),unresolved)
    const absent=cli()
    assert.equal(absent.status,1)
    assert.ok(absent.stderr.includes(missing[0]))
    mkdirSync(path('items'))
    assert.deepEqual((await ctx.rebuild()).warnings.map(w=>w.text),empty)
    const available=cli()
    assert.equal(available.status,0,available.stderr)
    assert.ok(available.stderr.includes('[empty-glob]'))
    mkdirSync(path('items/sub'))
    writeFileSync(path('items/sub/data.json'),'{"answer":42}')
    const found=await ctx.rebuild()
    assert.deepEqual(found.warnings,[])
    let read
    Function('send',found.outputFiles[0].text)(fn=>{read=fn})
    assert.equal(read('sub/data').answer,42)
    rmSync(path('items'),{recursive:true})
    await assert.rejects(ctx.rebuild(),unresolved)
    if(process.platform!=='win32'){
      symlinkSync('ui',path('items'),'dir')
      const invalid=cli()
      assert.equal(invalid.status,1)
      assert.match(invalid.stderr,/Invalid input path/)
    }
  }finally{await ctx.dispose()}
})
