import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createRequire} from 'node:module'

const cli = resolve('bin/rattlebuild.mjs')
const run = (args,input,cwd) => spawnSync(process.execPath,[cli,...args],{input,cwd,encoding:'utf8'})

test('command line transforms stdin and bundles relative files to disk',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rattlebuild-cli-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const stdin=run(['--loader=ts','--minify'],'let n: number = 42',dir)
  assert.equal(stdin.status,0,stdin.stderr)
  assert.equal(stdin.stdout,'let n=42;\n')
  writeFileSync(join(dir,'main.ts'),'import {n} from "./value"; export default n*2')
  writeFileSync(join(dir,'value.ts'),'export const n:number = 21')
  const built=run(['main.ts','--bundle','--format=cjs','--outfile=out/bundle.cjs','--metafile=meta.json'],'',dir)
  assert.equal(built.status,0,built.stderr)
  assert.equal(createRequire(import.meta.url)(join(dir,'out/bundle.cjs')).default,42)
  assert.equal(JSON.parse(readFileSync(join(dir,'meta.json'),'utf8')).outputs['out/bundle.cjs'].entryPoint,'main.ts')
})

test('JSX loader diagnostics show the CLI flag for a JavaScript entry',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rattlebuild-jsx-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'main.js'),'<View/>')
  const error=run(['main.js'],'',dir)
  assert.equal(error.status,1)
  assert.match(error.stderr,/--loader:\.js=jsx/)
  const result=run(['main.js','--loader:.js=jsx'],'',dir)
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stdout,/createElement\(View/)
})

test('CLI failures preserve previous output and refuse links outside the project',t=>{
  const dir=mkdtempSync(join(tmpdir(),'rattlebuild-cli-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd=join(dir,'project')
  mkdirSync(cwd)
  writeFileSync(join(dir,'outside.js'),'export default 42')
  symlinkSync('../outside.js',join(cwd,'external.js'))
  writeFileSync(join(cwd,'out.js'),'previous')
  for (const input of ['export default ', 'import "./external.js"', 'import "../outside.js"']) {
    const result=run(['--bundle','--outfile=out.js'],input,cwd)
    assert.notEqual(result.status,0)
    assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),'previous')
  }
  assert.notEqual(run(['out.js','--outfile=out.js'],'',cwd).status,0)
  assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),'previous')
})
