import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {buildSync} from '../index.mjs'

function fixture(t){
  const base=mkdtempSync(join(tmpdir(),'rb-inputs-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const cwd=join(base,'work')
  mkdirSync(join(cwd,'src/sub'),{recursive:true})
  mkdirSync(join(base,'outside'))
  writeFileSync(join(cwd,'src/a.ts'),'export default 41')
  writeFileSync(join(cwd,'src/b.ts'),'export default 1')
  writeFileSync(join(cwd,'src/sub/c.ts'),'export default 123')
  writeFileSync(join(base,'outside/private.ts'),'export default 0')
  return {cwd,run:(...args)=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),...args],{cwd,encoding:'utf8'})}
}

test('CLI expands quoted entry patterns and lazily resolves relative require paths',t=>{
  const {cwd,run}=fixture(t)
  const multi=run('./src/*.ts','--bundle','--format=cjs','--outdir=out')
  assert.equal(multi.status,0,multi.stderr)
  assert.equal(existsSync(join(cwd,'out/a.js')),true)
  assert.equal(existsSync(join(cwd,'out/b.js')),true)
  assert.equal(existsSync(join(cwd,'out/sub/c.js')),false)
  writeFileSync(join(cwd,'app.js'),'module.exports=key=>require("./src/"+key+".ts").default')
  const one=run('app.js','--bundle','--format=cjs','--outfile=lib.cjs')
  assert.equal(one.status,0,one.stderr)
  const m={}
  Function('module',readFileSync(join(cwd,'lib.cjs'),'utf8'))(m)
  assert.equal(m.exports('a')+m.exports('b'),42)
  assert.equal(m.exports('sub/c'),123)
  assert.throws(()=>m.exports('bad'),/Module not found/)
})

test('CLI does not enumerate outside the working directory or traverse symlink directories',t=>{
  const {cwd,run}=fixture(t)
  symlinkSync('../outside',join(cwd,'link'),'dir')
  for(const name of ['../outside','./link']){
    const multi=run(name+'/*.ts','--bundle','--outdir=out')
    assert.notEqual(multi.status,0)
    assert.match(multi.stderr,/Invalid input|escapes working directory/)
    writeFileSync(join(cwd,'app.js'),'module.exports=k=>require("'+name+'/"+k+".ts")')
    const one=run('app.js','--bundle','--outfile=app-out.js')
    assert.notEqual(one.status,0)
    assert.match(one.stderr,/Invalid input|escapes working directory/)
    assert.equal(existsSync(join(cwd,'app-out.js')),false)
  }
  assert.equal(existsSync(join(cwd,'out/private.js')),false)
})

test('globstar accepts zero or many directories and ordinary stars stay in one segment',()=>{
  const options={files:{'app/a.ts':'show(1)','app/z/q.ts':'show(2)','app/z/m/y.ts':'show(3)','app/z/m/not.js':'show(0)'},outdir:'out',write:false,bundle:true}
  const paths=pattern=>buildSync({...options,entryPoints:[pattern]}).outputFiles.map(f=>f.path).sort()
  assert.deepEqual(paths('app/**/*.ts'),['/out/a.js','/out/z/m/y.js','/out/z/q.js'])
  assert.deepEqual(paths('app/*/*.ts'),['/out/q.js'])
  assert.throws(()=>paths('app/*.jsx'),/did not match/)
})

test('CLI inject resolves the provider within the input boundary and refuses an external path',t=>{
  const {cwd,run}=fixture(t)
  writeFileSync(join(cwd,'env.js'),'export const answer=42')
  writeFileSync(join(cwd,'main.js'),'module.exports=answer')
  const args=['main.js','--bundle','--format=cjs','--outfile=result.cjs']
  const result=run(...args,'--inject:./env.js')
  assert.equal(result.status,0,result.stderr)
  const code=readFileSync(join(cwd,'result.cjs'),'utf8'),m={}
  Function('module',code)(m)
  assert.equal(m.exports,42)
  const failed=run(...args,'--inject:../outside/private.ts')
  assert.notEqual(failed.status,0)
  assert.match(failed.stderr,/escapes (?:working directory|virtual root)/)
  assert.equal(readFileSync(join(cwd,'result.cjs'),'utf8'),code)
})
