import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {build,buildSync} from '../index.mjs'

const options=(source,files)=>({entryPoints:['app.js'],bundle:true,format:'cjs',write:false,files:{'app.js':source,...files}})
function run(source,files) {
  const result=buildSync(options(source,files))
  const mod={exports:{}}
  Function('module','exports',result.outputFiles[0].text)(mod,mod.exports)
  return mod.exports
}

test('folder mappings forward subpaths across internal, scoped and self imports',async()=>{
  const files={
    'package.json':'{"name":"app","imports":{"#local/":"./src/","#dep/":"@org/lib/sub/"},"exports":{"./self/":"./src/"}}',
    'src/nested/value.ts':'export default 17',
    'node_modules/@org/lib/package.json':'{"exports":{"./":"./fallback/","./sub/":{"import":"./esm/","require":"./cjs/"}}}',
    'node_modules/@org/lib/fallback/other.js':'export default 19',
    'node_modules/@org/lib/esm/item.js':'export default 23',
    'node_modules/@org/lib/cjs/item.js':'module.exports=29',
  }
  const src='import a from "#local/nested/value.js";import b from "app/self/nested/value";import c from "@org/lib/other.js";import d from "#dep/item.js";export const values=[a,b,c,d,require("#dep/item")]'
  const result=await build({...options(src,files),format:'esm'})
  const mod=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
  assert.deepEqual(mod.values,[17,17,19,23,29])
})

test('directory matches allow file and directory lookup while exact and star targets stay exact',()=>{
  const files={
    'node_modules/lib/package.json':'{"exports":{"./items/":"./source/","./fixed":"./source/a","./wild/*":"./source/*"}}',
    'node_modules/lib/source/a.js':'module.exports=31',
    'node_modules/lib/source/b/index.js':'module.exports=37',
    'node_modules/lib/source/c/package.json':'{"main":"./pick.js"}',
    'node_modules/lib/source/c/pick.js':'module.exports=41',
  }
  assert.deepEqual(run('module.exports=[require("lib/items/a"),require("lib/items/b"),require("lib/items/c")]',files),[31,37,41])
  for(const name of ['lib/fixed','lib/wild/a','lib/wild/b','lib/itemsX/a']) {
    assert.throws(()=>run('require("'+name+'")',files),/resolve/)
  }
})

test('exact keys win, then the longest base, then a star at equal base length',()=>{
  for(const entries of [
    '"./":"./all/","./x/":"./dir/","./x/*":"./wild/*.js","./x/more/":"./specific/"',
    '"./x/more/":"./specific/","./x/*":"./wild/*.js","./x/":"./dir/","./":"./all/"',
  ]) {
    const files={
      'node_modules/lib/package.json':'{"exports":{'+entries+',"./x/fixed":"./only.js","./x/private/":null}}',
      'node_modules/lib/only.js':'module.exports=2',
      'node_modules/lib/wild/value.js':'module.exports=3',
      'node_modules/lib/dir/value.js':'module.exports=4',
      'node_modules/lib/specific/part.js':'module.exports=5',
      'node_modules/lib/wild/private/no.js':'module.exports=6',
    }
    assert.deepEqual(run('module.exports=[require("lib/x/fixed"),require("lib/x/value"),require("lib/x/more/part")]',files),[2,3,5])
    assert.throws(()=>run('require("lib/x/private/no")',files),/resolve/)
  }
})

test('suffixes survive lookup and percent escapes are decoded once',async()=>{
  const seen=[]
  const result=await build({...options('import "lib/x/a%20b.js?one";import "lib/x/a%20b.js#two"',{
    'node_modules/lib/package.json':'{"exports":{"./x/":"./files/"}}',
    'node_modules/lib/files/a b.js':'record()',
  }),plugins:[{name:'observe',setup(b){b.onLoad({filter:/a b\.js$/},args=>{seen.push(args.suffix)})}}]})
  assert.equal(result.errors.length,0)
  assert.deepEqual(seen.sort(),['#two','?one'])
})

test('invalid targets and decoded traversal cannot expose a private module',()=>{
  for(const [target,name] of [
    ['./file','item'],['./../','item'],['./%2e%2E/','item'],['./src/','%2e%2e/item'],
    ['./src/','a%2fb'],['./src/','a%5Cb'],['./src/','%6eode_modules/item'],['./src/','a%00b'],
    ['../','item'],['/absolute/','item'],[{'require':'./bad','default':'./src/'},'item'],
  ]) {
    const reads=[]
    const files={'node_modules/lib/package.json':JSON.stringify({exports:{'./x/':target}})}
    assert.throws(()=>buildSync({...options('require("lib/x/'+name+'")',files),readFile(path){
      if(!path.endsWith('package.json')) reads.push(path)
    }}),/resolve|package target/i)
    assert.deepEqual(reads,[])
  }
})

test('CLI folder lookups stay inside the working directory and preserve output on failure',t=>{
  const base=mkdtempSync(join(tmpdir(),'rb-folder-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const cwd=join(base,'work')
  function write(path,text) {
    const file=join(cwd,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,text)
  }
  write('app.js','module.exports=require("lib/data/main")')
  write('node_modules/lib/package.json','{"exports":{"./data/":"./src/"}}')
  write('node_modules/lib/src/main/index.js','module.exports=43')
  const cli=()=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),'app.js','--bundle','--format=cjs','--outfile=out.cjs'],{cwd,encoding:'utf8'})
  const ok=cli()
  assert.equal(ok.status,0,ok.stderr)
  const output=join(cwd,'out.cjs')
  const saved=readFileSync(output,'utf8')
  assert.match(saved,/43/)
  write('../outside/main.js','module.exports=47')
  symlinkSync(join(base,'outside'),join(cwd,'node_modules/lib/linked'),'dir')
  write('node_modules/lib/package.json','{"exports":{"./data/":"./linked/"}}')
  assert.notEqual(cli().status,0)
  assert.equal(readFileSync(output,'utf8'),saved)
})

test('folder targets may select an array fallback, but a missing file does not select a second target',()=>{
  const files={
    'package.json':'{"imports":{"#a/":[null,"../bad/","./picked/"],"#b/":["./missing/","./picked/"]}}',
    'picked/value.js':'module.exports=7',
  }
  assert.equal(run('module.exports=require("#a/value")',files),7)
  assert.throws(()=>run('require("#b/value")',files),/resolve/)
})

test('an empty suffix requests the mapped directory index',()=>{
  const files={
    'package.json':'{"imports":{"#local/":"./src/"}}',
    'src/index.js':'module.exports=5',
    'node_modules/lib/package.json':'{"exports":{"./part/":"./folder/"}}',
    'node_modules/lib/folder/index.js':'module.exports=9',
  }
  assert.deepEqual(run('module.exports=[require("#local/"),require("lib/part/")]',files),[5,9])
})

test('nested main files cannot redirect a folder mapping outside its package',()=>{
  const files={
    'node_modules/lib/package.json':'{"exports":{"./data/":"./folder/"}}',
    'node_modules/lib/folder/a/package.json':'{"main":"../../../sibling.js"}',
    'node_modules/sibling.js':'module.exports=11',
  }
  assert.throws(()=>run('require("lib/data/a")',files),/Invalid package target/)
})

test('a mapping to the package root does not probe an adjacent file',()=>{
  const files={
    'node_modules/lib/package.json':'{"exports":{"./items/":"./"}}',
    'node_modules/lib.js':'module.exports=1',
    'node_modules/lib/index.js':'module.exports=2',
  }
  assert.equal(run('module.exports=require("lib/items/")',files),2)
})

test('a mapped subpath cannot leave the package through an invalid extension',()=>{
  const reads=[]
  assert.throws(()=>buildSync({...options('require("lib/x/item")',{
    'node_modules/lib/package.json':'{"exports":{"./x/":"./src/"}}',
    'node_modules/sibling.js':'module.exports=1',
  }),resolveExtensions:['.js/../../../sibling.js'],readFile(path){reads.push(path)}}),/resolve|extension/i)
  assert.ok(!reads.includes('node_modules/sibling.js'))
})
