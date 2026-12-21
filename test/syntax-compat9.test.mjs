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

test('switch labels and nested bodies are printed at separate indentation levels',async()=>{
  assert.equal((await transform('switch(x){case 1:case 2: f();break;default:g()}h()',{})).code,
    'switch (x) {\n  case 1:\n  case 2:\n    f();\n    break;\n  default:\n    g();\n}\nh();\n')
  assert.equal((await transform('switch(x){case a ? b : c: { let y = 2 }}',{})).code,
    'switch (x) {\n  case a ? b : c: {\n    let y = 2;\n  }\n}\n')
  await evaluate('let v=0;switch(1){case 1:switch(2){case 2:v++}break;default:v=3}return v',1)
})

test('constant switches respect strict equality, default placement and fall-through',async()=>{
  assert.equal(await print('switch(1){case "1":a();break;default:b();case 2:c()}'),'b(), c();\n')
  assert.equal(await print('switch(2){default:a();case 2:b();break;case 2:c()}'),'b();\n')
  assert.equal(await print('switch(x){}'),'x;\n')
  assert.equal(await print('switch(3){case 0:f()}'),'')
  await evaluate('let n=0;switch(n++){}return n',1)
  await evaluate('let s="";switch(0x1){case true:s+="a";break;default:s+="b";case 1:s+="c";case 2:s+="d"}return s','cd')
  await evaluate('let n=0;switch(3){case ++n:break;default:n+=10;case ++n:n+=20}return n',32)
  await evaluate('let n=0;switch(0){case 0:n+=1;case ++n:n+=2}return n',3)
})

test('switch reduction preserves abrupt completions, declarations and TDZ',async()=>{
  assert.equal(await print('switch(1){case 1: { let x = f(); break } default: g()}'),'{\n  let x = f();\n}\n')
  assert.equal(await print('switch(1){case 0: x; case 1: return x}'),'return x;\n')
  await evaluate('let n=0;for(let v of [1,2])switch(0){case 0:n+=v;continue;default:n+=10}return n',3)
  await evaluate('let x=1;switch(1){case 1:{let x=2;break}default:x=0}return x',1)
  await evaluate('switch(0){case 1:var x=42}return x',undefined)
  await evaluate('let n=0;for(let i=0;i<3;i++){switch(1){case 1:continue;default:break}n++}return n',0)
  assert.throws(Function(await print('let x=1;switch(1){case 0:let x;case 1:return x}')),ReferenceError)
})

test('switch with a single test and a default branch uses one strict comparison',async()=>{
  assert.equal(await print('switch(x){default:a();break;case 1:b()}'),'x === 1 ? b() : a();\n')
  await evaluate('let x="1",s="";switch(x){case 1:s+="a";break;default:s+="b"}return s','b')
  await evaluate('let n=0;switch(n++){case 0:n+=2;break;default:n+=3}return n',3)
  await evaluate('let n=1;switch(n){case 1:if(n)break;n+=2;default:n+=4}return n',1)
})

test('printing omits only redundant groups around statements and atoms',async()=>{
  for (const minifySyntax of [false,true]) {
    assert.equal((await printParsed('let y = [(x), ...(z)]',{minifySyntax})).code,'let y = [x, ...z];\n')
    assert.equal((await printParsed('if ((x << y) === z) throw x',{minifySyntax})).code,'if (x << y === z) throw x;\n')
    assert.equal((await printParsed('(a=b,c)',{minifySyntax})).code,'a = b, c;\n')
  }
  await evaluate('("use strict");return this===globalThis',true)
  await evaluate('let y={x:2,f(){return this.x}};return [(y.f)(),(y).f(),(2).toString()]',[2,2,'2'])
  await evaluate('let x={},y=2; ({a:y}={a:3});return y',3)
  await evaluate('let x=0;for (let y=("x" in {});!y;y=true)x++;return x',1)
  await evaluate('let a=null;return (a?.x)??2',2)
  assert.throws(Function(await print('let a=null;return (a?.x).y')),TypeError)
})

test('for-of ambiguity, arrow expression statements and nested directives retain groups',async()=>{
  assert.equal((await transform('for ((async) of []) ;',{})).code,'for ((async) of []) ;\n')
  assert.equal((await transform('(x => function(){})',{})).code,'((x) => function() {\n});\n')
  await evaluate('(("use strict"));return this===globalThis',true)
  await evaluate('let async; for ((async) of [1,2]){}return async',2)
})
