import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printLocalCSS,transform} from '../index.mjs'

test('local CSS printing consumes composition metadata and keeps original class names',async()=>{
  const source='.card,.item{composes:title label;composes:active from global;'+
    'composes:base from "theme.css";composes:photo from url(photo.css);color:red}'
  assert.deepEqual(await printLocalCSS(source),{code:'.card,\n.item {\n  color: red;\n}\n',warnings:[]})
  const nested='.card{&{composes:base;color:red}:global{composes:active;display:block}}'
  assert.deepEqual(await printLocalCSS(nested),{
    code:'.card {\n  & {\n    color: red;\n  }\n  display: block;\n}\n',warnings:[],
  })
})

const invalid='"composes" only works inside single class selectors'
const hint='The parent selector is not a single class selector because of the syntax here:'
test('invalid compositions point to the offending selector and warn once per declaration list',async()=>{
  for(const [selector,column,length] of [
    ['.a.b',2,2],['.a:hover',2,6],['.a[href]',2,6],['.a .b',3,2],['.a, div',4,3],['.a&',2,1],
  ]) {
    const {code,warnings}=await printLocalCSS(selector+'{composes:c;composes:d;color:red}')
    assert.equal(code.includes('composes'),false)
    assert.equal(warnings.length,1)
    const [w]=warnings
    assert.equal(w.text,invalid)
    assert.equal(w.id,'css-syntax-error')
    assert.equal(w.location.length,8)
    assert.equal(w.notes.length,1)
    const [n]=w.notes
    assert.deepEqual([n.text,n.location.column,n.location.length],[hint,column,length])
  }
})

test('local CSS recovers an invalid source and preserves literal occurrences of composes',async()=>{
  const source='.a{composes:b from invalid;content:"composes:c";--raw:composes}'
  const {code,warnings}=await printLocalCSS(source)
  assert.equal(code,'.a {\n  content: "composes:c";\n  --raw:composes;\n}\n')
  assert.equal(warnings.length,1)
  const [w]=warnings
  assert.equal(w.text,'"composes" declaration uses invalid location "invalid"')
  assert.deepEqual([w.location.column,w.location.length,w.notes],[19,7,[]])
  const plain=await transform('.a.b{composes:c}',{loader:'css'})
  assert.deepEqual(plain,{code:'.a.b {\n  composes: c;\n}\n',warnings:[],map:'',mangleCache:undefined,legalComments:undefined})
})

test('local-css transform reports original byte offsets and honors logOverride',async()=>{
  const source='.外 {\n  .child { composes: a; color: red }\n}'
  const options={loader:'local-css',sourcefile:'demo.css'}
  const {code,warnings}=await transform(source,options)
  assert.equal(code,'.demo_\\5916  {\n  .demo_child {\n    color: red;\n  }\n}\n')
  assert.equal(warnings.length,1)
  const [w]=warnings
  assert.equal(w.text,invalid)
  assert.deepEqual([w.location.file,w.location.line,w.location.column,w.location.length],['demo.css',2,11,8])
  assert.equal(w.notes[0].text,hint)
  const at=w.notes[0].location
  assert.deepEqual([at.file,at.line,at.column,at.length,at.lineText],['demo.css',1,0,4,'.外 {'])
  const silent=await transform(source,{...options,logOverride:{'css-syntax-error':'silent'}})
  assert.deepEqual(silent,{code,warnings:[],map:'',mangleCache:undefined,legalComments:undefined})
  await assert.rejects(transform(source,{...options,logOverride:{'css-syntax-error':'error'}}),/demo\.css:2:11/)
})

test('transform consumes external compositions without loading files and recovers bad locations',async()=>{
  const result=await transform('.a{composes:b from "theme.css";composes:c from wrong;color:blue}',{loader:'local-css'})
  assert.equal(result.code,'.stdin_a {\n  color: blue;\n}\n')
  assert.deepEqual(result.warnings.map(w=>w.text),['"composes" declaration uses invalid location "wrong"'])
})

test('the original byte positions survive a BOM and discarded declarations',async()=>{
  const source='\uFEFF.外.b{composes:base;colro:red}'
  const {code,warnings}=await printLocalCSS(source)
  assert.equal(code,'.外.b {\n  colro: red;\n}\n')
  assert.deepEqual(warnings.map(w=>[w.id,w.location.column,w.location.length]),[
    ['css-syntax-error',10,8],['unsupported-css-property',24,5],
  ])
  assert.equal(warnings[0].notes[0].location.column,7)
  assert.equal(warnings[1].location.lineText,source)
})

test('scope removal keeps adjacent declarations separate and leaves custom properties opaque',async()=>{
  const source='.a{:local{composes:b;color:red}display:flex;--data:{composes:base;}}'
  const {code,warnings}=await printLocalCSS(source)
  assert.equal(code,'.a {\n  color: red;\n  display: flex;\n  --data:{composes:base;};\n}\n')
  assert.deepEqual(warnings,[])
})
