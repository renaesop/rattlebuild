import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

// Hand-written Script / FunctionBody fixtures. Keep literal outcomes and
// check both source syntax and generated behavior with an independent engine.
function value(source, expected) {
  assert.deepEqual(new Function(source)(),expected)
  for (const minify of [true,false]) {
    const {code}=transformSync(source,{minify})
    assert.deepEqual(new Function(code)(),expected,code)
  }
}

function invalid(...sources) {
  for (const source of sources) {
    assert.throws(()=>new Function(source), SyntaxError, source)
    for (const minify of [true,false]) assert.throws(()=>transformSync(source,{minify}),SyntaxError,source)
  }
}

test('ECMA-262 ExponentiationExpression allows UpdateExpression on the left and recurses on the right',()=>{
  value('let n=2;return [n++ ** 3, ++n ** 2,2 ** 3 ** 2,2 ** -2,(-2) ** 2,n];',[8,16,512,0.25,4,4])
  invalid('-2 ** 2','!x ** y','delete x.y ** 0','2 ** -x ** 2','typeof f() ** 2')
})

test('ECMA-262 ShortCircuitExpression requires grouping to mix nullish coalescing and logical operators',()=>{
  value('let n=0;return [null??(0||1), (1&&null)??2, 3??++n??4,(0??1)&&++n,n]',[1,2,3,0,0])
  invalid('0 ?? 1 && 2','a && b ?? c','a ?? b || c','a || b ?? c','a || b && c ?? d','a && b ?? c && d')
})

test('ECMA-262 ASI handles line terminators in comments, postfix updates and the do-while exception',()=>{
  for(const separator of ['\n','\r','\r\n','\u2028','\u2029']){
    value('let x=0,y=1; x/*'+separator+'*/++y; return [x,y]',[0,2])
    value('return /*'+separator+'*/ 42;',undefined)
    invalid('throw /*'+separator+'*/ 42', '(x)/*'+separator+'*/=>x')
  }
  value('let n=0;do n++;while(n<2) n+=2; return n',4)
  value('let a=1,b=3;return [a++ + b,--b + a, a, b]',[4,4,2,2])
  value('const async=3;async\nfunction f(){return 7}return f();',7)
  value('function* f(){yield\n+1;yield 2}return [...f()]',[undefined,2])
  invalid('for(let i=0\ni<2\ni++){}','if(true)\nelse x()')
})

test('ECMA-262 assignment and update targets exclude optional chains and non-references',()=>{
  value('let a={x:0};(a?.x); (a).x+=3; let b={a}; (b?.a).x++; return a.x',4)
  invalid('a?.x = 0','a?.[x]++','++a?.b.c','(x+y)=3','++false','x + y += 3','(a,b) = 2','a?.b.c ??= 1')
})

test('ECMA-262 arrows require a binding list in an assignment expression position',()=>{
  value('const f=x=>y=>x+y;return f(2)(3)',5)
  invalid('a + x => x','1 => 1','(x + y) => x','(...args, x) => 0','(...args,) => 0','(x, x)=>0')
})

test('ECMA-262 lexical goals distinguish a regexp statement from division after a call',()=>{
  value('let n=0; if(true) /a/.test("a") && n++; else /b/.test("b"); return n',1)
  value('const obj={if(){return 8}}; return [obj.if(1)/2, (1+3)/2]',[4,2])
})

test('ECMA-262 methods and arrows inherit super and new.target in the right contexts',()=>{
  value('class B{get n(){return 42}}class D extends B{constructor(){super();this.read=()=>[super.n,new.target===D]}}return new D().read()',[42,true])
  value('const x={__proto__:{n:42},f(){return super.n}};return x.f()',42)
  invalid('super.x','super()','class B{constructor(){super()}}','class D extends B{m(){super()}}',
    'class D extends B{constructor(){function f(){super()}}}', 'const x={f(){return function(){return super.n}}}')
  assert.throws(()=>transformSync('new.target'),SyntaxError)
})

test('ECMA-262 optional chains cannot directly tag templates',()=>{
  invalid('a?.b`x`','a?.b.c`y`','a?.()`x`')
  value('const a={b:()=>1};return (a?.b)`x`',1)
})

test('ECMA-262 constructors must finish before an optional chain starts',()=>{
  const message='Cannot use an unparenthesized optional chain inside the target of "new"'
  for(const source of ['new F?.slot','new F?.[key]','new F?.(value)','new F.slot?.()','new (F?.slot)?.x','new new F()?.x']){
    assert.throws(()=>new Function(source),SyntaxError)
    for(const minify of [false,true])assert.throws(()=>transformSync(source,{minify}),error=>{
      assert.equal(error.errors[0].text,message)
      assert.equal(error.errors[0].location.column,source.lastIndexOf('?.'))
      assert.equal(error.errors[0].location.length,2)
      return true
    })
  }
  value('const o={C:class{constructor(v){this.x=v}}};return new (o?.C)(42).x',42)
  value('class F {x=7};return new F()?.x',7)
  value('const obj={k:"C"}, ns={C:class{}};return new ns[obj?.k]() instanceof ns.C',true)
  value('class F{constructor(){return class{get x(){return 42}}}};return new new F()()?.x',42)
  assert.throws(()=>transformSync('new F<T>?.(a)',{loader:'ts'}),{message})
  assert.equal(transformSync('new F<Thing>()?.x',{loader:'ts'}).code,'new F()?.x;\n')
})
