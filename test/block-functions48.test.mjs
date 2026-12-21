import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {buildSync,printParsed,transformSync} from '../index.mjs'

const bundle=(source,options={})=>buildSync({bundle:true,write:false,format:'esm',
  entryPoints:['app.js'],files:{'app.js':source},...options}).outputFiles[0].text
const run=(code,strict=true)=>{
  const values=[]
  Function('send',(strict?'"use strict";\n':'')+code)(value=>values.push(value))
  return values
}

test('block entry initializes a local function before copying its value at the declaration',()=>{
  const source='var f=1;function read(){return f}if(true){send([read(),f()===f]);function f(){return f}send(f===read());f=null;send(f)}send([typeof f,f()])'
  for(const minify of [false,true]){
    assert.deepEqual(run(bundle(source,{minify})),[[1,true],true,null,['function',null]])
    assert.deepEqual(run(transformSync(source,{format:'esm',minify}).code),[[1,true],true,null,['function',null]])
  }
})

test('the outer var exists on untaken paths and is unchanged when control skips the declaration',()=>{
  const source='send(f);if(false){function f(){return 3}}send(f);var g=8;outer:{send(g());break outer;function g(){return 2}}send(g)'
  for(const minify of [false,true])assert.deepEqual(run(bundle(source,{minify})),[undefined,undefined,2,8])
})

test('if arms get separate scopes and a labeled declaration remains hoisted',()=>{
  assert.deepEqual(run(bundle('send(f());outer:inner:function f(){return 5}send(f())')),[5,5])
  for(const keepNames of [true,false]){
    const source='var x=1;if(false)function x(){return 1}else function x(){return 2}send([x(),x.name])'
    assert.deepEqual(run(bundle(source,{keepNames})),[[2,'x']])
  }
  assert.deepEqual(run(bundle('let f=7;if(true) function f(){return f}send(f)')),[7])
  assert.throws(()=>bundle('"use strict";if(true) function f(){}'),/strict mode/)
  assert.throws(()=>bundle('again:function f(){} export {}'),/ECMAScript module/)
  assert.throws(()=>bundle('if(true) label:function f(){}'),/single-statement context/)
})

test('a parameter or enclosing lexical declaration prevents copying, var declarations allow it',()=>{
  const source='function fn(f){if(true){function f(){return 2}send(f())}return f}send(fn(4));'+
    'function local(){let f=3;{function f(){}send(typeof f)}return f}send(local());'+
    'function plain(){var f=3;{function f(){return 5}}return f()}send(plain());'+
    'let g=4;{let g=6;{function g(){return 7}send(g())}send(g)}send(g)'
  assert.deepEqual(run(bundle(source)),[2,4,'function',3,5,7,6,4])
})

test('strict regions, generators, async declarations and class methods stay lexical',()=>{
  for(const prefix of ['"use strict";','export {};']){
    assert.deepEqual(run(bundle(prefix+'{function f(){}send(typeof f)}send(typeof f)')),['function','undefined'])
  }
  const source='function fn(){"use strict";{function f(){}}return typeof f}class C{m(){{function f(){}}return typeof f}}'+
    '{function* g(){} async function h(){}}send([fn(),new C().m(),typeof g,typeof h])'
  assert.deepEqual(run(bundle(source)),[['undefined','undefined','undefined','undefined']])
  assert.equal(transformSync('{function f(){}} let f').code,'{\n  let f = function() {\n  };\n}\nlet f;\n')
  assert.equal(transformSync('"use strict";{function f(){}}').code,'"use strict";\n{\n  let f = function() {\n  };\n}\n')
})

test('duplicate declarations share the last body and copy the current value each time',()=>{
  const source='if(true){send(f());function f(){return 1}send(f());f=7;function f(){return 2}}send(f)'
  assert.deepEqual(run(bundle(source)),[2,2,7])
  assert.throws(()=>bundle('"use strict";{function f(){}function f(){}}'),/The symbol "f" has already been declared/)
})

test('a new iteration creates a new function and updates the shared outer binding',()=>{
  const source='const all=[];for(let n of [1,2,3]){function f(){return n}all.push(f)}send([all.map(fn=>fn()),f(),f===all[2]])'
  for(const minify of [false,true]) assert.deepEqual(run(bundle(source,{minify})),[[[1,2,3],3,true]])
  assert.deepEqual(run(bundle('for(let f of [3]){{function f(){return 4}}send(f)}send(typeof f)')),[3,'undefined'])
})

test('nested copies, direct eval, lexical captures and generated names remain independent',async()=>{
  const source='var __rb_set0=9;{function first(){{function second(){return 3}}return second()}}send([first(),__rb_set0])'
  assert.deepEqual(run(bundle(source)),[[3,9]])
  const code=bundle('let a;if(true){function f(){return 4}a=eval("f()")}module.exports=[a,f()]')
  const result=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.deepEqual(result.default,[4,4])
  assert.deepEqual(run(bundle('var f=1;{function f(){return 3}{function f(){return 8}}send(f())}send(f())')),[3,3])
})

test('typescript and source maps retain original locations after synthetic declarations',()=>{
  const source='if (true) {\n  function f(x: number):number {return x+1}\n}\nsend(f(9))'
  const result=transformSync(source,{format:'esm',loader:'ts',sourcemap:'external',sourcefile:'source.ts'})
  assert.deepEqual(run(result.code),[10])
  const rows=result.code.slice(0,result.code.indexOf('send(')).split('\n')
  const pos=new SourceMap(JSON.parse(result.map)).findEntry(rows.length-1,rows.at(-1).length)
  assert.deepEqual([pos.originalSource,pos.originalLine,pos.originalColumn],['source.ts',3,0])
})

test('sloppy script output remains executable as a script with direct eval and a directive',()=>{
  const source='"custom";var f=1;if(true){function f(){return 2}send(eval("f()"))}send(f())'
  assert.deepEqual(run(transformSync(source).code,false),[2,2])
})

test('ES module output reuses an existing top-level function for the Annex B assignment',async()=>{
  for(const taken of [false,true]){
    const source='function f(){return 8}if('+taken+'){function f(){return 9}}'+
      'if(f()!=='+(taken?9:8)+')throw new Error("unexpected outer function")'
    for(const minify of [false,true]){
      for(const code of [bundle(source,{minify}),transformSync(source,{format:'esm',minify}).code]){
        await import('data:text/javascript,'+encodeURIComponent(code))
      }
    }
  }
})

test('unlinked block bindings use their original names only in the parser dump',async()=>{
  const branch='if (on) function action() { return 3 }'
  const names='  let action = function() {\n    return 3;\n  };\n  var action = action;\n'
  assert.equal((await printParsed(branch)).code,'if (on) {\n'+names+'}\n')
  assert.equal((await printParsed('if (on) {} else function action() { return 3 }')).code,'if (on) {\n} else {\n'+names+'}\n')
  assert.equal((await printParsed('if (on) { function action() { return 3 } }')).code,'if (on) {\n'+names+'}\n')
  assert.equal((await printParsed('label: function action() { return 3 }')).code,'label: {\n'+names+'}\n')
  const source='var __rb_set0=4;var on=true;'+branch+' send([action(),__rb_set0]);'
  assert.deepEqual(run(transformSync(source).code,false),[[3,4]])
  assert.deepEqual(run(transformSync(source,{format:'esm'}).code),[[3,4]])
  assert.deepEqual(run(bundle(source)),[[3,4]])
  assert.equal((await printParsed('let f; if (on) function f(){}')).code,'let f;\nif (on) {\n  let f = function() {\n  };\n}\n')
  await assert.rejects(printParsed('"use strict"; if (on) function f(){}'),/strict mode/)
})

test('direct eval keeps a hoisted declaration visible in the raw block',async()=>{
  for(const strict of ['', '"use strict";\n']){
    const src=strict+'if (on) { eval("a()"); function a() {return 6} }'
    assert.equal((await printParsed(src)).code,strict+'if (on) {\n  function a() {\n    return 6;\n  }\n  eval("a()");\n}\n')
  }
  const code=transformSync('var on=true; if(on){send(eval("a()"));function a(){return 6}}send(a())',{format:'esm'}).code
  assert.deepEqual(run(code),[6,6])
})

test('hoisting for eval preserves declaration order and never moves code across a switch clause',async()=>{
  assert.equal((await printParsed('{function a(){} function b(){} eval("")}')).code,
    '{\n  function a() {\n  }\n  function b() {\n  }\n  eval("");\n}\n')
  const src='switch(x){case 1:eval(""); function q(){} break}'
  assert.equal((await printParsed(src)).code,
    'switch (x) {\n  case 1:\n    eval("");\n    function q() {\n    }\n    break;\n}\n')
  const siblings='if (on) {function f(){}} if (other) {eval("")}'
  assert.equal((await printParsed(siblings)).code,
    'if (on) {\n  let f = function() {\n  };\n  var f = f;\n}\nif (other) {\n  eval("");\n}\n')
})

test('a catch parameter keeps its own value while a nested declaration updates the outer var',async()=>{
  assert.equal((await printParsed('try{}catch(e){if(on)function e(){}}')).code,
    'try {\n} catch (e) {\n  if (on) {\n    let e = function() {\n    };\n    var e = e;\n  }\n}\n')
  const src='var e=1;try{throw 2}catch(e){if(true)function e(){return 3}send(e)}send(e())'
  assert.deepEqual(run(bundle(src)),[2,3])
  const destructured='var e=1;try{throw {e:2}}catch({e}){if(true)function e(){return 3}send(e)}send(e)'
  assert.deepEqual(run(bundle(destructured)),[2,1])
})
