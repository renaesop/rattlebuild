import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

const fields={supported:{'class-static-field':false}}
function options(source,extra={}){
  return {files:{'entry.js':source},entryPoints:['entry.js'],bundle:true,write:false,format:'esm',...extra}
}
function print(source,extra={}){
  return printBundle(options(source,extra)).outputFiles[0].text
}

test('static field calls stay between neighboring field definitions when unused classes disappear',()=>{
  const source='class Unused{static value=9}class Record{static before=1;static value=record();static after=3}'
  for(const minifySyntax of [false,true]){
    const code=print(source,{...fields,minifySyntax})
    const calls=['__publicField(Record, "before", 1)','__publicField(Record, "value", record())','__publicField(Record, "after", 3)']
    assert.equal(code,'// entry.js\nvar Record = class {\n};\n'+calls.join(minifySyntax?', ':';\n')+';\n')
    const events=[]
    const text=buildSync(options(source,{...fields,minifySyntax})).outputFiles[0].text
    Function('record',text)(()=>events.push(2))
    assert.deepEqual(events,[2])
  }
})

test('a lifted static call cannot publish a partially initialized binding',()=>{
  const source='function read(){return Item} class Item{static before=1;static x=read();static after=effect()}return Item'
  for(const minifySyntax of [false,true]){
    const events=[]
    const code=transformSync(source,{...fields,minifySyntax}).code
    assert.throws(()=>Function('effect',code)(()=>events.push('after')),ReferenceError)
    assert.deepEqual(events,[])
    const order='class Item{static first=begin();static second=end()}return Item'
    const init=Function('begin','end',transformSync(order,{...fields,minifySyntax}).code)
    assert.throws(()=>init(()=>{throw Error('stop')},()=>events.push('end')),/stop/)
    assert.deepEqual(events,[])
    const Item=init(()=>events.push('begin'),()=>events.push('end'))
    assert.deepEqual([Item.name,Item.first,Item.second],['Item',1,2])
    assert.deepEqual(events,['begin','end'])
  }
})

test('a class keeps its immutable inner reference during static evaluation',async()=>{
  const source='class Record{static {this.count=1;Record.count++}}'
  const code=print(source)
  assert.match(code,/var Record = class _Record \{\s+static \{\s+this.count = 1;\s+_Record.count\+\+;/)
  const linked=buildSync(options(source+';export const result=[Record.name,Record.count]')).outputFiles[0].text
  const module=await import('data:text/javascript,'+encodeURIComponent(linked))
  assert.deepEqual(module.result,['Record',2])
})

test('static block renaming respects local bindings, collisions and delayed reads',async()=>{
  for(const src of [
    'const _Item={value:4};class Item{static{Item.value=_Item.value}}',
    'class Item{static{const Item={value:4};this.value=Item.value}}',
    'class Item{static{this.value=4;this.read=()=>Item.value}}',
  ]){
    const source=src+';const Saved=Item;Item=null;export const out=[Saved.name,Saved.value,Saved.read?.()]'
    const linked=buildSync(options(source)).outputFiles[0].text
    const {out}=await import('data:text/javascript,'+encodeURIComponent(linked))
    assert.deepEqual(out,['Item',4,src.includes('this.read')?4:undefined])
  }
  const source='read();class Item{static{Item.value=1}}function read(){return Item}'
  const linked=buildSync(options(source)).outputFiles[0].text
  await assert.rejects(import('data:text/javascript,'+encodeURIComponent(linked)),ReferenceError)
})

test('static field lowering and private storage never allocate the same name',()=>{
  const record='class a{static value=init()}'
  const box='class Box{#a=3;read(){return this.#a}}'
  for(const source of [record+box,box+record]){
    const {code}=transformSync(source+'return [a.value,new Box().read()]',{target:'es2021'})
    assert.deepEqual(Function('init',code)(()=>4),[4,3])
  }
})

test('static super accesses keep the class receiver, update order and strict assignment behavior',()=>{
  const block='static {this.count=1;super.value=super.value+2;super.value++}'
  const source='class Entry{'+block+'}let Other=class{'+block+'}'
  const options={target:'es2021'}
  const prelink=print(source,options)
  assert.match(prelink,/__superSet\(_Entry, _Entry, "value", __superGet\(_Entry, _Entry, "value"\) \+ 2\);/)
  assert.match(prelink,/__superWrapper\(_a, _a, "value"\)\._\+\+/)
  const base='class Base{static get value(){log.push(this);return this.count}static set value(x){log.push(this);this.count=x}}'
  const code=transformSync(base+'class Entry extends Base{'+block+'}return Entry',options).code
  const log=[]
  const Entry=Function('log',code)(log)
  assert.deepEqual(log,[Entry,Entry,Entry,Entry])
  assert.equal(Entry.count,4)
  const failure='class Base{static get value(){return 0}} class Entry extends Base{static {super.value++;end()}}'
  assert.throws(()=>Function('end',transformSync(failure,options).code)(()=>assert.fail()),TypeError)
})

test('adjacent static blocks use separate receivers and stop on read-only inherited properties',()=>{
  const options={target:'es2021'}
  const source='class First{static {this.head=1} static{this.value=First.head+2}}let Second=class{static{this.value=4}};'
  const code=transformSync(source+'return [First.name,First.value,Second.name,Second.value]',options).code
  assert.deepEqual(Function(code)(),['First',3,'Second',4])
  const failure='class First{static{super.name++}static{end()}}'
  assert.throws(()=>Function('end',transformSync(failure,options).code)(()=>assert.fail()),TypeError)
})
