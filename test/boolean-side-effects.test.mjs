import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transform} from '../index.mjs'

const print=async source=>(await printParsed(source,{minifySyntax:true})).code
async function evaluate(source,expected){
  for(const minifyWhitespace of [false,true]){
    const out=await transform(source,{minifySyntax:true,minifyWhitespace})
    assert.deepEqual(Function(out.code)(),expected,out.code)
  }
}

test('a pure truth test may discard the right operand but preserves left-hand reads',async()=>{
  for(const value of ['false','""','0','0n','null','void 0']){
    assert.equal(await print('if (x && '+value+') yes(); else no()'),'x, no();\n')
    assert.equal(await print('take(x && '+value+' ? a : b)'),'take((x, b));\n')
    assert.equal(await print('take(!(x || '+value+'))'),'take(!x);\n')
    assert.equal(await print('while ('+value+') next()'),'for (; false; ) next();\n')
  }
  for(const value of ['true','" "','1','1n','/./','(() => {})','function(){}','[1,2]','{a:0}']){
    assert.equal(await print('if (x && '+value+') yes()'),'x && yes();\n')
    assert.equal(await print('take(x || '+value+' ? a : b)'),'take((x, a));\n')
    assert.equal(await print('take(!(x || '+value+'))'),'take(!(x || true));\n')
    assert.equal(await print('for (; '+value+';) next()'),'for (; ; ) next();\n')
  }
})

test('the returned value of && and || still carries its original type',async()=>{
  await evaluate('const x=1; return [x&&" ",x&&0n,x&&[1],x&&{a:0},0||"",0||void 0]', [' ',0n,[1],{a:0},'',undefined])
  await evaluate('let n=0;const x={get v(){n++;return 0}}; if(x.v && 0n)n+=10;else n+=2; return [x.v || [1] ? n : 0,n]',[4,4])
  await evaluate('let o={m(){return this===o}}; let x=0; return [(x||true?o.m:o.m)(),(x&&false?o.m:o.m)()]',[false,false])
  await evaluate('let x=0; return !(x+1 && true)',false)
  await evaluate('try { if (x && false) return 1; let x } catch(e){ return e.name }','ReferenceError')
})

test('observable conditions retain evaluation order, exceptions and short-circuiting',async()=>{
  await evaluate('let n=0; if (0 || void ++n) n+=9; if (1 && [++n]) n+=2; if (1 || {[++n]:0}) n+=4; return n',8)
  await evaluate('let n=0; for (;void ++n;) n+=9; while([++n]){break} return n',2)
  await evaluate('let n=0; if (1 && { [++n]:0 }) n+=2; return n',3)
  await evaluate('try{ if (1 && [...null]) return 1 } catch(e){return e.name}', 'TypeError')
  await evaluate('let n=0; const f=()=>++n; if(f() || typeof f()) f(); return n',2)
})

test('new boolean literals honor printer minification',async()=>{
  const options={minifySyntax:true,minifyWhitespace:true}
  assert.equal((await transform('while(false) f()',options)).code,'for(;!1;)f();\n')
  assert.equal((await transform('return !(x || [0])',options)).code,'return!(x||!0);\n')
})

test('selecting a branch keeps GetValue in delete and typeof, and stops on an abrupt read',async()=>{
  await evaluate('const o={x:1},a=0; return [delete (a || true ? o.x : o.x),o.x]',[true,1])
  await evaluate('let n=0;try{return typeof(n++ && 0 ? 1 : missing)}catch(e){return [n,e.name]}',[1,'ReferenceError'])
  await evaluate('let n=0;const x={get y(){n++;throw 1}};try{if(x.y && 0)n+=7;else n+=4}catch(e){return n}',1)
})
