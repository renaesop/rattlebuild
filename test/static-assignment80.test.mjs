import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { buildSync, printBundle } from '../index.mjs'

function options(source,define=false) {
  return {
    files:{'entry.ts':source},entryPoints:['entry.ts'],write:false,bundle:true,format:'esm',
    supported:{'class-static-field':false},tsconfigRaw:{compilerOptions:{useDefineForClassFields:define}},
  }
}
function evaluate(source,define=false,target='esnext') {
  const code=buildSync({...options(source,define),target}).outputFiles[0].text
  return runInNewContext(`
    const log = []
    Object.defineProperty(Function.prototype, 'value', {
      set(v){log.push(this.name,v)}
    })
    ${code}
    log.join(',')
  `)
}

test('unused classes still invoke inherited setters for TS static assignments',()=>{
  const text='class First {static value=2} class Second {static value=3}'
  for(const target of ['esnext','es2020']){
    assert.equal(evaluate(text,false,target),'First,2,Second,3')
    assert.equal(evaluate('const Unused=class Inner{static value=0}',false,target),'Inner,0')
  }
  assert.equal(evaluate(text,true),'')
  assert.equal(evaluate('class Other{static value:number; value=1;static #value=3}'),'')
})
test('a strict static write to a read-only property can throw even when the class is unused',()=>{
  for(const target of ['esnext','es2020']){
    assert.throws(()=>evaluate('class Other{static name="no"}',false,target),e=>e.name==='TypeError')
  }
  assert.equal(evaluate('class Other{static name="ok"}',true),'')
})
test('pre-link output retains the order of static assignments and initializer calls',()=>{
  const input='class Item{static first=1; static second=next();static last=3}'
  assert.equal(printBundle(options(input)).outputFiles[0].text,
    '// entry.ts\nvar Item = class {\n};\nItem.first = 1;\nItem.second = next();\nItem.last = 3;\n')
})
test('a static initializer cannot read the outer class binding before initialization',()=>{
  const src='function read(){return Item}class Item{static value=read()}'
  assert.throws(()=>evaluate(src),e=>e.name==='ReferenceError')
})
