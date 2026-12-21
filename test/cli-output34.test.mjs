import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

test('CLI assets preserve exact bytes, including copied files with a JavaScript extension',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'rb-asset-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const run=(...args)=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),...args],{cwd,input:''})
  const file=name=>join(cwd,name)
  const bytes=Uint8Array.of(0,255,128)
  writeFileSync(file('raw.js'),bytes)
  writeFileSync(file('app.ts'),'import value from "./raw.js";send(value)')
  for(const loader of ['file','copy']){
    const result=run('--loader:.js='+loader,'--outdir=dist','--metafile=meta.json','--bundle',
      loader==='copy'?'raw.js':'app.ts')
    assert.equal(result.status,0,result.stderr.toString())
    const meta=JSON.parse(readFileSync(file('meta.json'),'utf8'))
    const path=Object.keys(meta.outputs).find(name=>name.startsWith('dist/raw'))
    assert.deepEqual([...readFileSync(file(path))],[0,255,128])
    assert.equal(meta.outputs[path].bytes,3)
  }
  const out=run('raw.js','--loader:.js=copy')
  assert.equal(out.status,0,out.stderr.toString())
  assert.deepEqual([...out.stdout],[0,255,128])
  writeFileSync(file('source.ts'),'let n: number=5')
  assert.equal(run('source.ts','--minify-whitespace').stdout.toString(),'let n=5;\n')
})
