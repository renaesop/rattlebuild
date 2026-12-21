import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function errors(source,jsx) {
  try {
    transformSync(source,{loader:'tsx',jsx,sourcefile:'view.tsx'})
  } catch(error) {
    assert.ok(error instanceof SyntaxError)
    return error.errors
  }
  assert.fail('expected a TSX syntax error')
}

test('a TSX generic arrow offers a replacement on the opening tag, not the arrow',()=>{
  for(const jsx of ['transform','automatic','preserve']) {
    const list=errors('const id=<Item>(x: Box<U>)=>x',jsx)
    assert.equal(list.length,2)
    assert.equal(list[0].location.suggestion,'')
    const at=list[0].notes[0].location
    assert.deepEqual([at.file,at.column,at.length,at.suggestion],['view.tsx',9,6,'<Item,>'])
    assert.equal(list[1].notes[0].location.suggestion,'')
    const unicode=errors('const f=<名 /*type*/>(x:名)=>x',jsx)
    const where=unicode[0].notes[0].location
    assert.deepEqual([where.column,where.length,where.suggestion],[8,14,'<名,>'])
    assert.equal(transformSync('const f=<名,>(x:名)=>x',{loader:'tsx',jsx}).code,'const f = (x) => x;\n')
  }
})

test('nested TSX notes restore the enclosing type parameter and end at the matching close tag',()=>{
  const list=errors('<><Outer>(<Inner>(a)=>a</Inner>)=>b</Outer><p>a=>b</p></>','preserve')
  assert.equal(list.length,3)
  assert.deepEqual(list.map(item=>item.notes[0].location?.suggestion),['<Inner,>','<Outer,>',undefined])
  assert.equal(list[2].location.suggestion,"{'>'}")
})

test('ordinary JSX fixes remain on the diagnostic itself',()=>{
  for(const jsx of ['transform','automatic','preserve']) {
    const source='<Card ready>(item)=>item}</Card>'
    for(const list of [errors(source,jsx),transformSync(source,{loader:'jsx',jsx}).warnings]) {
      assert.deepEqual(list.map(item=>item.location.suggestion),["{'>'}","{'}'}"])
      assert.deepEqual(list.map(item=>item.notes[0].location),[null,null])
    }
  }
})
