import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync,rmSync} from 'node:fs'
import {join,resolve,dirname} from 'node:path'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'

function project(t) {
  const root=mkdtempSync(join(tmpdir(),'rb-command-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=name=>join(root,'app',name)
  function write(name,text) {
    mkdirSync(dirname(file(name)),{recursive:true})
    writeFileSync(file(name),text)
  }
  function run(...args) {
    return spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),...args],{input:'',cwd:file(''),encoding:'utf8'})
  }
  return {file,write,run}
}

test('CLI connects packages, module formats, binary assets and output extension mapping',t=>{
  const {file,write,run}=project(t)
  write('node_modules/dep/package.json','{"exports":{"development":"./dev.js","default":"./prod.js"}}')
  write('node_modules/dep/dev.js','module.exports=21')
  write('node_modules/dep/prod.js','module.exports=-1')
  write('in.ts','import n from "dep"; import b from "./raw.bin"; import {basename} from "node:path"; export const value=[n*2,b[1],basename("foo/bar")]')
  write('raw.bin',new Uint8Array([0,255,254]))
  write('other.js','module.exports=42')
  const result=run('--conditions=development','--loader:.bin=binary','--platform=node','--bundle',
    'in.ts','other.js','--out-extension:.js=.cjs','--outdir=dist','--metafile=meta.json')
  assert.equal(result.status,0,result.stderr)
  const require=createRequire(import.meta.url)
  assert.deepEqual(require(file('dist/in.cjs')).value,[42,255,'bar'])
  assert.equal(require(file('dist/other.cjs')),42)
  assert.equal(JSON.parse(readFileSync(file('meta.json'),'utf8')).outputs['dist/in.cjs'].entryPoint,'in.ts')
})

test('CLI prints banners and footers and keeps source map positions after adding a banner',t=>{
  const {write,file,run}=project(t)
  write('entry.ts','export const n: number=21')
  const result=run('entry.ts','--outfile=lib/out.js','--banner:js=// example','--footer:js=// end','--sourcemap')
  assert.equal(result.status,0,result.stderr)
  assert.equal(readFileSync(file('lib/out.js'),'utf8'),'// example\nexport const n = 21;\n// end\n//# sourceMappingURL=out.js.map\n')
  const map=JSON.parse(readFileSync(file('lib/out.js.map'),'utf8'))
  assert.deepEqual(map.sources,['../entry.ts'])
  assert.match(map.mappings,/^;AAAA/)
})

test('CLI confines package paths and symlinks and preserves all existing outputs on failure',t=>{
  const {write,file,run}=project(t)
  write('src.js','import "pkg"')
  write('../outside.js','throw 42')
  write('out.js','previous')
  write('node_modules/pkg/package.json','{"main":"../../../outside.js"}')
  assert.notEqual(run('src.js','--bundle','--outfile=out.js').status,0)
  assert.equal(readFileSync(file('out.js'),'utf8'),'previous')
  write('node_modules/pkg/package.json','{"main":"linked.js"}')
  symlinkSync('../../../outside.js',file('node_modules/pkg/linked.js'))
  assert.notEqual(run('src.js','--bundle','--outfile=out.js').status,0)
  assert.equal(readFileSync(file('out.js'),'utf8'),'previous')
  write('a.js','print(1)')
  write('b.js','print(2)')
  symlinkSync('..',file('alias'))
  assert.notEqual(run('out=a.js','alias/b=b.js','--outdir=.').status,0)
  assert.equal(existsSync(file('../b.js')),false)
  assert.equal(readFileSync(file('out.js'),'utf8'),'previous')
})

test('CLI binary modules have exact-length buffers without Uint8Array.fromBase64',t=>{
  const {file,write,run}=project(t)
  write('app.js','import data from "./in.bin";module.exports=data')
  write('in.bin',new Uint8Array([0,255,128,1,0]))
  const require=createRequire(import.meta.url)
  for(const platform of ['browser','node']){
    const output=platform+'.cjs'
    const result=run('app.js','--bundle','--platform='+platform,'--loader:.bin=binary','--supported:from-base64=false',
      '--format=cjs','--outfile='+output)
    assert.equal(result.status,0,result.stderr)
    assert.doesNotMatch(readFileSync(file(output),'utf8'),/fromBase64/)
    const bytes=require(file(output))
    assert.ok(bytes instanceof Uint8Array)
    assert.deepEqual([...bytes],[0,255,128,1,0])
    assert.equal(bytes.buffer.byteLength,5)
  }
})

test('CLI log overrides honor silence, warnings and errors before writing outputs',t=>{
  const {file,write,run}=project(t)
  write('in.js','console.log({key:1,key:2})')
  write('dist.js','old')
  const error=run('in.js','--outfile=dist.js','--log-override:duplicate-object-key=error')
  assert.notEqual(error.status,0)
  assert.match(error.stderr,/Duplicate key "key" in object literal/)
  assert.equal(readFileSync(file('dist.js'),'utf8'),'old')
  const quiet=run('in.js','--outfile=dist.js','--log-override:duplicate-object-key=error','--log-level=silent')
  assert.equal(quiet.status,1)
  assert.equal(quiet.stderr,'')
  assert.equal(readFileSync(file('dist.js'),'utf8'),'old')
  for (const arg of ['--log-override:duplicate-object-key=bad','--log-override:=warning','--log-level=bad']){
    assert.notEqual(run('in.js',arg).status,0)
  }
  const visible=run('in.js','--log-override:duplicate-object-key=warning')
  assert.equal(visible.status,0,visible.stderr)
  assert.match(visible.stderr,/Duplicate key "key" in object literal \[duplicate-object-key\]/)
  for(const arg of ['--log-level=error','--log-level=silent','--log-override:duplicate-object-key=silent']){
    const {stderr,status}=run('in.js',arg)
    assert.equal(status,0,stderr)
    assert.equal(stderr,'')
  }
})

test('ES5 CLI bundle helpers keep module getters and legacy IIFE syntax',t=>{
  const {file,write,run}=project(t)
  write('entry.js','import {get,inc} from "./counter";inc();module.exports=get()')
  write('counter.js','var n=41;export function inc(){n++}export function get(){return n}')
  const result=run('--target=es5','entry.js','--bundle','--platform=node','--outfile=legacy.cjs')
  assert.equal(result.status,0,result.stderr)
  const code=readFileSync(file('legacy.cjs'),'utf8')
  assert.doesNotMatch(code,/=>|\b(?:let|const)\b|get \[/)
  assert.equal(createRequire(import.meta.url)(file('legacy.cjs')),42)
  write('main.js','console.log(42)')
  const browser=run('--bundle','--target=es5','main.js')
  assert.equal(browser.status,0,browser.stderr)
  assert.match(browser.stdout,/^\(function\s*\(/)
})
