import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {buildSync,printBundle} from '../index.mjs'

const options={entryPoints:['entry.js'],outdir:'out',bundle:true,format:'esm',write:false,splitting:true}
const relays={'a.js':'import "./b"','b.js':'import "./c"'}
test('empty import relays keep distinct async entry files and share the awaited body',()=>{
  const files={...relays,'entry.js':'import("./a");import("./b");import("./c");import("./entry");await 0','c.js':'await 0'}
  const printed=printBundle({...options,files}).outputFiles
  assert.deepEqual(printed.map(f=>f.path),['/out/entry.js','/out/c-DMBKURS2.js','/out/b-2IGVSUS7.js',
    '/out/a-3BAWOBN3.js','/out/chunk-QJYGFXJG.js','/out/chunk-GETF6B5C.js'])
  assert.deepEqual(printed.map(f=>f.text),[
    '// entry.js\nimport("./a-3BAWOBN3.js");\nimport("./b-2IGVSUS7.js");\nimport("./c-DMBKURS2.js");\nrequire_entry();\nawait 0;\n',
    'import "./chunk-GETF6B5C.js";\n',
    'import "./chunk-QJYGFXJG.js";\nimport "./chunk-GETF6B5C.js";\n',
    'import "./chunk-QJYGFXJG.js";\nimport "./chunk-GETF6B5C.js";\n',
    '', '// c.js\nawait 0;\n',
  ])
  const code=buildSync({...options,files}).outputFiles[0].text
  assert.match(code,/import\("\.\/entry\.js"\);/)
  assert.doesNotMatch(code,/require_entry/)
})

let serial=0
function start(t,files,probe) {
  const key='__splitAsync85_'+(++serial)
  const dir=mkdtempSync(join(tmpdir(),'async85-'))
  globalThis[key]=probe
  t.after(()=>{delete globalThis[key];rmSync(dir,{force:true,recursive:true})})
  const input=Object.fromEntries(Object.entries(files).map(([name,text])=>[name,text.replaceAll('probe','globalThis.'+key)]))
  const output=buildSync({...options,files:input,outExtension:{'.js':'.mjs'}}).outputFiles
  for(const file of output){
    assert.match(file.path,/^\/out\/[\w.-]+\.mjs$/)
    writeFileSync(join(dir,file.path.slice(5)),file.contents)
  }
  return {output,entry:import(pathToFileURL(join(dir,'entry.mjs')))}
}
test('self import waits for the original entry and relays retain independent namespaces', {timeout:5000},async t=>{
  let release,entered
  const ready=new Promise(r=>entered=r)
  const probe={events:[],gate:new Promise(r=>release=r),entered}
  const {entry,output}=start(t,{...relays,
    'entry.js':'probe.self=import("./entry");probe.open=()=>Promise.all([import("./a"),import("./b"),import("./c"),import("./a")]);probe.entered();await probe.gate;probe.events.push("entry")',
    'c.js':'probe.events.push("leaf");await 0',
  },probe)
  await Promise.race([ready,entry.then(()=>assert.fail('the entry finished before the gate opened'))])
  let settled=false
  probe.self.then(()=>settled=true)
  await new Promise(r=>setImmediate(r))
  assert.equal(settled,false)
  assert.deepEqual(probe.events,[])
  release()
  assert.equal(await entry,await probe.self)
  const [a,b,c,again]=await probe.open()
  assert.equal(a,again)
  assert.notEqual(a,b)
  assert.notEqual(b,c)
  assert.notEqual(a,c)
  assert.deepEqual(probe.events,['entry','leaf'])
  assert.equal(output.length,6)
})

test('repeated imports of empty relays share one failure and never re-evaluate the leaf',{timeout:5000},async t=>{
  const probe={runs:0,failure:{marker:true}}
  const {entry,output}=start(t,{...relays,
    'entry.js':'probe.open=()=>[import("./a"),import("./b"),import("./c")];await 0',
    'c.js':'probe.runs++;await Promise.reject(probe.failure)',
  },probe)
  await entry
  assert.equal(probe.runs,0)
  for(const item of await Promise.allSettled([...probe.open(),...probe.open()])){
    assert.equal(item.status,'rejected')
    assert.equal(item.reason,probe.failure)
  }
  assert.equal(probe.runs,1)
  assert.equal(output.length,6)
})

test('a static cycle with observable bodies keeps its original module boundaries',{timeout:5000},async t=>{
  const probe={events:[]}
  const {entry,output}=start(t,{
    'entry.js':'probe.open=()=>[import("./a"),import("./b")];await 0',
    'a.js':'import "./b";probe.events.push("a")',
    'b.js':'import "./a";await 0;probe.events.push("b")',
  },probe)
  await entry
  await Promise.all(probe.open())
  assert.deepEqual(probe.events.slice().sort(),['a','b'])
  assert.equal(output.length,3)
})

test('text inside a template cannot classify a used self import as an unused call',()=>{
  const files={...relays,'c.js':'await 0','entry.js':
    'import("./a");import("./b");import("./c");const text=`hello\n__rb_request3();\n`;show(text,import("./entry"));await 0'}
  for(const build of [printBundle,buildSync]) {
    const source=build({...options,files}).outputFiles[0].text
    assert.match(source,/`hello\n__rb_request3\(\);\n`/)
    assert.match(source,/show\(text, import\("\.\/entry\.js"\)\);/)
  }
})

test('a cycle of empty imports has no terminal leaf to share',{timeout:5000},async t=>{
  const probe={}
  const {entry,output}=start(t,{
    'entry.js':'probe.open=()=>Promise.all([import("./a"),import("./b")]);await 0',
    'a.js':'import "./b"',
    'b.js':'import "./a"',
  },probe)
  await entry
  const [a,b]=await probe.open()
  assert.notEqual(a,b)
  assert.equal(output.length,3)
})
