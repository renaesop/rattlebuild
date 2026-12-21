import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transform} from '../index.mjs'

const print=async(source,minifySyntax=true)=>(await printParsed(source,{minifySyntax})).code
async function check(source,expected) {
  for(const minifyWhitespace of [false,true]) {
    const {code}=await transform(source,{minifySyntax:true,minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('Boolean uses the value of one argument and retains the original short circuit',async()=>{
  assert.equal(await print('a=Boolean()'),'a = false;\n')
  assert.equal(await print('a=Boolean(x)'),'a = !!x;\n')
  assert.equal(await print('a=Boolean(!x)'),'a = !x;\n')
  assert.equal(await print('a=Boolean(x ? y>2 : z<0)'),'a = x ? y > 2 : z < 0;\n')
  assert.equal(await print('a=Boolean((x >>> y) !== 0)'),'a = !!(x >>> y);\n')
  assert.equal(await print('a=Boolean((x | y) !== 0)'),'a = (x | y) !== 0;\n')
  assert.equal(await print('a=Boolean(x)',false),'a = Boolean(x);\n')
  await check('let n=0; const x={get v(){return ++n}}; return [Boolean(x.v),Boolean(!x.v && !x.v),Boolean(n===2 || x.v),n]',[true,false,true,2])
  await check('const x=0n; return [Boolean((x|x)!==0),Boolean(x),Boolean(Symbol())]',[true,false,true])
})

test('only the unshadowed ordinary Boolean call may be replaced',async()=>{
  await check('function f(Boolean){return Boolean(3)} return f(x=>x+1)',4)
  await check('function f(){return Boolean(3);function Boolean(x){return x}}return f()',3)
  await check('let o={Boolean(x){return this===o?x:0}};return o.Boolean(7)',7)
  await check('try{return Boolean(1);let Boolean}catch(e){return e.name}','ReferenceError')
  await check('let n=0;return [Boolean(0,++n),Boolean(...[0,++n]),n,new Boolean(0).valueOf()]',[false,false,2,false])
  await check('const x=1;return [Boolean(x).valueOf(), Boolean(0)**2,delete Boolean(x),typeof Boolean(x)]',[true,0,true,'boolean'])
})

test('logical values are only already boolean when both possible results are boolean',async()=>{
  assert.equal(await print('a=!!(!b || !c)'),'a = !b || !c;\n')
  assert.equal(await print('a=!!(!b && !c)'),'a = !b && !c;\n')
  await check('let n=0;return [!!(!n||!++n),!!(!n&&++n),!!(n&&0),n]',[true,true,false,1])
  await check('let n=0;try{Boolean(++n && missing)}catch(e){return [n,e.name]}',[1,'ReferenceError'])
})

test('string addition uses the canonical regexp flags and preserves user coercion',async()=>{
  for (const min of [false,true]) {
    assert.equal(await print("a='' + /ab/ig",min),'a = "/ab/gi";\n')
    assert.equal(await print("a=/x/.constructor+''",min),'a = "function RegExp() { [native code] }";\n')
    assert.equal(await print("a=''+'x'.constructor",min),'a = "function String() { [native code] }";\n')
  }
  await check("let n=0;let x={get constructor(){n++;return 7}};return [''+x.constructor,n]",['7',1])
  await check("let n='';let x={[Symbol.toPrimitive](hint){n+=hint;return 1}};return [''+x,x+'',n]",['1','1','defaultdefault'])
  await check("try{return ''+Symbol()}catch(e){return e.name}",'TypeError')
})

test('boolean conversion after nullish and sequence evaluation preserves all prior reads',async()=>{
  assert.equal(await print('a=!!(!x ?? y)'),'a = !x;\n')
  assert.equal(await print('a=!!(!x ?? y)',false),'a = !!!x;\n')
  assert.equal(await print('a=!!(x,y)'),'a = (x, !!y);\n')
  assert.equal(await print('if(!(x,y)) return z'),'if (x, !y) return z;\n')
  await check("let x=1,y=0;let o={if(...args){return args}};return o.if(!(x,y))",[true])
  await check("let n=0;return [!!(!n ?? ++n),!!(n++,n),n]",[true,true,1])
  await check("let n=0;try{return !!(missing,n)}catch(e){return e.name}",'ReferenceError')
})

test('empty input and dynamic global environments do not introduce new references',async()=>{
  assert.equal(await print(''),'')
  assert.match(await print("globalThis['Boolean']=x=>x;return Boolean('y')"),/return .*Boolean\("y"\)/)
  await check("let m={Boolean(x){return x}};with(m){return Boolean('x')}",'x')
  await check("var Bool\\u0065an=x=>x;return Boolean(7)",7)
})
