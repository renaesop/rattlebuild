import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printBundle,buildSync} from '../index.mjs'

const config=useDefineForClassFields=>({compilerOptions:{experimentalDecorators:true,useDefineForClassFields}})
const opts=define=>({loader:'ts',tsconfigRaw:config(define),mangleProps:/_$/,
  mangleCache:{read_:'r',plain_:'p',marked_:'m'}})

for(const define of [true,false]) for(const static_ of [false,true]) {
  const prefix=static_?'static ':''
  test('legacy decorators keep bracket names and authored key comments, define='+define+', static='+static_,()=>{
    const source=`class View {
      @inspect ${prefix}fixed = 1
      @inspect ${prefix}read_ = 2
      @inspect ${prefix}['plain_'] = 3
      @inspect ${prefix}[/* @__KEY__ */ 'stable'] = 4
      @inspect ${prefix}[/* @__KEY__ */ 'marked_'] = 5
    }`
    const plan=printBundle({files:{'a.ts':source},entryPoints:['a.ts'],write:false,bundle:true,
      tsconfigRaw:config(define),mangleProps:/_$/,mangleCache:opts(define).mangleCache}).outputFiles[0].text
    assert.doesNotMatch(plan,/__rbD|__rbC|var _a|@__KEY__ \*\/ "fixed"/)
    assert.match(plan,/inspect\n\], View(?:\.prototype)?, "fixed", 2\)/)
    assert.match(plan,/inspect\n\], View(?:\.prototype)?, \/\* @__KEY__ \*\/ "r", 2\)/)
    assert.match(plan,/inspect\n\], View(?:\.prototype)?, "plain_", 2\)/)
    assert.match(plan,/inspect\n\], View(?:\.prototype)?, \/\* @__KEY__ \*\/ "stable", 2\)/)
    if(!define) assert.match(plan,/this\.m = 5;/)
    for(const mangleQuoted of [false,true]) for(const minifyWhitespace of [false,true]){
      const {code}=transformSync(source+'; send('+ (static_?'View':'new View()')+')',{...opts(define),mangleQuoted,minifyWhitespace})
      const names=[],seen=[]
      Function('inspect','send',code)((_,key)=>{names.push(key)},obj=>seen.push(Object.keys(obj),Object.values(obj)))
      const expected=['fixed','r',mangleQuoted?'p':'plain_','stable','m']
      assert.deepEqual(names,expected)
      assert.deepEqual(seen,[expected,[1,2,3,4,5]])
      if(minifyWhitespace)assert.doesNotMatch(code,/__KEY__/)
    }
  })
}
test('decorated methods share descriptors across quoted, annotated and dynamic computed keys',()=>{
  const source=`class Item {
    @decorate ["plain_"](){return 1}
    @decorate [/* @__KEY__ */ "marked_"](){return 2}
    @decorate [key](){return 3}
  }
  const item=new Item()
  send(item["plain_"](),item.marked_(),item[id]())`
  for(const mangleQuoted of [false,true]){
    const {code}=transformSync(source,{...opts(true),mangleQuoted})
    const id=Symbol(),events=[]
    const key={[Symbol.toPrimitive](hint){events.push(hint);return id}}
    const decorate=(_,name,d)=>{
      events.push(name)
      const base=d.value
      d.value=function(){return 10+base.call(this)}
    }
    Function('decorate','key','id','send',code)(decorate,key,id,(...x)=>events.push(x))
    assert.deepEqual(events,['string',mangleQuoted?'p':'plain_','m',id,[11,12,13]])
  }
})

for(const [define,lower] of [[true,false],[false,false],[true,true]]) {
  test('parameter properties precede ordinary own keys, define='+define+', lower='+lower,()=>{
    const source=`class Sample {
      static { events.push("before") }
      a = 1
      static { events.push("middle") }
      constructor(public b=2,public d=4) {}
      static { events.push("after") }
      c = 3
    }`
    const options={loader:'ts',tsconfigRaw:config(define),supported:{'class-field':!lower}}
    const {code}=transformSync(source+'; send(new Sample)',options)
    const events=[]
    Function('events','send',code)(events,item=>events.push(...Object.entries(item)))
    assert.deepEqual(events,['before','middle','after',['b',2],['d',4],['a',1],['c',3]])
    assert.match(code,/class Sample \{\n  constructor\(b = 2, d = 4\)/)
    assert.equal(code.match(/static \{/g)?.length,3)
    if(lower) assert.match(code,/__publicField\(this, "b", b\);/)
    assert.doesNotMatch(code,/__rb_params/)
  })
}
test('define mode installs own parameter properties before field reads when fields must be lowered',()=>{
  const source=`
    class Base {set v(value){throw Error('unexpected setter')}}
    class Child extends Base {
      a=(events.push(this.v),5)
      constructor(public v=(events.push('default'),7)){super();events.push(this.v)}
    }
    new Child()`
  for(const target of ['esnext','es2015']){
    const {code}=transformSync(source,{loader:'ts',tsconfigRaw:config(true),target})
    const events=[]
    Function('events',code)(events)
    assert.deepEqual(events,['default',target==='esnext'?undefined:7,7])
  }
})
test('legacy decorator key selection survives syntax minification and lowered fields',()=>{
  const source=`class Sample {
    @inspect ["plain_"] = 1
    @inspect [/* @__KEY__ */ "marked_"] = 2
    @inspect "read_" = 3
  };return new Sample()`
  for(const define of [true,false])for(const target of ['es2015','esnext'])
    for(const minify of [true,false])for(const mangleQuoted of [true,false]){
      const {code}=transformSync(source,{...opts(define),target,minify,mangleQuoted})
      const names=[]
      const item=Function('inspect',code)((_,key)=>{names.push(key)})
      const expected=mangleQuoted?['p','m','r']:['plain_','m','read_']
      assert.deepEqual(names,expected)
      assert.deepEqual(Object.keys(item),expected)
      assert.deepEqual(Object.values(item),[1,2,3])
      assert.doesNotMatch(code,/__rb_quoted|__rb_identifier/)
    }
})

for (const define of [true,false]) {
  test('a pass-through build allocates property names before consuming decorator key annotations, define='+define, ()=>{
    const files={'view.ts':`
      class View {
        @inspect field_: string
        @inspect ['quoted_']: string
        @inspect [/* @__KEY__ */ 'marked_']: string
      }
      send(/* @__KEY__ */ "field_", /* @__KEY__ */ "marked_")
    `}
    for(const target of ['es6','es2022']) for(const minifyWhitespace of [false,true]) {
      const {outputFiles}=buildSync({entryPoints:['view.ts'],files,write:false,bundle:false,
        tsconfigRaw:config(define),target,minifyWhitespace,mangleProps:/_/,
        mangleCache:{field_:'x',quoted_:'y',marked_:'z'}})
      const keys=[]
      Function('inspect','send',outputFiles[0].text)((obj,key)=>{keys.push(key)},(...v)=>keys.push(v))
      assert.deepEqual(keys,['x','quoted_','z',['x','z']])
      assert.doesNotMatch(outputFiles[0].text,/__rb_(?:identifier|quoted)/)
      if(minifyWhitespace)assert.doesNotMatch(outputFiles[0].text,/__KEY__/)
    }
  })
}
