import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync,printBundle} from '../index.mjs'

const build=(source,options={})=>buildSync({entryPoints:['input.js'],bundle:true,write:false,format:'esm',
  files:{'input.js':source},...options})

test('ES module output diagnoses script-only with and delete at their original tokens',()=>{
  const source='with (values) read(key);\ndelete ((name));\ndelete (1 ? x : y); delete (obj.key)'
  const messages=[
    ['With statements cannot be used with the "esm" output format due to strict mode',1,0,4],
    ['Delete of a bare identifier cannot be used with the "esm" output format due to strict mode',2,9,4]
  ]
  for(const run of [()=>build(source),()=>transformSync(source,{format:'esm'})]) {
    assert.throws(run,error=>{
      assert.deepEqual(error.errors.map(m=>[m.text,m.location.line,m.location.column,m.location.length]),messages)
      assert.deepEqual(error.errors.map(m=>m.notes),[[],[]])
      return true
    })
  }
  const plain=transformSync('with (box) send(value)',{format:'cjs'})
  const seen=[]
  Function('box','send',plain.code)({value:13},v=>seen.push(v))
  assert.deepEqual(seen,[13])
  assert.throws(()=>build('export {}; with (o) run()'),/With statements cannot be used in an ECMAScript module/)
})

test('deleting a property or a value keeps evaluation and never reports a bare variable',()=>{
  const source='send(delete ((box).key), delete (pick() ? a : b), delete (0,c), delete read())'
  const result=build(source)
  const rows=[],box={key:1}
  let reads=0
  Function('send','box','pick','a','b','c','read',result.outputFiles[0].text)(
    (...values)=>rows.push(values),box,()=>{reads++;return true},1,2,3,()=>{reads++})
  assert.deepEqual(rows,[[true,true,true,true]])
  assert.deepEqual(box,{})
  assert.equal(reads,2)
})

test('disabling import-meta and lexical declarations emits one object and var for TS aliases',()=>{
  const source='import item = require("demo")\nrecord(import.meta, item, import . meta)'
  const options={files:{'input.ts':source},entryPoints:['input.ts'],bundle:false,write:false,
    supported:{'import-meta':false,'const-and-let':false}}
  const result=buildSync(options)
  const text=result.outputFiles[0].text
  assert.equal(text,'var import_meta = {};\nvar item = require("demo");\nrecord(import_meta, item, import_meta);\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.line,w.location.column,w.location.length]),[
    ['empty-import-meta',2,7,11],['empty-import-meta',2,26,13]
  ])
  for(const w of result.warnings){
    assert.equal(w.text,'"import.meta" is not available in the configured target environment and will be empty')
    assert.deepEqual(w.notes,[])
  }
  let seen
  Function('require','record',text)(name=>name==='demo'?42:0,(...args)=>seen=args)
  assert.deepEqual(seen,[{},42,{}])
  assert.equal(seen[0],seen[2])
  assert.equal(buildSync({...options,logOverride:{'empty-import-meta':'silent'}}).warnings.length,0)
  assert.throws(()=>buildSync({...options,logOverride:{'empty-import-meta':'error'}}),/import\.meta/)
})

test('a legacy BigInt target names the run-time risk and preserves number and BigInt powers',()=>{
  const result=transformSync('return [2 ** 3 ** 2,3n ** 4n]',{supported:{bigint:false,'exponent-operator':false}})
  assert.equal(result.warnings[0].text,'Big integer literals are not available in the configured target environment and may crash at run-time')
  assert.deepEqual(Function(result.code)(),[512,81n])
})

test('legacy module metadata stays distinct across modules and survives local name collisions',()=>{
  const files={'main.js':'import "./a";import "./b"',
    'a.js':'const import_meta=1;send(import_meta,import.meta,import.meta)',
    'b.js':'const import_meta=2;send(import_meta,import.meta,import.meta)'}
  for(const minify of [false,true]) {
    const {warnings,outputFiles}=buildSync({entryPoints:['main.js'],files,bundle:true,write:false,
      minify,format:'esm',supported:{'import-meta':false}})
    assert.deepEqual(warnings.map(w=>w.location.file),['a.js','a.js','b.js','b.js'])
    const rows=[]
    Function('send',outputFiles[0].text)((...row)=>rows.push(row))
    assert.deepEqual(rows,[[1,{},{}],[2,{},{}]])
    assert.equal(rows[0][1],rows[0][2])
    assert.equal(rows[1][1],rows[1][2])
    assert.notEqual(rows[0][1],rows[1][1])
  }
})

test('pre-link powers use one runtime helper and distinct slots for computed receiver and key',()=>{
  const source='let values=[a**b**c,(a**b)**c,base()[key()]**=rhs()]'
  const setup={files:{'input.js':source},entryPoints:['input.js'],bundle:false,write:false,target:'es2015'}
  const text=printBundle(setup).outputFiles[0].text
  assert.equal(text,'var _a, _b;\nlet values = [__pow(a, __pow(b, c)), __pow(__pow(a, b), c), (_a = base())[_b = key()] = __pow(_a[_b], rhs())];\n')
})

test('linked powers preserve receiver, converted key, right operand and shared helper identity',()=>{
  const src='const __pow=12;return [__pow,base()[index()]**=right(),3n**2n,a**b]'
  const {code}=transformSync(src,{target:'es2015'})
  assert.equal(code.split('Math.pow(').length,2)
  const run=Function('base','index','right','a','b',code)
  const order=[]
  const receiver={get x(){order.push('read');return 2},set x(n){order.push('set '+n)}}
  const key={[Symbol.toPrimitive](){order.push('key');return 'x'}}
  const result=run(()=>{order.push('base');return receiver},()=>{order.push('index');return key},
    ()=>{order.push('right');return 4},3,2)
  assert.deepEqual(result,[12,16,9n,9])
  assert.deepEqual(order,['base','index','key','read','right','set 16'])
})

test('a shared power helper cannot capture a nested binding or displace a strict directive',()=>{
  for(const target of ['es5','es2015']){
    const code=transformSync('function calc(__pow){return [__pow,2**3,4**2]} return calc(7)',{target}).code
    assert.deepEqual(Function(code)(),[7,8,16])
    const strict=transformSync('"use strict";return [this,2**3,3**2]',{target}).code
    assert.deepEqual(Function(strict)(),[undefined,8,9])
  }
})

test('legacy import.meta preserves a module prologue and a single automatic terminator',()=>{
  const result=transformSync('"use client";"use strict";const meta=import.meta',{target:'es6'})
  assert.equal(result.code,'"use client";\n"use strict";\nconst import_meta = {};\nconst meta = import_meta;\n')
})

test('an import.meta JSX factory shares the lowered object and only authored reads warn',()=>{
  const options={loader:'jsx',jsxFactory:'import.meta.h',jsxFragment:'import.meta.f',supported:{'import-meta':false}}
  const source='log(<x/>, import.meta, <>a</>)'
  const result=transformSync(source,options)
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column,w.location.length]),[['empty-import-meta',10,11]])
  assert.equal(result.code,'const import_meta = {};\nlog(/* @__PURE__ */ import_meta.h("x", null), import_meta, /* @__PURE__ */ import_meta.h(import_meta.f, null, "a"));\n')
  const synthetic=transformSync('<x/>',options)
  assert.deepEqual(synthetic.warnings,[])
  assert.doesNotMatch(synthetic.code,/import\.meta/)
  const run=transformSync('import.meta.h=(tag)=>tag;log(<z/>)',options)
  const tags=[]
  Function('log',run.code)(tag=>tags.push(tag))
  assert.deepEqual(tags,['z'])
})

test('an unshadowed Symbol call with a literal argument stays annotated without tree shaking',()=>{
  const code=s=>transformSync(s,{loader:'ts',treeShaking:false}).code
  assert.equal(code('const s=Symbol("s");use(s,Symbol(),Symbol.for(1))'),
    'const s = /* @__PURE__ */ Symbol("s");\nuse(s, /* @__PURE__ */ Symbol(), /* @__PURE__ */ Symbol.for(1));\n')
  for(const src of ['use(Symbol(value))','function make(Symbol){return Symbol("s")}',
    'const Symbol=f;use(Symbol())','Symbol.for=custom;use(Symbol.for(1))','use(Symbol().toString())'])
    assert.doesNotMatch(code(src),/__PURE__/)
  const events=[]
  Function('read',code('Symbol(read())'))(()=>({toString(){events.push(1);return 's'}}))
  assert.deepEqual(events,[1])
})
