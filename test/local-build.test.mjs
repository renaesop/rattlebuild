import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const shell={skip:process.platform==='win32'}
function workspace(t) {
  const dir=mkdtempSync(join(tmpdir(),'local build '))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const name of ['scripts','dist','node_modules/.bin','.tools','compiler tree','backend']){
    mkdirSync(join(dir,name),{recursive:true})
  }
  for(const name of ['build-local.sh','optimize.sh']){
    copyFileSync(new URL('../scripts/'+name,import.meta.url),join(dir,'scripts',name))
  }
  writeFileSync(join(dir,'dist/rattlebuild.wasm'),'previous')
  const command=(name,source)=>writeFileSync(join(dir,name),'#!/bin/sh\n'+source+'\n',{mode:0o755})
  const run=(script,...args)=>spawnSync('bash',['scripts/'+script+'.sh',...args],{cwd:dir,encoding:'utf8',
    env:{...process.env,PATH:join(dir,'node_modules/.bin')+':'+process.env.PATH}})
  const unchanged=()=>{
    assert.deepEqual(readdirSync(join(dir,'dist')),['rattlebuild.wasm'])
    assert.equal(readFileSync(join(dir,'dist/rattlebuild.wasm'),'utf8'),'previous')
  }
  return {dir,command,run,unchanged}
}

test('local build refuses missing bootstrap inputs before invoking tools or a cached compiler',shell,t=>{
  const {dir,command,run,unchanged}=workspace(t)
  for(const name of ['.tools/rattle','node_modules/.bin/curl','node_modules/.bin/git']){
    command(name,'touch invoked; exit 1')
  }
  assert.match(run('build-local').stderr,/usage: npm run build:local/)
  const result=run('build-local','compiler tree','backend')
  assert.equal(result.status,1)
  assert.match(result.stderr,/run the official bootstrap\.sh/)
  assert.equal(existsSync(join(dir,'invoked')),false)
  unchanged()
})

test('an optimizer error preserves the last successful Wasm even after a partial write',shell,t=>{
  const {dir,run,unchanged}=workspace(t)
  writeFileSync(join(dir,'scripts/optimize.mjs'),
    "import fs from 'node:fs'\nfs.writeFileSync(process.argv[3],'partial')\nprocess.exit(19)")
  assert.equal(run('optimize','local.wasm').status,19)
  unchanged()
})

test('invalid optimizer output never replaces the working module',shell,t=>{
  const {dir,run,unchanged}=workspace(t)
  writeFileSync(join(dir,'scripts/optimize.mjs'),
    "import fs from 'node:fs'\nfs.writeFileSync(process.argv[3],'partial')")
  const result=run('optimize','local.wasm')
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/Invalid optimized Wasm/)
  unchanged()
})

test('local builds check both revisions, stage 5 and tracked sources before compiling',shell,t=>{
  const {dir,command,run,unchanged}=workspace(t)
  const file=name=>join(dir,'compiler tree',name)
  mkdirSync(file('library'))
  mkdirSync(file('build/stage5'),{recursive:true})
  command('compiler tree/build/rattle','touch invoked; exit 1')
  // Model Git's responses without fetching either project or executing a compiler.
  command('node_modules/.bin/git',[
    'test "$GIT_NO_LAZY_FETCH" = 1 && test "$GIT_NO_REPLACE_OBJECTS" = 1 || exit 1',
    'case "$3" in',
    '  rev-parse) cat "$2/revision";;',
    '  diff) test ! -f "$2/modified";;',
    '  *) touch invoked; exit 1;;',
    'esac'
  ].join('\n'))
  const reject=pattern=>{
    const r=run('build-local','compiler tree','backend')
    assert.equal(r.status,1)
    assert.match(r.stderr,pattern)
    assert.equal(existsSync(join(dir,'invoked')),false)
    unchanged()
  }
  writeFileSync(file('revision'),'other')
  reject(/expected anthropics\/rattle at 3237c1496bb7566637d2bacf51c67d8c984d4e56/)
  writeFileSync(file('revision'),'3237c1496bb7566637d2bacf51c67d8c984d4e56')
  writeFileSync(join(dir,'backend/revision'),'other')
  reject(/expected mikamika06\/rattle-wasm at f96a367f10e12a466566d5af5021a575fe243e32/)
  writeFileSync(join(dir,'backend/revision'),'f96a367f10e12a466566d5af5021a575fe243e32')
  writeFileSync(file('build/stage5/rattle'),'other')
  reject(/build\/rattle does not match build\/stage5\/rattle/)
  copyFileSync(file('build/rattle'),file('build/stage5/rattle'))
  writeFileSync(file('modified'),'')
  reject(/expected clean library and compiler sources/)
})
