import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('computed class keys access the inner class binding before initialization',()=>{
  for(const src of [
    'class C{[C.key](){}}',
    'const Outer=class C{static [C.key]=0}',
    'class C{[(C).key]=0}',
    'class C{[typeof C](){}}',
    'class C{[C?.key](){}}',
  ]){
    assert.throws(()=>Function(src)(),ReferenceError)
    const {warnings,code}=transformSync(src)
    assert.deepEqual(warnings.map(w=>[w.id,w.text,w.location.column,w.location.length]),[
      ['class-name-will-throw','Accessing class "C" before initialization will throw',src.lastIndexOf('C'),1],
    ],src)
    assert.throws(()=>Function(code)(),ReferenceError)
  }
  const escaped='class C{[\\u0043.x](){}}'
  const [warning]=transformSync(escaped).warnings
  assert.equal(warning.location.column,9)
  assert.equal(warning.location.length,6)
})

test('class key diagnostics exclude other bindings, property names and deferred reads',()=>{
  for(const src of [
    'class C{[other.C](){}}','class C{[()=>C](){}}','class C{[(C)=>C](){}}',
    'class C{[C=>C](){}}','class C{[function C(){return C}](){}}',
    'class C{[false&&C.x](){}}','class C{[true?1:C.x](){}}',
    'class C{static x=C; y=C; m(){return C}}','const C=class D{[D2.x](){}}',
  ])assert.deepEqual(transformSync(src).warnings,[],src)
})

test('class name diagnostics honor log overrides',()=>{
  const src='class C {static [C.x]=0}'
  assert.deepEqual(transformSync(src,{logOverride:{'class-name-will-throw':'silent'}}).warnings,[])
  assert.throws(()=>transformSync(src,{logOverride:{'class-name-will-throw':'error'}}),
    e=>e.errors[0].id==='class-name-will-throw')
})
