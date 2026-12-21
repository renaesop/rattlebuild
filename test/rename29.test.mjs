import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {buildSync,context,transform,transformSync} from '../index.mjs'

const props={mangleProps:/_$/,mangleCache:{}}
const output=(source,options=props)=>transformSync(source,options)
const execute=(source,options=props)=>Function(output(source,options).code)()

test('property names use a copied cache and avoid reserved and unmangled keys',async()=>{
  const cache={x_:'FIXED',z_:false}
  const options={mangleProps:/_$/,mangleCache:cache,reserveProps:/skip/}
  const pending=transform('x = { x_: 0, y_: 1, z_: 2, skip_:3 }',options)
  cache.x_='changed'
  const r=await pending
  assert.equal(r.code,'x = { FIXED: 0, a: 1, z_: 2, skip_: 3 };\n')
  assert.deepEqual(r.mangleCache,{x_:'FIXED',y_:'a',z_:false})
  assert.deepEqual(cache,{x_:'changed',z_:false})
  const {code,mangleCache}=output('x = {long_: 1,a:2}; x.long_ += x.a')
  assert.equal(code,'x = { b: 1, a: 2 };\nx.b += x.a;\n')
  assert.deepEqual(mangleCache,{long_:'b'})
})

test('quoted property mangling distinguishes keys, members, in, array values and strings',()=>{
  const opts={...props,mangleQuoted:true}
  assert.equal(output('x.foo_ = "foo_" in x',opts).code,'x.a = "a" in x;\n')
  const src='const x={"value_":3};return [x?.["value_"],x.value_,"value_" in x,["value_"],"value_"]'
  assert.deepEqual(execute(src,opts),[3,3,true,['value_'],'value_'])
  assert.deepEqual(execute(src),[3,undefined,true,['value_'],'value_'])
  assert.deepEqual(output('obj["data_"]=1;log("data_")').mangleCache,{})
})

test('mangled keys never rename lexical references, including shorthand patterns and methods',()=>{
  const src='const value_=5;const obj={value_,method_(){return this.value_}};const {value_:x}=obj;function read({value_=12}){return value_}return [obj.method_(),value_,x,read(obj),read({})]'
  assert.deepEqual(execute(src),[5,5,5,5,12])
  const cls='class Box { value_=2; get read_(){return this.value_} inc_(){this.value_++} } const box=new Box();box.inc_();return box.read_'
  assert.equal(execute(cls),3)
  assert.doesNotMatch(output(cls).code,/value_|read_|inc_/)
  const name='const __proto__=2;const obj={__proto__};return [Object.keys(obj),obj.__proto__]'
  assert.deepEqual(execute(name),[['__proto__'],2])
})

test('the build reserves property names across files and keeps caches local to the result',async()=>{
  const r=buildSync({entryPoints:['one.js','two.js'],outdir:'out',write:false,bundle:false,
    files:{'one.js':'x.long_=1','two.js':'x.a=x.long_'},...props})
  assert.deepEqual(r.outputFiles.map(f=>f.text),['x.b = 1;\n','x.a = x.b;\n'])
  assert.deepEqual(r.mangleCache,{long_:'b'})
  assert.deepEqual(props.mangleCache,{})
  const b=buildSync({entryPoints:['app.js'],write:false,bundle:true,format:'esm',
    files:{'app.js':'import {obj} from "./lib";export const answer=obj.value_',
      'lib.js':'export const obj={value_:42}'},...props})
  const js=b.outputFiles[0].text
  assert.doesNotMatch(js,/value_/)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(js))).answer,42)
  assert.deepEqual(b.mangleCache,{value_:'a'})
})

test('a failed rebuild never writes into previously returned cache data',async()=>{
  let source='foo(bar.baz_)'
  const c=await context({entryPoints:['app'],write:false,...props,plugins:[{name:'source',setup(api){
    api.onResolve({filter:/.*/},()=>({path:'app',namespace:'demo'}))
    api.onLoad({filter:/.*/},()=>({contents:source}))
  }}]})
  try{
    const a=await c.rebuild()
    assert.deepEqual(a.mangleCache,{baz_:'a'})
    source='const ='
    await assert.rejects(c.rebuild())
    source='foo(bar.next_)'
    const b=await c.rebuild()
    assert.deepEqual(b.mangleCache,{next_:'a'})
    assert.deepEqual(a.mangleCache,{baz_:'a'})
  }finally{await c.dispose()}
})

test('identifier shortening preserves globals, closures, lexical shadows and shorthand property names',()=>{
  const opts={minifyIdentifiers:true}
  const src='function describe(longParameter){let localValue=longParameter+1;return {localValue,run:(otherValue)=>otherValue+longParameter+external}}return describe(4)'
  const {code}=output(src,opts)
  assert.doesNotMatch(code,/longParameter|otherValue/)
  assert.match(code,/function describe\(/)
  const result=Function('external',code)(3)
  assert.equal(result.localValue,5)
  assert.equal(result.run(6),13)
  const more='const globalValue=7;function f({innerValue}){const save=()=>innerValue;{let innerValue=1;if(innerValue!==1)throw 0}return save()+globalValue}return f({innerValue:3})'
  assert.equal(execute(more,opts),10)
  const free=output('function f(longName){return longName}return f(4)+longName',opts).code
  assert.equal(Function('longName',free)(5),9)
  const annex='function outer(){if(true){function longName(){return 42}}return longName()}return outer()'
  assert.equal(execute(annex,opts),42)
  assert.equal(execute('function outer(longName){return eval("longName")}return outer(12)',opts),12)
  assert.equal(execute('function f(longName){return longName}const longName=7;return f(4)+longName',opts),11)
})

test('bad options fail and property caches are safe with inherited property names',()=>{
  for(const opts of [{mangleProps:'x'},{mangleQuoted:'yes'},{reserveProps:1},{mangleCache:{x_:true}},{minifyIdentifiers:1}])
    assert.throws(()=>output('x.foo_',opts))
  const r=output('x.toString_ = y.toString_',{mangleProps:/_$/,mangleCache:JSON.parse('{"__proto__":false}')})
  assert.equal(Object.getPrototypeOf(r.mangleCache),Object.prototype)
  assert.equal(Object.hasOwn(r.mangleCache,'__proto__'),true)
  assert.equal(r.mangleCache.__proto__,false)
})

test('CLI exposes the same native identifier and property passes',()=>{
  const p=spawnSync(process.execPath,['bin/rattlebuild.mjs','--minify-identifiers','--mangle-props=_$','--mangle-quoted'],{
    input:'function f(longName){return longName.foo_} console.log(f({"foo_":42}))',encoding:'utf8'})
  assert.equal(p.status,0,p.stderr)
  assert.doesNotMatch(p.stdout,/longName|foo_/)
  const seen=[]
  Function('console',p.stdout)({log:v=>seen.push(v)})
  assert.deepEqual(seen,[42])
})

test('internal names in a closed ES module bundle can shrink while global script declarations stay public',()=>{
  const files={'app.js':'import {foo} from "./lib";console.log(foo())','lib.js':'export function foo(){return 123}foo()'}
  const result=buildSync({files,entryPoints:['app.js'],bundle:true,format:'esm',write:false,
    minifyIdentifiers:true,minifySyntax:true,minifyWhitespace:true})
  assert.equal(result.outputFiles[0].text,'function o(){return 123}o();console.log(o());\n')
  const publicCode=output('function foo(){return 123}foo()',{minifyIdentifiers:true}).code
  assert.match(publicCode,/function foo\(/)
})

test('minify shortens local names unless identifier minification is turned off',()=>{
  const source='function add(longParameter){return longParameter+1}return add(6)'
  const compact=output(source,{minify:true}).code
  assert.doesNotMatch(compact,/longParameter/)
  assert.equal(Function(compact)(),7)
  assert.match(output(source,{minify:true,minifyIdentifiers:false}).code,/longParameter/)
})

test('label names may be reused in sibling scopes without renaming unrelated identifiers',()=>{
  const source='let outer=1; outer:{inner:{if(outer)break inner;break outer}} next:{more:{if(outer)break more;break next}} return outer'
  const {code}=output(source,{minifyIdentifiers:true})
  assert.doesNotMatch(code,/break (inner|outer|next|more)/)
  assert.equal(Function(code)(),1)
})
