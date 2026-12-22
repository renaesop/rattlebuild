import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {build, buildSync, context, transform, transformSync} from '../index.mjs'

test('define resolves literal member paths by decoded name and longest match',()=>{
  const define={'app.env':'"root"','app["env"].MODE':'"dev"','app.env["x-y"]':'42','import.meta.env.flag':'true'}
  const {code}=transformSync('show(app.env,app["env"].MODE,app.env["x\\x2dy"],import.meta.env.flag)',{define})
  assert.equal(code,'show("root", "dev", 42, true);\n')
  assert.equal(transformSync('show("MODE", obj.MODE, /MODE/, { MODE, x: MODE, MODE: 0 })',
    {define:{MODE:'1'}}).code,'show("MODE", obj.MODE, /MODE/, { MODE: 1, x: 1, MODE: 0 });\n')
})

test('define preserves parameters, imported bindings, destructuring, hoisting and write targets',()=>{
  const define={FLAG:'7',api:'1'}
  const input='import api from "pkg"; call(api, FLAG); function fn(FLAG){return FLAG} { let FLAG = 0; call(FLAG) }'
  const {code}=transformSync(input,{define,minifyWhitespace:true})
  assert.match(code,/call\(api,7\)/)
  assert.match(code,/fn\(FLAG\)\{return FLAG/)
  assert.match(code,/let FLAG=0;call\(FLAG\)/)
  const f=transformSync('let a = FLAG; function read(x=FLAG){const {flag: FLAG}=x;return FLAG} function hoist(){return FLAG;var FLAG} return [a,read({flag:6}),hoist(),(FLAG=>FLAG)(8)]',{define})
  assert.deepEqual(Function(f.code)(),[7,6,undefined,8])
  assert.equal(transformSync('FLAG = 2; FLAG++; ++FLAG; [FLAG] = source; obj.FLAG = FLAG',{define}).code,
    'FLAG = 2;\nFLAG++;\n++FLAG;\n[FLAG] = source;\nobj.FLAG = 7;\n')
})

test('define hoists shared JSON after directives and preserves own prototype keys',()=>{
  const define={config:'{"values":[1,2],"__proto__":{"ok":true},"big":123n}',unused:'[1,2,3]'}
  const {code}=transformSync('"use strict"; const define_config_default = 1; config.values.push(3); return [config.values,config.big,Object.hasOwn(config,"__proto__"),config.ok,define_config_default]',{define})
  assert.match(code,/^"use strict";/)
  assert.doesNotMatch(code,/unused/)
  assert.deepEqual(Function(code)(),[[1,2,3],123n,true,undefined,1])
  assert.equal(transformSync('show(data)',{define:{data:'[1,2,3]'}}).code,
    'var define_data_default = [1, 2, 3];\nshow(define_data_default);\n')
})

test('define supports TS, JSX, import.meta and lexical this',async()=>{
  const {code}=await transform('const x: number = N; render(<Card n={N} />)',{loader:'tsx',define:{N:'42'}})
  assert.match(code,/const x = 42;/)
  assert.match(code,/createElement\(Card, \{ n: 42 \}\)/)
  const input='function f(){return this.id} return [this.id, (()=>this.id)(), f.call({id:4})]'
  assert.deepEqual(Function(transformSync(input,{define:{'this.id':'3'}}).code)(),[3,3,4])
  assert.equal(transformSync('show(FLAG); export {}',{format:'esm',define:{FLAG:'import.meta.url'}}).code.includes('show(import.meta.url);'),true)
})

test('async define options are snapshots, invalid keys and expressions fail before emitting code',async()=>{
  const define={MODE:'"dev"'}
  const result=transform('use(MODE)',{define})
  define.MODE='"changed"'
  assert.equal((await result).code,'use("dev");\n')
  for(const define of [null,[],{N:1},{'a()':'1'},{'x.y;other':'false'},{x:'1;call()'},{x:'foo()'},{x:'[1,foo()]'},{x:'1\0other'},{x:'x /*'}]) {
    await assert.rejects(transform('use(x)',{define}),/define/i)
  }
  assert.equal((await transform('use(x)',{define:{x:'2'}})).code,'use(2);\n')
})

test('bundled define runs before request collection and across rebuilds',async()=>{
  const files={'app.js':'import {x} from "./lib"; export const answer = x + OFFSET','lib.ts':'export const x:number = N'}
  const define={N:'40',OFFSET:'2'}
  const options={files,entryPoints:['app.js'],define,format:'cjs',bundle:true,write:false}
  const read=result=>{const m={exports:{}};Function('module',result.outputFiles[0].text)(m);return m.exports.answer}
  assert.equal(read(await build(options)),42)
  assert.equal(read(buildSync(options)),42)
  const ctx=await context(options)
  try {
    define.N='0'
    assert.equal(read(await ctx.rebuild()),42)
    assert.equal(read(await ctx.rebuild()),42)
  } finally {await ctx.dispose()}
  const req=buildSync({files:{'app.js':'module.exports = require(PATH)','dep.js':'module.exports=42'},
    entryPoints:['app.js'],define:{PATH:'"./dep"'},bundle:true,format:'cjs',write:false})
  assert.equal(readModule(req),42)
  function readModule(result){const m={exports:{}};Function('module',result.outputFiles[0].text)(m);return m.exports}
})

test('CLI define treats a quoted string as data',()=>{
  const stdout=execFileSync(process.execPath,['bin/rattlebuild.mjs','--define:app.mode="test=1"'],
    {input:'console.log(app.mode)',encoding:'utf8'})
  assert.equal(stdout,'console.log("test=1");\n')
})

test('drop removes unbound console calls with their arguments, and preserves local methods',()=>{
  const drop=['console','debugger']
  const src='let n=0; debugger; console.log(++n); const x=console["warn"](++n); function f(console){console.log(++n)} f({log(x){n+=x}}); return [n,x]'
  for(const minify of [false,true]) {
    const {code}=transformSync(src,{drop,minify})
    assert.doesNotMatch(code,/debugger/)
    assert.deepEqual(Function(code)(),[2,undefined])
  }
  assert.equal(transformSync('if (flag) debugger',{drop}).code,'if (flag) ;\n')
  assert.equal(transformSync('console.log(foo()); x=console.log.call(console,foo());',{drop}).code,'x = void 0;\n')
  assert.equal(transformSync('debugger;console.log(value)',{drop:[]}).code,'debugger;\nconsole.log(value);\n')
  assert.throws(()=>transformSync('x()', {drop:['invalid']}),/drop/)
})

test('substitutions preserve line and column mappings after replacement',()=>{
  const src='f(FLAG, x)'
  const {code,map}=transformSync(src,{define:{FLAG:'42'},sourcemap:true})
  assert.equal(code,'f(42, x);\n')
  // Generated columns 0, 2, 6, 7 correspond to source columns 0, 2, 8, 9.
  assert.equal(JSON.parse(map).mappings,'AAAA,EAAE,IAAM,CAAC;')
  assert.deepEqual(JSON.parse(map).sourcesContent,[src])
})

test('dropping statements and introducing parentheses preserve ASI and directive boundaries',()=>{
  const drop=['console','debugger']
  const define={FLAG:'"use strict"',NUMBER:'42'}
  for(const minify of [false,true]) {
    const emit=src=>transformSync(src,{drop,define,minify}).code
    assert.equal(Function(emit('FLAG;return this === undefined'))(),false)
    assert.equal(Function(emit('debugger; "use strict";return this === undefined'))(),false)
    assert.equal(Function(emit('console.log(0); "use strict";return this === undefined'))(),false)
    const source='let n=0;function bump(){n++} bump()\nconsole.log(123);\n(bump)();bump()\nNUMBER.toString();return n'
    assert.equal(Function(emit(source))(),3)
  }
})
