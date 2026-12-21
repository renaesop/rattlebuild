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
