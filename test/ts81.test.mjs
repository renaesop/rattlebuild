import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

const options=(source,format='esm')=>({
  files:{'main.js':source,'empty.js':'','number.js':'export const scale=44'},
  entryPoints:['main.js'],format,external:['rules'],bundle:true,write:false,minifySyntax:true
})
const mixed=`
  import {mark} from "rules"
  import {missing} from "./empty.js"
  import {scale} from "./number.js"
  publish(class {
    @mark @mark() same
    @scale @scale() numeric
    @missing @missing() absent
  })
`
for(const format of ['esm','cjs'])test('linked decorator expressions keep their grammar and imported receivers, '+format,()=>{
  const {outputFiles}=printBundle(options(mixed,format))
  const text=outputFiles[0].text
  if(format==='esm')assert.match(text,/import \{ mark \} from "rules";[\s\S]*@mark @mark\(\) same;/)
  else assert.match(text,/var import_rules = require\("rules"\);[\s\S]*@import_rules\.mark @\(\(0, import_rules\.mark\)\(\)\) same;/)
  assert.match(text,/@\(44\) @\(44\(\)\) numeric;/)
  assert.match(text,/@\(void 0\) @\(\(void 0\)\(\)\) absent;/)
  assert.doesNotThrow(()=>transformSync(text))
})
test('an imported decorator factory receives undefined and shadows are preserved',()=>{
  const source=`import {mark} from 'rules'
    class First { @mark("first") value=2 }
    function local(mark){class Next { @mark("local") value=3 }; return new Next().value}
    send(new First().value,local(other))`
  const {outputFiles}=buildSync(options(source,'cjs'))
  const transformed=transformSync(outputFiles[0].text,{supported:{decorators:false}}).code
  const events=[]
  const rules={mark(label){events.push(label,this===undefined);return ()=>()=>7}}
  const other=label=>{events.push(label);return ()=>()=>8}
  Function('require','other','send',transformed)(id=>{events.push(id);return rules},other,(...args)=>events.push(args))
  assert.deepEqual(events,['rules','first',true,'local',[7,8]])
})
test('dotted decorators with non-portable property names use grouped bracket access',()=>{
  const {code}=transformSync('class Item { @api.ヿ method(){} @api.ゟ() field; @api.𐐀 value }',{charset:'utf8'})
  assert.match(code,/@\(api\["ヿ"\]\) method\(\)/)
  assert.match(code,/@\(api\["ゟ"\]\(\)\) field;/)
  assert.match(code,/@\(api\["𐐀"\]\) value;/)
  assert.doesNotThrow(()=>transformSync(code))
  assert.throws(()=>transformSync('class Item { @api?.call() item; }'),SyntaxError)
})

test('substitutions group a decorator call including its original arguments',()=>{
  const source='class C { @rule @rule(arg) @rule.test(arg) field }'
  const {code}=transformSync(source,{define:{rule:'false',arg:'17'}})
  assert.match(code,/@\(false\) @\(false\(17\)\) @\(false\.test\(17\)\) field;/)
  assert.doesNotThrow(()=>transformSync(code))
  const local=transformSync('function factory(rule){ class C { @rule(1) field } return C }',{define:{rule:'9'}})
  assert.match(local.code,/@rule\(1\) field;/)
  const rendered=transformSync('class C { @rule(emit()) item }',{define:{rule:'1'}})
  const lowered=transformSync(rendered.code,{supported:{decorators:false}})
  let count=0
  assert.throws(()=>Function('emit',lowered.code)(()=>{count++}),TypeError)
  assert.equal(count,1)
})

test('escaped decorator properties never shadow a class self-reference',()=>{
  const code=transformSync(String.raw`item=class Root { @valid.\u309F field; self(){return Root} }`,{minifySyntax:true}).code
  assert.match(code,/class Root/)
  assert.match(code,/return Root;/)
})

test('a live import getter is evaluated on each class evaluation in isolated modules',()=>{
  const source=`import {mark} from 'rules'
    export function create(){
      class Item { @mark() field=1 }
      return new Item().field
    }`
  const {outputFiles}=buildSync({...options(source,'cjs'),metafile:true})
  const {code}=transformSync(outputFiles[0].text,{supported:{decorators:false}})
  const mod={exports:{}}, events=[]
  const api={get mark(){
    events.push('read')
    const version=events.length
    return function(){events.push(this===undefined);return ()=>()=>version}
  }}
  Function('require','module','exports',code)(id=>{assert.equal(id,'rules');return api},mod,mod.exports)
  assert.deepEqual(events,[])
  assert.deepEqual([mod.exports.create(),mod.exports.create()],[1,3])
  assert.deepEqual(events,['read',true,'read',true])
})

test('type erasure removes the trailing comma of a parameter property list',()=>{
  const {code}=transformSync('class Item { constructor(public readonly key: number,){} }',{loader:'ts'})
  assert.match(code,/constructor\(key\) \{/)
  assert.throws(()=>transformSync('class Item { constructor(...items: any[],){} }',{loader:'ts'}),SyntaxError)
})
test('legacy decorators evaluate erased field names once without installing fields',()=>{
  const source=`
    function note(target,key){events.push(key)}
    function key(label){
      events.push('evaluate '+label)
      return {[Symbol.toPrimitive](hint){events.push(hint);return label==='symbol'?id:label}}
    }
    abstract class Item {
      @note declare [key('first')]: number
      @note static declare [key('symbol')]: number
      static {events.push('static',Object.getOwnPropertySymbols(this).length)}
      @note abstract [key('last')]: number
      [key('real')]=3
    }
    return [Object.keys(new Item()),Object.keys(Item),Object.getOwnPropertySymbols(Item.prototype).length]
  `
  for(const target of ['esnext','es2015']) for(const useDefineForClassFields of [true,false]){
    const {code}=transformSync(source,{loader:'ts',target,
      tsconfigRaw:{compilerOptions:{experimentalDecorators:true,useDefineForClassFields}}})
    const events=[],id=Symbol()
    const result=Function('events','id',code)(events,id)
    assert.deepEqual(result,[['real'],[],0])
    assert.deepEqual(events.slice(0,7),['evaluate first','string','evaluate symbol','string','evaluate last','string','evaluate real'])
    assert.deepEqual(events.filter(v=>v!=='string').slice(4),['static',0,'first','last',id])
  }
})
test('a throwing erased key prevents static initialization and decoration',()=>{
  const source='class Item {@note declare [fail()]: number\n static {note()}}'
  const {code}=transformSync(source,{loader:'ts',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}})
  let calls=0
  assert.throws(()=>Function('fail','note',code)(()=>{throw Error('stop')},()=>{calls++}),/stop/)
  assert.equal(calls,0)
})
test('computed declared keys do not call shadowed Symbol or globalThis bindings',()=>{
  const source=`const Symbol=fail, globalThis={Symbol:fail}
    class Item { @note declare [key()]:number }
    return Object.getOwnPropertyNames(Item)`
  const {code}=transformSync(source,{loader:'ts',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}})
  const events=[]
  const names=Function('fail','note','key',code)(()=>{throw Error('capture')},(_,key)=>{events.push(key)},()=>42)
  assert.deepEqual(events,['42'])
  assert.deepEqual(names,['length','name','prototype'])
})
