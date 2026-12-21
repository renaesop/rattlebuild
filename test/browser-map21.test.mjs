import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {build,buildSync} from '../index.mjs'

const options=(source,files,extra)=>({entryPoints:['app.js'],bundle:true,format:'cjs',write:false,
  metafile:true,files:{'app.js':source,...files},...extra})
const run=(source,files,extra)=>{
  const {outputFiles:[out]}=buildSync(options(source,files,extra))
  const mod={exports:{}}
  Function('module','exports',out.text)(mod,mod.exports)
  return mod.exports
}

test('browser maps resolve bare and relative keys before probing a missing file',()=>{
  for(const browser of ['{"browser":{"entry":"./web"}}','{"browser":{"./entry":"./web"}}']) {
    const files={'package.json':browser,'web.js':'module.exports=5'}
    assert.deepEqual(run('module.exports=[require("entry"),require("./entry")]',files),[5,5])
    assert.throws(()=>run('require("entry")',files,{platform:'node'}),/resolve/)
  }
  const files={'package.json':'{"browser":{"./mod.js":"./web","util":"./first","./util":"./other"}}',
    'node_modules/mod/index.js':'module.exports=1','web.js':'module.exports=2',
    'first.js':'module.exports=3','other.js':'module.exports=4'}
  assert.deepEqual(run('module.exports=[require("mod"),require("./mod"),require("util"),require("./util")]',files),[1,2,3,3])
})

test('subpaths, main fields and directory indexes are mapped before source lookup',()=>{
  for(const [manifest,name] of [
    ['{"browser":{"./lib/item":"./web"}}','dep/lib/item'],
    ['{"browser":{"lib/item.js":"./web"}}','dep/lib/item'],
    ['{"browser":{"./index":"./web"}}','dep'],
    ['{"browser":{"./index.js":"./web"}}','dep'],
    ['{"main":"main","browser":{"./main.js":"./web"}}','dep'],
    ['{"browser":{"./lib/index.js":"./web"}}','dep/lib'],
  ]) {
    const files={'node_modules/dep/package.json':manifest,'node_modules/dep/web.js':'module.exports=7'}
    assert.equal(run('module.exports=require("'+name+'")',files),7)
    files['node_modules/dep/lib/item.js']='module.exports=9'
    files['node_modules/dep/index.js']='module.exports=9'
    assert.equal(run('module.exports=require("'+name+'")',files),7)
  }
})

test('the nearest browser map inherits bare aliases but not relative aliases across node_modules',()=>{
  const files={'package.json':'{"browser":{"dep2":"dep3","./private":"./unused"}}',
    'node_modules/dep/index.js':'module.exports=[require("dep2"),require("private")]',
    'node_modules/dep2/index.js':'module.exports=2','node_modules/dep3/index.js':'module.exports=3',
    'node_modules/private/index.js':'module.exports=4','unused.js':'module.exports=5'}
  assert.deepEqual(run('module.exports=require("dep")',files),[3,4])
  files['node_modules/dep/package.json']='{"browser":{"./dep2":"./web"}}'
  files['node_modules/dep/web.js']='module.exports=6'
  assert.deepEqual(run('module.exports=require("dep")',files),[6,4])
  files['node_modules/dep/index.js']='module.exports=require("./src/child")'
  files['node_modules/dep/src/child.js']='module.exports=require("dep2")'
  assert.equal(run('module.exports=require("dep")',files),2)
})

test('replacement uses a single map lookup, and disabled missing paths are inert',()=>{
  const files={'package.json':'{"browser":{"./a":"./b","./b":"./a","./off.js":false,"./same":"./same"}}',
    'a.js':'module.exports=11','b.js':'module.exports=12','same.js':'module.exports=13'}
  assert.deepEqual(run('module.exports=[require("./a"),require("./b"),require("./same"),require("./off")]',files),[12,11,13,{}])
  assert.throws(()=>run('require("./a")',{'package.json':files['package.json']}),/resolve|cycle/)
})

test('package exports and explicit plugin results precede browser file remapping',async()=>{
  const files={'node_modules/lib/package.json':'{"exports":{"./a":"./safe.js","./b":null},"browser":{"./a":"./web","./safe.js":"./web","./b":"./web"}}',
    'node_modules/lib/safe.js':'module.exports=17','node_modules/lib/web.js':'module.exports=18'}
  assert.equal(run('module.exports=require("lib/a")',files),17)
  assert.throws(()=>run('require("lib/b")',files),/resolve/)
  const seen=[]
  const result=await build(options('import "lib/a";import "./alternate?flag"',{
    ...files,'package.json':'{"browser":{"./alternate.js":"./client"}}','client.js':'console.log(19)',
  },{plugins:[{name:'override',setup(b){
    b.onResolve({filter:/^lib\/a$/},()=>({path:'custom',namespace:'local'}))
    b.onLoad({filter:/.*/},a=>{
      seen.push([a.path,a.suffix])
      if(a.namespace==='local')return {contents:'console.log(21)'}
    })
  }}]}))
  assert.equal(result.errors.length,0)
  assert.deepEqual(seen.sort(),[['/app.js',''],['/client.js','?flag'],['custom','']])
})

test('real file lookup skips an invalid remapped source and resolves relative to the owner',t=>{
  const root=mkdtempSync(join(tmpdir(),'browser-map-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const [name,source] of Object.entries({
    'src/app.js':'require("./tool")','src/tool.js':'invalid syntax',
    'package.json':'{"browser":{"./src/tool":"./web"}}','web.js':'console.log(23)',
  })){
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,source)
  }
  const {metafile}=buildSync({absWorkingDir:root,bundle:true,entryPoints:['src/app.js'],write:false,metafile:true})
  assert.deepEqual(Object.keys(metafile.inputs).sort(),['src/app.js','web.js'])
})

test('a cross-package map cycle stops on the first repeated mapping',()=>{
  const reads=[]
  const files={
    'node_modules/a/package.json':'{"browser":{"./index":"b"}}',
    'node_modules/b/package.json':'{"browser":{"./index":"a"}}',
  }
  assert.throws(()=>buildSync(options('require("a")',files,{readFile(path){reads.push(path)}})),/cycle/)
  assert.deepEqual(reads.filter(path=>path==='node_modules/a/node_modules/b.js'),['node_modules/a/node_modules/b.js'])
})

test('a browser replacement cannot escape a virtual input root or open an unmapped source',()=>{
  const reads=[]
  const files={'package.json':'{"browser":{"./private":"../outside"}}'}
  assert.throws(()=>buildSync(options('require("./private")',files,{
    absWorkingDir:'/example',readFile(path){reads.push(path)},
  })),/escapes virtual root/)
  assert.deepEqual(reads,[])
})

test('CLI browser targets cannot leave the project through symlinks',t=>{
  const base=mkdtempSync(join(tmpdir(),'browser-link-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const cwd=join(base,'work')
  mkdirSync(cwd)
  writeFileSync(join(base,'outside.js'),'console.log(31)')
  writeFileSync(join(cwd,'app.js'),'require("./server")')
  writeFileSync(join(cwd,'package.json'),'{"browser":{"./server":"./browser.js"}}')
  symlinkSync(join(base,'outside.js'),join(cwd,'browser.js'))
  const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
  const result=spawnSync(process.execPath,[cli,'--bundle','app.js'],{cwd,encoding:'utf8'})
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/Invalid input path/)
  assert.equal(result.stdout,'')
})
