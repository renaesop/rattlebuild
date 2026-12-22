import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildSync,printBundle} from '../index.mjs'

const opts={bundle:true,format:'cjs',platform:'node',entryPoints:['app.js'],write:false}
const output=(files,options={})=>buildSync({...opts,files,...options}).outputFiles[0].text
function node(code,check) {
  const dir=mkdtempSync(join(tmpdir(),'cjs-entry-'))
  try {
    writeFileSync(join(dir,'app.cjs'),code)
    const run=(...args)=>execFileSync(process.execPath,args,{cwd:dir,encoding:'utf8',timeout:10000}).trim()
    check(run)
  } finally {rmSync(dir,{recursive:true,force:true})}
}

test('the Node entry sees its real module and cache while bundled dependencies are private',()=>{
  const files={'app.js':'console.log(require.main===module,require.cache[__filename]===module,require("./dep"))',
    'dep.js':'module.exports=require.main===module'}
  for(const settings of [{},{minifyWhitespace:true},{sourcemap:'inline'},{minify:true}]) {
    node(output(files,settings),run=>{
      assert.equal(run('app.cjs'),'true true false')
      assert.equal(run('-e','require("./app.cjs")'),'false true false')
    })
  }
  assert.equal(printBundle({...opts,files}).outputFiles[0].text,
    '// dep.js\nvar require_dep = __commonJS({\n  "dep.js"(exports2, module2) {\n    module2.exports = require.main === module2;\n  }\n});\n\n'+
    '// app.js\nconsole.log(require.main === module, require.cache[__filename] === module, require_dep());\n')
})

test('reentrant requires observe the replacement exports of the actual Node entry',()=>{
  const files={'app.js':'module.exports={phase:"ready"}; console.log(require.main===module,require("./child"))',
    'child.js':'module.exports=require("./app")===require.cache[__filename].exports'}
  for(const settings of [{},{minify:true}]) node(output(files,settings),run=>{
    assert.equal(run('app.cjs'),'true true')
    assert.equal(run('-e','console.log(require("./app.cjs").phase)'),'false true\nready')
  })
})

test('a builtin next to bundled modules keeps its native require at the original call site',()=>{
  const files={'app.js':'console.log(require("node:path").sep,require("./lib"))','lib.js':'module.exports=7'}
  const code=printBundle({...opts,files}).outputFiles[0].text
  assert.match(code,/console\.log\(require\("node:path"\)\.sep, require_lib\(\)\);/)
  node(output(files),run=>assert.equal(run('app.cjs'),process.platform==='win32'?'\\ 7':'/ 7'))
})

test('entry and dependency wrapper names avoid shadowed locals and shorthand keys',()=>{
  const files={'app.js':'let module2=5;console.log(require.main===module,require("./lib"),module2)',
    'lib.js':'let exports2=9;function f(module,exports){return module+exports}const data={module,exports};module.exports=data.module===module&&data.exports===exports&&f(3,4)+exports2'}
  node(output(files),run=>assert.equal(run('app.cjs'),'true 16 5'))
})

test('self-import sees the keys present before CommonJS initialization',()=>{
  const files={'app.js':'exports.count=1;import {count} from "./app";console.log(count);exports.count++;console.log(count)'}
  node(output(files),run=>assert.equal(run('app.cjs'),'undefined\nundefined'))
  assert.match(printBundle({...opts,files}).outputFiles[0].text,/var import_app = __toESM\(require_app\(\)\);/)
})

test('a generated eval scope does not shadow the host module',()=>{
  const files={'app.js':'console.log(require.main===module,eval("module")===module,require("./dep"))',
    'dep.js':'module.exports=7'}
  for(const settings of [{},{minifyWhitespace:true}]) node(output(files,settings),run=>{
    assert.equal(run('app.cjs'),'true true 7')
    assert.equal(run('-e','require("./app.cjs")'),'false true 7')
  })
})

test('publishing an entry does not trigger a second exports assignment',()=>{
  const code='exports.a=1;require("./dep");Object.defineProperty(module,"exports",{set(v){console.log("set",v)},get(){return 7}});module.exports=8'
  for(const settings of [{},{minify:true}]) {
    const files={'app.js':code,'dep.js':'require("./app")'}
    node(output(files,settings),run=>assert.equal(run('app.cjs'),'set 8'))
  }
})

test('a side-effect dependency with only a free module reference gets its own object',()=>{
  const code=output({'app.js':'console.log(require.main===module);require("./dep")',
    'dep.js':'console.log(require.main===module)'})
  node(code,run=>assert.equal(run('app.cjs'),'true\nfalse'))
})
