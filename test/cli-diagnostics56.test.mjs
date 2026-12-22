import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {buildSync,transformSync} from '../index.mjs'

const icon=process.platform==='win32'?'X':'✘'
function workspace(t) {
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'rb-cli-')))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const write=(name,text)=>writeFileSync(join(cwd,name),text)
  const read=name=>readFileSync(join(cwd,name),'utf8')
  const run=(...args)=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),...args],{cwd,input:'',encoding:'utf8'})
  return {cwd,run,write,read}
}

test('analysis accounts for bytes as written and does not replace metadata',t=>{
  const {write,read,run}=workspace(t)
  write('in.js','let x = 1 + 2')
  const normal=run('in.js','--analyze','--outfile=node.js','--metafile=data.json')
  assert.equal(normal.status,0,normal.stderr)
  assert.equal(normal.stdout,'')
  assert.equal(normal.stderr,'\n  node.js   15b   100.0%\n   └ in.js  15b   100.0%\n\n')
  assert.equal(read('node.js'),'let x = 1 + 2;\n')
  assert.equal(JSON.parse(read('data.json')).outputs['node.js'].bytes,15)
  const verbose=run('--analyze=verbose','in.js','--outfile=node.js','--log-level=silent')
  assert.equal(verbose.status,0)
  assert.equal(verbose.stderr,'\n  node.js ── 15b ── 100.0%\n   └ in.js ─ 15b ── 100.0%\n\n')
})

test('bad CLI flags distinguish build from transform and leave previous outputs intact',t=>{
  const {run,read,write}=workspace(t)
  write('in.js','let x=2')
  write('out.js','previous')
  for(const [args,text] of [
    [['--analyze'],'Invalid transform flag: "--analyze"'],
    [['--bundle','--analyze=other'],'Invalid build flag: "--analyze=other"'],
    [['--wrong','--analyze','in.js','--outfile=out.js'],'Invalid build flag: "--wrong"'],
    [["'--minify'",'in.js'],"Unexpected single quote character before flag: '--minify'\n\n  This typically happens when attempting to use single quotes to quote arguments with a shell that doesn't recognize single quotes. Try using double quote characters to quote arguments instead."],
  ]) {
    const result=run(...args)
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.equal(result.stderr,icon+' [ERROR] '+text+'\n\n')
    assert.equal(read('out.js'),'previous')
  }
  assert.equal(run('--analyze','--log-level=silent').stderr,'')
})

test('failed resolutions point at the literal in the original UTF-8 input',()=>{
  for(const [source,column,len] of [
    ['import "./missing"',7,11],
    ['/*π*/ require("./missing")',15,11],
    ['import("./\\x6dissing")',7,14],
    ['export * from "./missing"',14,11],
  ]){
    assert.throws(()=>buildSync({entryPoints:['e.js'],files:{'e.js':source},bundle:true,write:false}),e=>{
      const [error]=e.errors
      assert.equal(error.text,'Could not resolve "./missing"')
      assert.deepEqual(error.location,{file:'e.js',namespace:'file',line:1,column,length:len,lineText:source,suggestion:''})
      return true
    })
  }
})

test('CLI import failures include excerpts without reading outside the working directory',t=>{
  const {write,run,cwd}=workspace(t)
  write('in.js','import "./absent"')
  const result=run('in.js','--bundle','--abs-paths=log')
  assert.equal(result.status,1)
  assert.equal(result.stderr,icon+' [ERROR] Could not resolve "./absent"\n\n    '+join(cwd,'in.js')+':1:7:\n      1 │ import "./absent"\n        ╵        ~~~~~~~~~~\n\n')
  write('file.js','throw 1')
  for(const specifier of ['./file.js/no','/file.js']) {
    write('in.js','import "'+specifier+'"')
    const result=run('in.js','--bundle')
    assert.equal(result.status,1)
    assert.ok(result.stderr.startsWith(icon+' [ERROR] Could not resolve "'+specifier+'"\n\n    in.js:1:7:\n'),result.stderr)
  }
})

test('direct eval warning follows module context and log overrides',()=>{
  const code='export const value=eval("2+2")'
  function bundle(source,options={}) {
    return buildSync({entryPoints:['entry.js'],files:{'entry.js':source},bundle:true,write:false,...options})
  }
  const [w]=bundle(code).warnings
  assert.deepEqual([w.id,w.location.column,w.notes[0].location,w.notes[0].text],
    ['direct-eval',19,null,'You can read more about direct eval and bundling here: https://esbuild.github.io/link/direct-eval'])
  assert.deepEqual(bundle(code,{logOverride:{'direct-eval':'silent'}}).warnings,[])
  assert.throws(()=>bundle(code,{logOverride:{'direct-eval':'error'}}),/Using direct eval/)
  assert.deepEqual(transformSync(code).warnings,[])
  for(const source of ['eval("1")','export const x=(0,eval)("1")','export const y=obj.eval("2")']){
    assert.deepEqual(bundle(source).warnings,[])
  }
})

test('JSX quote diagnostics offer only applicable XML and JS replacements',()=>{
  for(const [src,entity,fix] of [
    ['<A foo="a\\"b\\""/>','&quot;','{"a\\"b\\""}'],
    ["<A foo='a\\'b\\''/>",'&apos;',"{'a\\'b\\''}"],
    ['<A foo="a\\"b\\"/>','&quot;',null]
  ]) {
    assert.throws(()=>transformSync(src,{loader:'jsx'}),e=>{
      const [error]=e.errors
      assert.equal(error.text,'Unexpected backslash in JSX element')
      assert.equal(error.location.column,12)
      const notes=[[9,2,entity]]
      if(fix) notes.push([7,8,fix])
      assert.deepEqual(error.notes.map(({location:l})=>[l.column,l.length,l.suggestion]),notes)
      return true
    })
  }
  for(const src of ['<A foo="a\\"/>','<A foo="a\\" bar="b"/>','<A foo={"a\\"b\\""}/>']) {
    assert.deepEqual(transformSync(src,{loader:'jsx'}).warnings,[])
  }
})

test('tsconfig diagnostics track the original JSON string across comments and extends arrays',()=>{
  const config='{\n  /* 字 */ "extends": ["./valid", "no\\u0070e"],\n  "compilerOptions": {"target": "ES2022"},\n}'
  const base='{"unused":{"target":"1"}, "compilerOptions":{"target":"1"}}'
  const options={entryPoints:['in.ts'],bundle:true,write:false,files:{'in.ts':'let v=1','tsconfig.json':config,'valid.json':base}}
  const {warnings}=buildSync(options)
  assert.deepEqual(warnings.map(w=>[w.id,w.text,w.location?.file,w.location?.line,w.location?.column,w.location?.length]),[
    ['tsconfig.json','Unrecognized target environment "1"','valid.json',1,54,3],
    ['tsconfig.json','Cannot find base config file "nope"','tsconfig.json',2,35,11]
  ])
  assert.deepEqual(buildSync({...options,logOverride:{'tsconfig.json':'silent'}}).warnings,[])
  assert.throws(()=>buildSync({...options,logOverride:{'tsconfig.json':'error'}}),/valid\.json:1:54: ERROR: Unrecognized target/)
})

test('a base config path ending in a directory reports the requesting string and preserves output',t=>{
  const {run,write,read,cwd}=workspace(t)
  write('in.ts','let a = 1')
  write('out.js','previous')
  write('tsconfig.json','{"extends":"./bad.json"}')
  mkdirSync(join(cwd,'bad.json'))
  const result=run('in.ts','--outfile=out.js')
  assert.equal(result.status,1)
  assert.equal(result.stderr,icon+' [ERROR] Cannot read file "bad.json": is a directory\n\n    tsconfig.json:1:11:\n      1 │ {"extends":"./bad.json"}\n        ╵            ~~~~~~~~~~~~\n\n')
  assert.equal(read('out.js'),'previous')
})

test('a missing absolute import never invokes the virtual provider outside its root',()=>{
  const reads=[]
  assert.throws(()=>buildSync({entryPoints:['app.js'],absWorkingDir:resolve('virtual-root'),
    files:{'app.js':'import "/other.js"','package.json':'{}'},readFile(path){reads.push(path)},bundle:true,write:false}),/Could not resolve "\/other\.js"/)
  assert.deepEqual(reads,[])
})
