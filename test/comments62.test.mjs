import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(source,options={})=>transformSync(source,options).code
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('leading comments precede a regrouped statement without losing the member receiver',()=>{
  const source='(/* owner */ { n:7, send(){report(this.n)} }.send());'
  assert.equal(print(source),'/* owner */\n({ n: 7, send() {\n  report(this.n);\n} }).send();\n')
  const seen=[]
  Function('report',print(source))(v=>seen.push(v))
  assert.deepEqual(seen,[7])
  assert.equal(print('(// launch\r\nfunction start(){touch()}())'),
    '// launch\n(function start() {\n  touch();\n})();\n')
  assert.equal(print('(/* class */ class Box { static id(){log(this.name)} }.id());'),
    '/* class */\n(class Box {\n  static id() {\n    log(this.name);\n  }\n}).id();\n')
})

test('default function and class expressions keep distinct local names and their comments',async()=>{
  const fn=print('export default (/* local */ function read(){return read.name})')
  assert.equal(fn,'export default (\n  /* local */\n  (function read() {\n    return read.name;\n  })\n);\n')
  assert.equal((await load(fn)).default(),'read')
  const cls=print('export default (/* shape */ class Shape {})')
  assert.equal(cls,'export default (\n  /* shape */\n  class Shape {\n  }\n);\n')
  assert.equal((await load(cls)).default.name,'Shape')
})

test('arrow expression bodies retain grouping and do not become blocks',()=>{
  const code=print('const create=()=> (/* payload */ {ok:true});return create()')
  assert.equal(code,'const create = () => (\n  /* payload */\n  { ok: true }\n);\nreturn create();\n')
  assert.deepEqual(Function(code)(),{ok:true})
  const nested=print('const read=()=> (/* inner */ {n:3,get(){return this.n}}.get());return read()')
  assert.match(nested,/\/\* inner \*\//)
  assert.equal(Function(nested)(),3)
})

test('for-of comments move ahead of the assignment target while let stays grouped',()=>{
  const expected='for (\n  /* target */\n  (let).key of list\n) ;\n'
  for(const source of ['for ((/* target */ let).key of list);','for (/* target */ (let).key of list);']){
    const text=print(source)
    assert.equal(text,expected)
    const holder={}
    Function('let','list',text)(holder,[1,2])
    assert.equal(holder.key,2)
  }
})

test('line comments never introduce a line break directly after a restricted keyword',()=>{
  const source='function* seq(){yield (// checkpoint\nvalue)}'
  const text=print(source)
  assert.equal(text,'function* seq() {\n  yield (\n    // checkpoint\n    value\n  );\n}\n')
  assert.deepEqual(Function('value',text+'return seq().next()')(4),{done:false,value:4})
  const code=print('return (// keep\n fn())')
  assert.equal(code,'return (\n  // keep\n  fn()\n);\n')
  assert.equal(Function('fn',code)(()=>42),42)
  const abrupt=print('throw (/* error */ problem)')
  assert.throws(()=>Function('problem',abrupt)(new Error('expected')),{message:'expected'})
})

test('comments cannot turn a grouped string into a directive or duplicate purity markers',()=>{
  const source='(/* grouped */ "use strict");return (function(){return this})()'
  const output=print(source)
  assert.match(output,/^\/\* grouped \*\/\n\("use strict"\);/)
  assert.equal(Function(output)(),globalThis)
  assert.equal(print('(/* @__PURE__ */ (()=>task())())'),'/* @__PURE__ */ (() => task())();\n')
  assert.equal(print('return (/* ordinary */ v)',{minifyWhitespace:true}),'return v;\n')
  const preserved='return (/* untouched */ value)\n'
  assert.equal(print(preserved,{preserveFormatting:true}),preserved)
  assert.throws(()=>print('return (/* open'),SyntaxError)
})

test('legal comments inside a group survive compaction and extraction exactly once',()=>{
  const source='return (//! important\nread())'
  for(const minifyWhitespace of [false,true]){
    const options={minifyWhitespace}
    const code=print(source,options)
    assert.equal(code.split('//! important').length,2)
    assert.equal(Function('read',code)(()=>9),9)
    const result=transformSync(source,{...options,legalComments:'external'})
    assert.equal(result.legalComments,'//! important\n')
    assert.doesNotMatch(result.code,/important/)
    assert.equal(Function('read',result.code)(()=>10),10)
  }
})

test('construction followed by a member cannot move a comment across return, throw or yield',()=>{
  class Item { value=19; cause=new Error('failed') }
  for(const minifyWhitespace of [false,true]){
    const compile=src=>print(src,{minifyWhitespace})
    const get=compile('return (//! keep\n new Item).value')
    assert.match(get,/\/\/! keep/)
    assert.equal(Function('Item',get)(Item),19)
    const fail=compile('throw (/* detail */ new Item).cause')
    assert.throws(()=>Function('Item',fail)(Item),{message:'failed'})
    const seq=compile('function* items(){yield (/* once */ new Item).value} return items().next()')
    assert.deepEqual(Function('Item',seq)(Item),{value:19,done:false})
  }
  const selected=print('return new (/* choose */ get().C)().value')
  assert.equal(Function('get',selected)(()=>({C:Item})),19)
})

test('adjacent ordinary and pure comments print once and inline script delimiters stay escaped',()=>{
  const input='(/* separate */ /* @__PURE__ */ (()=>go())())'
  assert.equal(print(input),'/* separate */\n/* @__PURE__ */ (() => go())();\n')
  assert.equal(print('return (/* </script> */ 1)'), 'return (\n  /* <\\/script> */\n  1\n);\n')
  assert.equal(print('return ("/* data */")'),'return ("/* data */");\n')
  assert.equal(Function(print('return (/[/][*]/.test("/*"))'))(),true)
})
