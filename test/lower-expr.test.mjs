import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const print = async (input, target='es2015', options={}) => (await transform(input,{target,...options})).code
const run = async (input, target='es2015') => {
  const code = await print(input,target)
  assert.doesNotMatch(code, /\*\*|\?\?|\?\.|&&=|\|\|=/)
  return Function(code)()
}

test('exponentiation respects associativity, precedence, coercion order and signed zero', async () => {
  assert.deepEqual(await run('let x = 2; return [2 ** 3 ** 2, x++ ** 2 + 3, ++x ** 2, x **= 3, x, (-0) ** 3]'),
    [512, 7, 16, 64, 64, -0])
  const code = 'let order=""; function f(n){order+=n; return { valueOf(){order+="!"+n; return n} }} return [f(2) ** f(3), order]'
  assert.deepEqual(await run(code), [8, '23!2!3'])
  assert.match(await print('x **= y','es2016'), /\*\*=/)
})

test('coalescing captures only the left operand and evaluates its fallback lazily', async () => {
  const code = 'let n=0; function get(x){ n++; return x } return [get(false) ?? get(9), get(0) ?? get(6), get(null) ?? get() ?? get(8), n]'
  assert.deepEqual(await run(code,'es2019'), [false,0,8,5])
  assert.deepEqual(await run('function f(x,y=this.x ?? arguments[0]){return y} return [f.call({},4), f.call({x:0},9)]'),[4,0])
  assert.match(await print('x ?? y','es2020'), /\?\?/)
})

test('logical assignment short-circuits writes and reads getters only once', async () => {
  const source = 'let n=0,s=""; const o={get x(){s+="g";return n},set x(v){s+="s";n=v}}; function rhs(){s+="r"; return 3} return [o.x &&= rhs(),o.x ||= rhs(),o.x ??= rhs(),o.x &&= rhs(),s,n]'
  assert.deepEqual(await run(source),[0,3,3,3,'ggrsggrs',3])
  assert.deepEqual(await run('let a=0,b=null; const c=1; return [a ||= b ??= 2, a, b, c ||= 3, c ??= 4]'),[2,2,2,1,1])
  assert.match(await print('a ||= b','es2021'), /\|\|=/)
  const partial=await print('a ??= b ?? c', 'es2020')
  assert.doesNotMatch(partial, /\?\?=/)
  assert.match(partial, /\?\?/)
})

test('computed assignment captures the base, key expression and converted property key', async () => {
  const source = 'let order=""; const key=Symbol(), a={[key]:2}, b={}; let ref=a; function get(){order+="o";return ref} function index(){order+="k";return key} function rhs(){order+="r";ref=b;return 3} return [get()[index()] **= rhs(),a[key],b[key],order]'
  assert.deepEqual(await run(source), [8,8,undefined,'okr'])
  const converted = 'let n=0; const o={x:0}, key={toString(){n++;return "x"}}; o[key] ||= 4; return [o.x,n]'
  assert.deepEqual(await run(converted),[4,1])
  const abrupt = 'let n=0; const key={toString(){n++;return "x"}}; try{null[key] ||= 2}catch(e){return [e.name,n]}'
  assert.deepEqual(await run(abrupt), ['TypeError',0])
})

test('optional chains stop before keys, calls and subsequent ordinary segments', async () => {
  const source = 'let n=0; const o={x:{v:7, m(y){return this.v+y}}}; const get=()=>null; return [get()?.[n++].x(),o?.x.m(2),o.x?.m(3),o?.x?.m?.(4),get()?.m(n++),n]'
  assert.deepEqual(await run(source,'es2019'),[undefined,9,10,11,undefined,0])
  const grouped='const x=null; try{return (x?.y).z}catch(e){return e.name}'
  assert.equal(await run(grouped),'TypeError')
  assert.match(await print('x?.m?.(1)','es2020'), /\?\./)
})

test('optional calls preserve method receivers without relying on a user-defined call property', async () => {
  const source='let n=0; function m(x){return this.v+x} m.call=0; const o={v:8, get m(){n++;return m}}; function get(){n++;return o} return [get().m?.(1),get()["m"]?.(2),(o.m)?.(3),n]'
  assert.deepEqual(await run(source),[9,10,11,5])
  const indirect = 'const __localOnlyForOptionalEval=2; return eval?.("typeof __localOnlyForOptionalEval")'
  assert.equal(await run(indirect),'undefined')
  assert.equal(await run('"use strict"; const o={m(){return this}}; return (0,o.m)?.()'),undefined)
})

test('delete propagates through the continuous optional chain, but not beyond parentheses', async () => {
  const source='let n=0; const a={b:{c:1}}; return [delete a?.b.c,delete null?.[n++],delete (a?.b),a.b,n]'
  assert.deepEqual(await run(source),[true,true,true,undefined,0])
  assert.equal(await run('try{return delete (null?.b).x}catch(e){return e.name}'),'TypeError')
})

test('nested target rewrites keep parameter scopes, branch order and compiler-name collisions intact', async () => {
  const source='let __rbv=7; const o={x:2}; const f=(n=o?.x ?? 1)=>n ** 2; return [f(),(o.x ??= 3),__rbv, null?.x ?? (o?.x ** 3)]'
  for(const minify of [true,false]) {
    const code=await print(source,'es2015',{minify})
    assert.doesNotMatch(code,/\*\*|\?\?|\?\./)
    assert.deepEqual(Function(code)(),[4,2,7,8])
  }
  const ts=await print('const a: {x:number} = {x:3}; return (a?.x ?? 0) ** 2', 'es2015',{loader:'ts'})
  assert.equal(Function(ts)(),9)
})

test('unsafe lowering fails explicitly instead of producing code with different bindings', async () => {
  for(const input of ['function f(Math){return 2 ** 3}', 'function f(Reflect,obj){return obj.m?.()}',
    'with (obj) x ||= 3','async function f(a){return a ?? await g()}', 'function f(o){return o?.m(eval("x"))}']) {
    await assert.rejects(print(input,'es2015'), /lower|unsupported/i, input)
  }
  const source='return ["x?.m()","a ?? b","x ** y","q ||= r"]'
  assert.deepEqual(Function(await print(source))(),['x?.m()','a ?? b','x ** y','q ||= r'])
})

test('grouping preserves references while a short-circuit operator returns a value', async () => {
  const input = '"use strict"; const o={m(){return this===o}}; return [(o.m)?.(),(false || o.m)?.(),(o.m && o.m)?.(),(o.m ?? o.m)?.(),(true ? o.m : o.m)?.(),(o?.m)?.(),((o?.m))()]'
  assert.deepEqual(await run(input),[true,false,false,false,false,true,true])
  const constructed='"use strict"; const o={C:function(){return function(){return this===undefined}}};return (new o.C)?.()'
  assert.equal(await run(constructed),true)
  const grouped='let n=0;const o=null;const skipped=(o?.m)?.(n++); try{(o?.m)(n++)}catch(e){return [skipped,n,e.name]}'
  assert.deepEqual(await run(grouped),[undefined,1,'TypeError'])
  const polluted = 'const a=null; Array.prototype[0]=()=>42; try{(a?.m)();return 99}catch(e){return e.name}'
  assert.equal(runInNewContext('(function(){'+await print(polluted)+'})()'), 'TypeError')
})

test('nested lowering is bounded and long ordinary member chains do not grow the call stack', async () => {
  const long='o'+'.x'.repeat(1200)+'?.value'
  assert.doesNotMatch(await print(long), /\?\./)
  for(const op of [' ?? ', '?.', ' ** ', ' ||= ']) {
    await assert.rejects(print('a'+(op+'a').repeat(2048)), e=>e instanceof SyntaxError && /nesting limit/i.test(e.message))
  }
  assert.equal(await run('return null ?? 7'),7)
})

test('temporaries retain lexical context and the original receiver when arguments reassign a variable', async () => {
  const lexical='class B{ m(x){return this.y+x} } class C extends B{ f(){return super.m?.(2)} } const obj=new C(); obj.y=3; function f(){return null ?? new.target} return [obj.f(), new f()===f]'
  assert.deepEqual(await run(lexical),[5,true])
  const invoke='const a={x:9,m(){return this.x}}; let o=a; return [o.m?.(o={x:2}),o.x]'
  assert.deepEqual(await run(invoke),[9,2])
  const assign='let n=0; const obj={get x(){o={};return 0},set x(v){n=v}}; let o=obj; const x=(o.x ||= 2);return [x,n,o.x]'
  assert.deepEqual(await run(assign),[2,2,undefined])
})

test('exponentiation follows ToNumeric for BigInt values and objects in source order',async()=>{
  assert.deepEqual(await run('let x=2n; return [x **= 10n,x,(-3n) ** 3n,0n ** 0n]'),[1024n,1024n,-27n,1n])
  const code=await print('return x ** y')
  const pow=Function('x','y',code)
  assert.equal(pow(3n,4n),81n)
  assert.throws(()=>pow(1n,-1n),RangeError)
  assert.throws(()=>pow(1n,2),TypeError)
  const order=[]
  assert.equal(pow({valueOf(){order.push('first');return 4n}}, {valueOf(){order.push('second');return 2n}}),16n)
  assert.deepEqual(order,['first','second'])
})
