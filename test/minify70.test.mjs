import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const shorten=source=>transformSync(source,{minifyIdentifiers:true}).code
const moduleURL=source=>'data:text/javascript,'+encodeURIComponent(source)

test('private environments separate nested declarations and share getter and setter bindings',()=>{
  const source=`class Parent {
    #value = 1
    #other = 9
    make() {
      const outer=this
      return new class {
        #value = 2
        #value2 = 3
        get #sum(){return this.#value + this.#value2}
        set #sum(next){this.#value = next}
        read(){this.#sum = 4;return [this.#sum,outer.#other,#value in this,#value in outer]}
      }
    }
    read(){return this.#value}
  }
  const obj = new Parent()
  return [obj.read(),obj.make().read()]`
  const normal=transformSync(source).code
  assert.match(normal,/#value2 = 2;/)
  assert.match(normal,/#value22 = 3;/)
  const compact=shorten(source)
  assert.doesNotMatch(compact,/#value|#other|#sum/)
  for(const text of [normal,compact])assert.deepEqual(Function(text)(),[1,[7,9,true,false]])
  assert.throws(()=>shorten('class A{ #bad; #bad; }'))
})

test('private references respect heritage, outer uses and private names visible to eval',()=>{
  const source=`class Outer {
    #Base=class {}
    inner(){return class extends this.#Base { #Base=5; read(){return this.#Base} }}
  }
  const C=new Outer().inner()
  return new C().read()`
  assert.equal(Function(shorten(source))(),5)
  const dynamic=shorten('class C { #long=4; get(){return eval("this.#long")} } return new C().get()')
  assert.match(dynamic,/#long/)
  assert.equal(Function(dynamic)(),4)
})

test('module aliases shorten import bindings and retain public export names and re-exports',async()=>{
  const dep=moduleURL('export const number=4; export default 6')
  const source=`
    import first, {number} from "${dep}"
    import * as lib from "${dep}"
    export const explicit = number + first
    function longName(){return {number, sum:explicit + lib.number}}
    export {longName, longName as also, number}
    export {number as forwarded} from "${dep}"
  `
  const output=shorten(source)
  assert.match(output,/number as \w/)
  assert.doesNotMatch(output,/function longName|import first|as lib /)
  const m=await import(moduleURL(output))
  assert.equal(m.explicit,10)
  assert.equal(m.forwarded,4)
  assert.equal(m.number,4)
  assert.equal(m.longName,m.also)
  assert.deepEqual(m.longName(),{number:4,sum:14})
  assert.match(shorten('export default function foo() {}'),/^export default function o\(\)/)
})

test('direct eval protects visible bindings but sibling and nested parameters can shrink',()=>{
  const output=shorten(`
    function local() {
      function add(longFirst,longSecond){return longFirst+longSecond}
      return (eval)("add(2,3)")
    }
    function other() {
      function add(longFirst,longSecond){return longFirst-longSecond}
      return [(0,eval)("typeof longFirst"), add(8,2)]
    }
    return [local(),other()]
  `)
  assert.equal(output.match(/function add\(/g)?.length,1)
  assert.doesNotMatch(output,/longSecond/)
  assert.deepEqual(Function(output)(),[5,['undefined',6]])
  const hidden=shorten('function f(){function g(){return eval("later")}var later=7;return g()} return f()')
  assert.equal(Function(hidden)(),7)
})

test('with preserves intercepted and hoisted names but inner lexical declarations remain local',()=>{
  const output=shorten(`
    return (()=>{let local=1, outer=2
      with(target){var hoisted=3;let local=4;hoisted++;local++;outer++;log(local)}
      return [local,outer,hoisted]
    })()`)
  assert.doesNotMatch(output,/\blocal\b/)
  const target={outer:10,hoisted:20,local:30}, seen=[]
  assert.deepEqual(Function('target','log',output)(target,x=>seen.push(x)),[1,2,undefined])
  assert.deepEqual(target,{outer:11,hoisted:4,local:30})
  assert.deepEqual(seen,[5])
})

test('ordinary functions use their own arguments while arrows capture enclosing bindings',()=>{
  const output=shorten(`
    return (()=>{
      var arguments=12
      function first(x=arguments){var arguments;return [x.length,arguments.length]}
      function second(x=arguments){let arguments=8;return [x.length,arguments]}
      return [first(),second(),((x=arguments)=>[x,arguments])()]
    })()`)
  assert.doesNotMatch(output,/var arguments = 12|let arguments = 8/)
  assert.deepEqual(Function(output)(),[[0,0],[0,8],[12,12]])
})

test('parameter defaults read outer names before function body var initialization',()=>{
  const output=shorten(`
    function first(input=outside){var outside=3;return [input,outside]}
    function second(input=outside){var outside=4;return [input,outside]}
    return [first(),second()]
  `)
  assert.deepEqual(Function('outside',output)(9),[[9,3],[9,4]])
  assert.throws(()=>Function(output)(),ReferenceError)
})

test('inner class bindings cover heritage and nested class expressions',async()=>{
  const m=await import(moduleURL(shorten(`
    export class Derived extends Object {static me(){return Derived}}
    const ClassExpr=class Internal extends Object { static me(){return Internal} }
    export {ClassExpr}
  `)))
  assert.equal(m.Derived.me(),m.Derived)
  assert.equal(m.ClassExpr.me(),m.ClassExpr)
})

test('parameter shadowing can make a named function expression redundant',()=>{
  const min=source=>transformSync(source,{minifySyntax:true}).code
  const output=min('let value = function label(label){var label;return label}; return value(9)')
  assert.doesNotMatch(output,/function label/)
  assert.equal(Function(output)(),9)
  const recursive=min('let f=function count(x){return x?1+count(x-1):0};return f(3)')
  assert.equal(Function(recursive)(),3)
})

test('a wrapper that only declares functions has no eager work',()=>{
  const output=shorten('(()=>{ var value; function f(x=effect()){return x} (x=>value); })()')
  assert.match(output,/^\/\* @__PURE__ \*\//)
  const events=[]
  Function('effect',output)(()=>events.push('default'))
  for(const source of [
    '(()=>{const x=effect()})()',
    '(()=>{class C { static x=effect() }})()',
    '(()=>{({[effect()](){}})})()',
    '(()=>{(()=>effect())()})()',
  ]){
    const text=shorten(source)
    assert.doesNotMatch(text,/^\/\* @__PURE__ \*\//)
    Function('effect',text)(()=>events.push('called'))
  }
  assert.deepEqual(events,['called','called','called','called'])
})

test('nested arrow defaults use distinct slots without capturing outer references',()=>{
  const output=shorten('return ((first=second=>first===second,second=0)=>[first(first),first(second)])()')
  assert.deepEqual(Function(output)(),[true,false])
  const assignment=shorten('let f; return ((f=x=>x+1, f(2)), f(3))')
  assert.equal(Function(assignment)(),4)
})

test('a catch parameter and a hoisted var can use the same spelling',()=>{
  const output=shorten(`return (()=>{
    const values=[]
    try{throw 4}catch(caught){var caught=5;values.push(caught)}
    return [values,caught]
  })()`)
  assert.deepEqual(Function(output)(),[[5],undefined])
})

test('a named generator shadows an outer name throughout its own body',()=>{
  const output=shorten(`return (()=>{
    let value=7
    return [(function* value(){yield typeof value})().next().value,value]
  })()`)
  assert.deepEqual(Function(output)(),['function',7])
})

test('a repeated var declaration cannot split a public module binding',async()=>{
  const output=shorten('export var exposed=1; var exposed=2; export function getValue(){return exposed}')
  const m=await import(moduleURL(output))
  assert.equal(m.exposed,2)
  assert.equal(m.getValue(),2)
})

test('import attributes are public keys even when a local shares their spelling',()=>{
  for(const keyword of ['with','assert']){
    const output=shorten(`import data from "dep" ${keyword} {type:"json"};const type=1;record(type,data)`)
    assert.match(output,/\{ type: "json" \}/)
    assert.doesNotMatch(output,/const type =/)
  }
})

test('new.target remains a meta-property when a lexical target is shortened',async()=>{
  const output=shorten('const target=1; export function check(){return [target,new.target]}')
  assert.match(output,/new\.target/)
  const {check}=await import(moduleURL(output))
  assert.deepEqual(check(),[1,undefined])
  assert.deepEqual(new check(),[1,check])
})
