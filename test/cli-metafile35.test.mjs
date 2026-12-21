import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {realpathSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

test('CLI rejects stdout with a metafile before replacing any file',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'rb-meta-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const meta=join(cwd,'graph.json')
  writeFileSync(meta,'previous')
  writeFileSync(join(cwd,'app.js'),'send(1)')
  const run=(...args)=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),...args,'--metafile=graph.json'],
    {cwd,input:'send(2)',encoding:'utf8'})
  for(const args of [[],['--bundle'],['app.js']]) {
    const result=run(...args)
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.match(result.stderr,args.length?/Cannot use "metafile" without an output path/:/Invalid transform flag: "--metafile=graph.json"/)
    assert.equal(readFileSync(meta,'utf8'),'previous')
  }
  const result=run('app.js','--outfile=out.js')
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(readFileSync(meta,'utf8')).outputs['out.js'].bytes,9)
})
test('absolute CLI metadata keeps the output byte count and actual destination',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'rb-paths-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  writeFileSync(join(cwd,'app.js'),'send(1)')
  const run=(...args)=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),'app.js','--bundle','--format=cjs',
    '--outfile=out.js','--metafile=graph.json',...args],{cwd,encoding:'utf8'})
  const result=run('--abs-paths=metafile,code')
  assert.equal(result.status,0,result.stderr)
  const code=readFileSync(join(cwd,'out.js'),'utf8')
  const meta=JSON.parse(readFileSync(join(cwd,'graph.json'),'utf8'))
  const [key]=Object.keys(meta.outputs)
  assert.equal(key,join(realpathSync(cwd),'out.js'))
  assert.equal(meta.outputs[key].entryPoint,join(realpathSync(cwd),'app.js'))
  assert.equal(code,'// '+join(realpathSync(cwd),'app.js')+'\nsend(1);\n')
  assert.equal(meta.outputs[key].bytes,Buffer.byteLength(code))
  const invalid=run('--abs-paths=code,invalid')
  assert.equal(invalid.status,1)
  assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),code)
})
