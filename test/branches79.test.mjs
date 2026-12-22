import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const assign={loader:'ts',tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}

test('only a live top-level super call needs to initialize a parameter property',async()=>{
  const src='class Item extends Base {constructor(public key=7){if(false)super(0);super(1)}}'
  const {code}=await printParsed(src,assign)
  assert.equal(code,`class Item extends Base {
  constructor(key = 7) {
    if (false) __super(0);
    super(1);
    this.key = key;
  }
}
`)
  for(const options of [assign,{loader:'ts'}]) {
    const text=transformSync(src,options).code
    assert.doesNotMatch(text,/__super/)
    const events=[]
    class Base {constructor(key){events.push(key)}}
    const item=Function('Base',text+'return new Item()')(Base)
    assert.equal(item.key,7)
    assert.deepEqual(events,[1])
  }
})

test('unselected constructor branches leave the live receiver and evaluation order intact',()=>{
  for(const body of [
    'if(0){super(bad())} super(3)',
    'if(true)ping();else super(bad()); super(3)',
    'super(3); if(false)super(bad())',
    'false && super(bad()); super(3)',
    'true ? ping() : super(bad()); super(3)',
    'if(false)super(bad()); super(3); if(false)super(bad())',
  ]) {
    const src='class Entry extends Base {constructor(public tag=2){'+body+'}}'
    const code=transformSync(src,assign).code
    assert.doesNotMatch(code,/__super/,body)
    const seen=[]
    class Base {
      constructor(n){seen.push(n);return {set tag(v){seen.push(v)}}}
    }
    Function('Base','ping',code+'new Entry()')(Base,()=>seen.push('ping'))
    assert.deepEqual(seen,body.includes('ping()')?['ping',3,2]:[3,2])
  }
})

test('other possible super calls, missing calls and argument failures keep their effects',()=>{
  const build=body=>transformSync('class Item extends Base{constructor(public key=9){'+body+'}}',assign).code
  const events=[]
  class Base {constructor(v){events.push(v)}set key(v){events.push(v)}}
  const run=(body,flag)=>Function('Base','flag','step',build(body)+'new Item()')(Base,flag,x=>events.push(x))
  const branch='if(flag)super(1);super(2)'
  assert.throws(()=>run(branch,true),ReferenceError)
  assert.deepEqual(events,[1,9,2])
  events.length=0
  run(branch,false)
  assert.deepEqual(events,[2,9])
  events.length=0
  assert.throws(()=>run('step(5); if(false)super(0)'),ReferenceError)
  assert.deepEqual(events,[5])
  events.length=0
  assert.throws(()=>run('if(false)super(1); super(missing())'),ReferenceError)
  assert.deepEqual(events,[])
})

test('the unlinked class printer keeps an unused immutable inner name separate',async()=>{
  const src='x=class Row{get(){if(false)return Row}}'
  const {code}=await printParsed(src)
  assert.equal(code,'x = class Row {\n  get() {\n    if (false) return _Row;\n  }\n};\n')
  assert.equal((await printParsed('class Cell{f(){if(0)return Cell}}')).code,
    'class Cell {\n  f() {\n    if (0) return _Cell;\n  }\n}\n')
  const repeated=await printParsed('x=class Row{f(){if(0)return Row;return Row}}')
  assert.doesNotMatch(repeated.code,/_Row/)
  for(const body of ['f(Row){if(0)return Row}', 'f(){if(0)return {Row}}',
    'f(){if(0)return Row;return eval("Row")}', 'f(){if(0)return Row;return this.Row}']) {
    const {code}=await printParsed('x=class Row{'+body+'}')
    assert.doesNotMatch(code,/_Row/,body)
  }
  const conflict=await printParsed('let _Row=2;x=class Row{f(){if(0)return Row}}')
  assert.match(conflict.code,/if \(0\) return Row;/)
  const runtime='class Row{get(){if(0)return Row;return Row}}const old=Row;Row=null;return new old().get()===old'
  assert.equal(Function(transformSync(runtime).code)(),true)
})
