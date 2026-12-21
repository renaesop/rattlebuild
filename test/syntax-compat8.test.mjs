import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transform} from '../index.mjs'

const syntax = {minifySyntax:true}
const print = async source => (await printParsed(source,syntax)).code
const evaluate = async (source,expected) => {
  for (const minifyWhitespace of [false,true]) {
    const out = await transform(source,{...syntax,minifyWhitespace})
    assert.deepEqual(Function(out.code)(),expected,out.code)
  }
}

test('loop simplification retains tests, lexical scopes, and branch order',async()=>{
  assert.equal(await print('while (1) {}'),'for (; ; ) ;\n')
  assert.equal(await print('while (x) { y(); continue }'),'for (; x; )\n  y();\n')
  assert.equal(await print('for (; a;) { if (x) break; y(); }'),'for (; a && !x; )\n  y();\n')
  assert.equal(await print('for (;;) if (!x) y(); else break;'),'for (; !x; ) y();\n')
  assert.equal(await print('while (x) { if (1) break; z() }'),'for (; x; )\n  break;\n')
  await evaluate('let i=0,s="";while(i++<3){if(i===2)continue;s+=i}return s','13')
  await evaluate('let i=0;while(i++<1){break;var y=3}return [i,y]',[1,undefined])
  await evaluate('let n=0;while(n++<3){continue}return n',4)
  await evaluate('let i=0,s="";for(;i++<5;){if(i===3)break;s+=i}return [i,s]',[3,'12'])
  await evaluate('let i=0,s=""; while(i++<2){let x=i;s+=x} return [i,s]',[3,'12'])
  await evaluate('let n=0; if(true) while(n++<1){if(false)n++} else n=20; return n',2)
  await evaluate('let n=0; for(;n<2;n++)if(n)break;return n',1)
})

test('try folding keeps hoisted bindings, finally effects and lexical scope',async()=>{
  assert.equal(await print('try {} catch (e) { foo() }'),'')
  assert.equal(await print('try {} finally { foo() }'),'foo();\n')
  assert.equal(await print('try { foo() } finally {}'),'foo();\n')
  assert.equal(await print('try { foo() } catch {} finally {}'),'try {\n  foo();\n} catch {\n}\n')
  assert.equal(await print('try {} finally { var x = foo() }'),'var x = foo();\n')
  await evaluate('let x=1; try{}finally{let x=2}return x',1)
  await evaluate('try {}catch(e){var hidden=4}return hidden',undefined)
  await evaluate('let n=0;try{throw 3}catch(x){n=x}finally{n++}return n',4)
  await evaluate('try{return 1}finally{return 2}',2)
})

test('logical regrouping preserves short-circuit order and nullish grammar',async()=>{
  assert.equal(await print('return a && ((b && c) && (d && e))'),'return a && b && c && d && e;\n')
  assert.equal(await print('a || (b && c)'),'a || b && c;\n')
  assert.equal(await print('return a ?? (b ?? c)'),'return a ?? b ?? c;\n')
  await evaluate('let n=0;return [(n++ && ++n) || (++n && n++),n]',[2,3])
  await evaluate('let n=0;return [(null??n++)||1,0??(n&&2),n]',[1,0,1])
})

test('string length counts UTF-16 units without removing evaluated substitutions',async()=>{
  assert.equal(await print("a='𠀀π'.length"),'a = 3;\n')
  assert.equal(await print('a=``.length'),'a = 0;\n')
  await evaluate('let n=0;return [`a${++n}`.length,n,delete "abc".length]',[2,1,false])
  assert.throws(Function(await print('"use strict";"abc".length=0')), TypeError)
})

test('immediate arrows keep lexical this and distinguish value and statement bodies',async()=>{
  assert.equal(await print('(() => a())()'),'a();\n')
  assert.equal(await print('return (()=>{x})()'),'return void x;\n')
  await evaluate('let n=0;function f(){return [(()=>this.x)(),(()=>{n++})(),n]}return f.call({x:2})',[2,undefined,1])
  await evaluate('let n=1;return (()=>++n)(n++)',3)
  assert.throws(Function(await print('(()=>missing)()')),ReferenceError)
})

test('unwrapped expression statements terminate after a function body',async()=>{
  await evaluate('try{}finally{var f=function(){return 1}}return f()',1)
  await evaluate('let f,i=0;while(i++<1){f=()=>{return 2}}return f()',2)
})
