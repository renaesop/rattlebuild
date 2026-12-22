import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync,context,printBundle} from '../index.mjs'

function fails(files,extra={},api=buildSync) {
  let failure
  try{api({files,entryPoints:[Object.keys(files)[0]],bundle:true,format:'esm',write:false,...extra})}
  catch(e){failure=e}
  assert.ok(failure?.errors?.length,'expected a structured failure')
  return failure
}

test('CSS requests retain delimiters and UTF-8 byte columns',()=>{
  const err=fails({'styles.css':'@import "bad.css" print;\na{content:"€";background:url(./lost)}'})
  assert.deepEqual(err.errors.map(({text,location:l})=>[text,l?.file,l?.line,l?.column,l?.length]),[
    ['Could not resolve "bad.css"','styles.css',1,8,9],
    ['Could not resolve "./lost"','styles.css',2,27,11],
  ])
})

test('multiple unresolved imports keep independent paths and actionable hints',()=>{
  const err=fails({'entry.js':'import "./missing";\nrequire("no-such-lib");\nimport("other-lib")'})
  assert.deepEqual(err.errors.map(m=>[m.text,m.location?.line,m.notes.length]),[
    ['Could not resolve "./missing"',1,0],['Could not resolve "no-such-lib"',2,1],['Could not resolve "other-lib"',3,1],
  ])
  assert.match(err.errors[1].notes[0].text,/surround this "require" call with a try\/catch block/)
  assert.match(err.errors[2].notes[0].text,/add "\.catch\(\)"/)
  assert.match(fails({'app.js':'import "fs"'}).errors[0].notes[0].text,/platform: 'node'/)
  const relative=fails({'src/main.js':'import "lib/x"','src/lib/x.js':'foo()'})
  assert.equal(relative.errors[0].notes[0].text,'Use the relative path "./lib/x" to reference the file "src/lib/x.js". Without the leading "./", the path "lib/x" is being interpreted as a package path instead.')
})

test('missing exports identify the imported name without duplicating forwarded bindings',()=>{
  const files={'entry.js':'import one, { ok, absent as renamed } from "./lib";\nexport {renamed};send(one,ok)',
    'lib.js':'export const ok=2'}
  const err=fails(files)
  assert.deepEqual(err.errors.map(m=>[m.text,m.location?.file,m.location?.column,m.location?.length]),[
    ['No matching export in "lib.js" for import "default"','entry.js',7,3],
    ['No matching export in "lib.js" for import "absent"','entry.js',18,6],
  ])
  assert.ok(!Object.hasOwn(err,'scanWarningCount'))
  assert.equal(fails(files,{},printBundle).scanWarningCount,0)
})

test('re-export cycles terminate and missing leaf names are distinct',()=>{
  const cyclic=fails({'loop.js':'export {a as b} from "./loop";export {b as a} from "./loop"'})
  assert.deepEqual(cyclic.errors.map(m=>m.text),['Detected cycle while resolving import "a"','Detected cycle while resolving import "b"'])
  const leaf=fails({'barrel.js':'export {m as k} from "./dep"','dep.js':'export const y=1'})
  assert.deepEqual(leaf.errors.map(m=>m.text),['No matching export in "dep.js" for import "m"'])
})

test('phase diagnostics retain each request including a glob with multiple matches',()=>{
  const files={'entry.js':'import defer * as d from "./a.txt";\nuse(d,import.defer("./a.txt"),\nimport.defer(\x60./${name}.txt\x60))',
    'a.txt':'a','b.txt':'b'}
  const err=fails(files,{format:'cjs',external:['*.txt']})
  assert.deepEqual(err.errors.map(m=>m.location?.line),[1,2,3])
  for(const m of err.errors) assert.equal(m.text,'Bundling deferred imports with the "cjs" output format is not supported')
  assert.equal(fails({'entry.js':'import.source("./dep")','dep.js':''}).errors[0].text,
    'Bundling with source phase imports is not supported unless they are external')
})

test('a load failure is attributed to each importing statement before linking',()=>{
  const err=fails({'entry.js':'import a from "./a.json" with {type:"custom"};\nimport b from "./b.json" with {foo:"text"};\nimport "./unknown.raw";\nuse(a,b)',
    'a.json':'{}','b.json':'{}','unknown.raw':'x'}, {}, printBundle)
  assert.equal(err.scanWarningCount,null)
  assert.deepEqual(err.errors.map(e=>[e.location?.line,e.text]),[
    [1,'Importing with a type attribute of "custom" is not supported'],
    [2,'Importing with the "foo" attribute is not supported'],
    [3,'No loader is configured for ".raw" files: unknown.raw'],
  ])
})

test('a repeated missing dependency is reported at the first unhandled use in each module',()=>{
  const err=fails({'main.js':'import("missing").catch(fn);\nimport("missing");\nimport("missing");\nimport "absent";\nimport "absent"'})
  assert.deepEqual(err.errors.map(m=>[m.location?.line,m.text]),[
    [2,'Could not resolve "missing"'],[4,'Could not resolve "absent"'],
  ])
})

test('dynamic imports respect direct await and rejection handlers but not intervening calls',()=>{
  const code=[
    'async function load(){try{await import("a")}catch{}}',
    'import("b").then(x=>x).catch(recover)',
    'import("c").then(pass,fail)',
    'import("d").then(pair(x,y))',
    'try{import("e")}catch{}',
    'try{async function inner(){await import("f")}}catch{}',
    'import("g").catch',
    'import("h").then(pass,)',
    'async function load2(){try{await consume(import("i"))}catch{}}',
  ].join(';\n')
  const err=fails({'main.js':code})
  assert.deepEqual(err.errors.map(e=>e.location?.line),[4,5,6,7,8,9])
  const {outputFiles}=buildSync({files:{'main.js':'import("lib").catch(recover)'},entryPoints:['main.js'],bundle:true,format:'esm',write:false})
  assert.match(outputFiles[0].text,/import\("lib"\)\.catch\(recover\)/)
})

test('require.resolve keeps the runtime request and skips the module body',()=>{
  const options={files:{'main.js':'require.resolve("./present");require.resolve("missing");try{require.resolve("optional")}catch{};require.resolve("external")',
    'present.js':'invalid + ;'},entryPoints:['main.js'],external:['external'],bundle:true,format:'cjs',platform:'node',write:false}
  const out=buildSync(options)
  assert.deepEqual(out.warnings.map(w=>[w.id,w.text]),[
    ['require-resolve-not-external','"./present" should be marked as external for use with "require.resolve"'],
    ['require-resolve-not-external','"missing" should be marked as external for use with "require.resolve"'],
  ])
  assert.match(out.outputFiles[0].text,/require\.resolve\("\.\/present"\)/)
  assert.equal(buildSync({...options,logOverride:{'require-resolve-not-external':'silent'}}).warnings.length,0)
})

test('built-in data URL loaders validate import attributes at the importing literal',()=>{
  const failure=fails({'main.js':'import value from "data:text/javascript,export%20default%201" with {type:"unsupported"};use(value)'})
  assert.deepEqual(failure.errors.map(e=>[e.location?.column,e.text]),[
    [18,'Importing with a type attribute of "unsupported" is not supported'],
  ])
})

test('a bare entry uses an exact file or package before suggesting a relative path',()=>{
  const opts={files:{'data.js':'run()'},entryPoints:['data'],bundle:true,write:false,outdir:'dist'}
  const err=fails(opts.files,opts,printBundle)
  assert.equal(err.scanWarningCount,null)
  assert.equal(err.errors[0].text,'Could not resolve "data"')
  assert.equal(err.errors[0].notes[0].text,'Use the relative path "./data" to reference the file "data.js". Without the leading "./", the path "data" is being interpreted as a package path instead.')
  assert.match(printBundle({...opts,entryPoints:['./data']}).outputFiles[0].text,/run\(\)/)
  assert.match(printBundle({...opts,files:{...opts.files,'node_modules/data/index.js':'other()'}}).outputFiles[0].text,/other\(\)/)
})

test('the internal printer protects all inputs while the public in-memory API permits overlap',()=>{
  const opts={files:{'app.js':'import "./shared"','shared.js':'run()'},entryPoints:['app.js'],bundle:true,write:false,outfile:'shared.js'}
  const err=fails(opts.files,opts,printBundle)
  assert.equal(err.scanWarningCount,0)
  assert.equal(err.errors[0].text,'Refusing to overwrite input file "shared.js" (use "AllowOverwrite: true" to allow this)')
  assert.match(printBundle({...opts,allowOverwrite:true}).outputFiles[0].text,/run\(\)/)
  assert.match(buildSync(opts).outputFiles[0].text,/run\(\)/)
  assert.equal(opts.files['shared.js'],'run()')
})

test('disabling the extensionless loader preserves the structured error text',()=>{
  const files={'app.js':'import "./helper"','helper':'run()'}
  const failure=fails(files,{loader:{'':'default'}})
  assert.equal(failure.errors[0].text,'Do not know how to load path: helper')
  assert.equal(failure.errors[0].location.column,7)
  assert.equal(failure.errors.length,1)
  const out=buildSync({files,entryPoints:['app.js'],write:false,bundle:true,format:'esm'})
  assert.match(out.outputFiles[0].text,/run\(\)/)
})

test('async builds and rebuilds report independent requests once and keep failures isolated',async()=>{
  const options={files:{'app.js':'import "./a";\nimport "./b";\nimport "./a"'},entryPoints:['app.js'],bundle:true,write:false}
  const check=e=>{
    assert.deepEqual(e.errors.map(m=>[m.location.line,m.text]),[
      [1,'Could not resolve "./a"'],[2,'Could not resolve "./b"'],
    ])
    return true
  }
  await assert.rejects(build(options),check)
  let before
  const ctx=await context({...options,plugins:[{name:'observer',setup(api){
    api.onEnd(result=>{before=result.errors.map(x=>x.text)})
  }}]})
  try {
    for(let i=0;i<2;i++){
      await assert.rejects(ctx.rebuild(),check)
      assert.deepEqual(before,['Could not resolve "./a"','Could not resolve "./b"'])
    }
  } finally {await ctx.dispose()}
})

test('a failing resolver stops callbacks on later requests',async()=>{
  const seen=[]
  const result=build({files:{'app.js':'import "fail";import "later"'},entryPoints:['app.js'],bundle:true,write:false,
    plugins:[{name:'abort',setup(api){
      api.onResolve({filter:/^(fail|later)$/},args=>{
        seen.push(args.path)
        return {errors:[{text:'failed to load'}]}
      })
    }}]})
  await assert.rejects(result,/failed to load/)
  assert.deepEqual(seen,['fail'])
})
