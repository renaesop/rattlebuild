import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build,buildSync,context} from '../index.mjs'

const options={bundle:true,format:'esm',entryPoints:['main.ts'],write:false}
const output=(files,extra={})=>buildSync({...options,files,...extra}).outputFiles[0].text
function events(files,extra) {
  const calls=[]
  Function('record',output(files,extra))(value=>calls.push(value))
  return calls
}
function directory(t) {
  const path=mkdtempSync(join(realpathSync(tmpdir()),'config-test-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}

test('JS config and TS config select the nearest file per importer, with TS winning ties',()=>{
  assert.deepEqual(events({
    'main.ts':'import "item";import "./sub/use"',
    'jsconfig.json':'{"compilerOptions":{"baseUrl":"./other"}}',
    'tsconfig.json':'\uFEFF{/* config */"compilerOptions":{"baseUrl":"src",},}',
    'src/item.ts':'record(1)',
    'other/item.ts':'record(0)',
    'sub/use.js':'import "item"',
    'sub/jsconfig.json':'{"compilerOptions":{"baseUrl":"."}}',
    'sub/item.js':'record(2)',
    'node_modules/item/index.js':'record(3)',
  }),[1,2])
})

test('paths choose exact, longest prefix then longest suffix and try targets in order',()=>{
  assert.deepEqual(events({
    'main.ts':'import "lib/special";import "lib/x/code";import "lib/y";import "/virtual/$&";import "./local"',
    'tsconfig.json':`{"compilerOptions":{"paths":{
      "*":["./wrong"],"lib/*":["./src/*"],"lib/*/code":["./impl/*"],
      "lib/special":["./missing","./decl.d.ts","./ok","./wrong"],
      "/virtual/*":["./real/*"],"./local":["./wrong"]
    }}}`,
    'src/y/index.ts':'record(3)','impl/x.js':'record(2)','src/x/code.js':'record(0)',
    'decl.d.ts':'declare const answer: number','ok.ts':'record(1)','wrong.js':'record(0)',
    'real/$&.ts':'record(4)','local.js':'record(5)',
  }),[1,2,3,4,5])
})

test('a failed exact match falls through to baseUrl then packages, without using a shorter pattern',()=>{
  assert.deepEqual(events({
    'main.ts':'import "one";import "two"',
    'tsconfig.json':'{"compilerOptions":{"baseUrl":"lib","paths":{"one":["none"],"two":["none"],"*":["wrong"]}}}',
    'lib/wrong.ts':'record(0)','lib/one.ts':'record(1)',
    'node_modules/one/index.js':'record(0)','node_modules/two/index.js':'record(2)',
  }),[1,2])
})

test('an inherited paths table uses its declaring directory until a baseUrl overrides it',()=>{
  const files={
    'main.ts':'import "#/value"',
    'base/settings.json':'{"compilerOptions":{"paths":{"#/*":["./*"]}}}',
    'tsconfig.json':'{"extends":"./base/settings"}',
    'base/value.ts':'record(1)','value.ts':'record(2)',
  }
  assert.deepEqual(events(files),[1])
  files['tsconfig.json']='{"extends":"./base/settings","compilerOptions":{"baseUrl":"."}}'
  assert.deepEqual(events(files),[2])
})

test('an extended package uses require exports and expands configDir for each project',()=>{
  assert.deepEqual(events({
    'main.ts':'import "./a/start";import "./b/start"',
    'a/start.ts':'import "shared"','b/start.ts':'import "shared"',
    'a/tsconfig.json':'{"extends":"@org/base/web"}','b/tsconfig.json':'{"extends":"@org/base/web"}',
    'a/lib/value.ts':'record(1)','b/lib/value.ts':'record(2)',
    'node_modules/@org/base/package.json':'{"exports":{"./*":{"import":"./bad.json","require":"./*.json"}}}',
    'node_modules/@org/base/web.json':'{"compilerOptions":{"paths":{"shared":["${configDir}/lib/value"]}}}',
    'node_modules/@org/base/bad.json':'invalid',
  }),[1,2])
})

test('a package tsconfig field, a relative extends array and a JSX override compose',()=>{
  const files={
    'main.tsx':'record(<p/>);record(<></>)',
    'node_modules/base/package.json':'{"tsconfig":"settings"}',
    'node_modules/base/settings.json':'{"compilerOptions":{"jsxFactory":"make","jsxFragmentFactory":"old"}}',
    'other.json':'{"compilerOptions":{"jsxFragmentFactory":"group"}}',
    'tsconfig.json':'{"extends":["base","./other.json"]}',
  }
  const run=(extra={})=>{
    const seen=[]
    Function('record','make','group','explicit',output(files,{entryPoints:['main.tsx'],...extra}))(
      x=>seen.push(x),x=>'made '+x,'fragment',x=>'custom '+x)
    return seen
  }
  assert.deepEqual(run(),['made p','made fragment'])
  assert.deepEqual(run({jsxFactory:'explicit'}),['custom p','custom fragment'])
})

test('project settings do not redirect imports from dependencies or parse their configs',()=>{
  assert.deepEqual(events({
    'main.ts':'import "pkg";import "second"',
    'tsconfig.json':'{"compilerOptions":{"paths":{"second":["./mine"]}}}',
    'mine.ts':'record(2)',
    'node_modules/pkg/index.js':'import "second"',
    'node_modules/pkg/tsconfig.json':'{bad}',
    'node_modules/second/index.js':'record(1)',
  }),[1,2])
})

test('explicit config files resolve against their own directory, raw options against cwd',async()=>{
  const files={
    'main.ts':'import "test"',
    'tsconfig.json':'{bad}',
    'custom/options.json':'{"compilerOptions":{"baseUrl":"src"}}',
    'custom/src/test.ts':'record(1)','src/test.ts':'record(2)',
  }
  assert.equal(output(files,{tsconfig:'custom/options.json'}),'// custom/src/test.ts\nrecord(1);\n')
  const paths={test:['./src/test']}
  const pending=build({...options,files,tsconfigRaw:{compilerOptions:{paths}}})
  paths.test[0]='./custom/src/test'
  assert.equal((await pending).outputFiles[0].text,'// src/test.ts\nrecord(2);\n')
  assert.throws(()=>output(files,{tsconfig:'custom/options.json',tsconfigRaw:{}}),/Cannot provide "tsconfig" as both/)
  assert.throws(()=>output(files,{tsconfig:'none.json'}),/Cannot find tsconfig file/)
})

test('cycles and missing bases produce configurable warnings and retain usable local options',()=>{
  const files={
    'main.ts':'import "a"','lib/a.ts':'record(1)',
    'tsconfig.json':'{"extends":["./other","./missing"],"compilerOptions":{"baseUrl":"lib"}}',
    'other.json':'{"extends":"./tsconfig"}',
  }
  const run=level=>buildSync({...options,files,logOverride:{'tsconfig.json':level}})
  assert.deepEqual(run('warning').warnings.map(w=>[w.id,w.text]),[
    ['tsconfig.json','Base config file "./tsconfig" forms cycle'],
    ['tsconfig.json','Cannot find base config file "./missing"'],
  ])
  assert.deepEqual(run('silent').warnings,[])
  assert.throws(()=>run('error'),/forms cycle/)
})

test('a rebuild sees configuration changes and keeps previous output after a parse failure',async t=>{
  const cwd=directory(t)
  const set=text=>writeFileSync(join(cwd,'settings.json'),text)
  writeFileSync(join(cwd,'tsconfig.json'),'{"extends":"./settings"}')
  writeFileSync(join(cwd,'main.ts'),'import "value"')
  writeFileSync(join(cwd,'a.ts'),'record(1)')
  writeFileSync(join(cwd,'b.ts'),'record(2)')
  set('{"compilerOptions":{"paths":{"value":["./a"]}}}')
  const ctx=await context({...options,absWorkingDir:cwd,outfile:'out.js',write:true})
  t.after(()=>ctx.dispose())
  const read=()=>readFileSync(join(cwd,'out.js'),'utf8')
  await ctx.rebuild()
  assert.equal(read(),'// a.ts\nrecord(1);\n')
  set('{"compilerOptions":')
  await assert.rejects(ctx.rebuild(),/settings\.json/)
  assert.equal(read(),'// a.ts\nrecord(1);\n')
  set('{"compilerOptions":{"paths":{"value":["./b"]}}}')
  await ctx.rebuild()
  assert.equal(read(),'// b.ts\nrecord(2);\n')
})

test('CLI config discovery and explicit config cannot traverse an external symlink',t=>{
  const base=directory(t),cwd=join(base,'app')
  mkdirSync(cwd)
  writeFileSync(join(cwd,'main.ts'),'import "a"')
  writeFileSync(join(cwd,'a.ts'),'record(1)')
  writeFileSync(join(cwd,'options.json'),'{"compilerOptions":{"baseUrl":"."}}')
  writeFileSync(join(base,'outside.json'),'{"compilerOptions":{"baseUrl":"."}}')
  symlinkSync(join(base,'outside.json'),join(cwd,'tsconfig.json'))
  const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
  const run=(...args)=>spawnSync(process.execPath,[cli,'main.ts','--bundle','--format=esm',...args],{cwd,encoding:'utf8'})
  const ok=run('--tsconfig=options.json')
  assert.equal(ok.status,0,ok.stderr)
  assert.equal(ok.stdout,'// a.ts\nrecord(1);\n')
  for(const bad of [run(),run('--tsconfig=tsconfig.json')]) {
    assert.notEqual(bad.status,0)
    assert.match(bad.stderr,/Invalid input path/)
    assert.equal(bad.stdout,'')
  }
})

test('an implicit virtual bundle reads escaped JSON keys through the JSONC parser',()=>{
  const files={'entry.ts':'import "lib"','src/lib.ts':'record(7)'}
  const tsconfigRaw='{"compilerOptions":{"\\u0070aths":{"lib":["./src/lib"]}}}'
  const r=buildSync({files,entryPoints:['entry.ts'],tsconfigRaw})
  assert.equal(r.outputFiles[0].text,'// src/lib.ts\nrecord(7);\n')
})

test('invalid path mappings warn without probing disallowed targets',()=>{
  const probes=[]
  const files={
    'main.ts':'import "foo"',
    'tsconfig.json':'{"compilerOptions":{"paths":{"foo":["forbidden","./ok"],"a**":["./wrong"],"bad":"./wrong"}}}',
    'ok.ts':'record(1)',
  }
  const r=buildSync({...options,files,readFile(name){probes.push(name)}})
  assert.equal(r.outputFiles[0].text,'// ok.ts\nrecord(1);\n')
  assert.deepEqual(r.warnings.map(w=>w.text),[
    'Non-relative path "forbidden" is not allowed when "baseUrl" is not set (did you forget a leading "./"?)',
    'Invalid pattern "a**", must have at most one "*" character',
    'Substitutions for pattern "bad" should be an array',
  ])
  assert.deepEqual(probes.filter(x=>x.includes('forbidden')||x.includes('wrong')),[])
})

test('a virtual config and its bases never expose paths above the input root to readFile',()=>{
  for(const config of ['{"extends":"../base"}','{"compilerOptions":{"paths":{"foo":["../secret"]}}}']) {
    const probes=[]
    assert.throws(()=>output({'main.ts':'import "foo"','tsconfig.json':config},{
      absWorkingDir:'/app',readFile(name){probes.push(name)},
    }),/escapes virtual root/)
    assert.deepEqual(probes.filter(x=>x.includes('..') || x.includes('secret') || x.includes('base')),[])
  }
})
