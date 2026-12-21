import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const message='Cannot use a declaration in a single-statement context'
const note='Wrap this declaration in a block statement to use it here.'

test('a declaration requires a statement list, even behind labels',()=>{
  for(const head of ['while(0)','for(;;)','for(x in y)','for(x of y)','if(1)','if(0);else','with({})','do','label:']){
    for(const prefix of ['','outer: inner: ']){
      for(const declaration of ['let x','let [x]=a','const x=1','class X{}','async function f(){}','function* f(){}','async function* f(){}']){
        const before=head+' '+prefix
        const input=before+declaration+(head==='do'?'\nwhile(0)':'')
        assert.throws(()=>Function(input),SyntaxError)
        assert.throws(()=>transformSync(input),error=>{
          assert.equal(error.errors[0].text,message,input)
          assert.equal(error.errors[0].location.column,before.length,input)
          assert.deepEqual(error.errors[0].notes,[{text:note,location:null}])
          return true
        })
      }
    }
  }
})

test('ordinary functions are allowed in sloppy if clauses and at top-level labels',()=>{
  for(const input of ['if(x)function f(){}','if(x){}else function f(){}','label: function f(){}','outer: inner: function f(){}',
    'if(x);else;','while(x);','for(;;);','if(x)var y;','if(x){let y}','while(x){class C{}}','switch(x){case 0:const y=1}']){
    assert.doesNotThrow(()=>Function(input))
    assert.doesNotThrow(()=>Function(transformSync(input).code))
  }
  for(const input of ['while(x)function f(){}','if(x) label: function f(){}','do function f(){} while(x)','for(;;) label: function f(){}']){
    assert.throws(()=>transformSync(input),new RegExp(message))
  }
})

test('a top-level for-await label also reports the module restriction',()=>{
  assert.throws(()=>transformSync('for await(x of xs) label: function f(){}'),error=>{
    assert.deepEqual(error.errors.map(d=>d.text),[message,'Function declarations inside labels cannot be used in an ECMAScript module'])
    assert.equal(error.errors[1].notes[0].location.column,4)
    return true
  })
})

test('TypeScript namespace members form a statement list with their own nested control flow',()=>{
  const options={loader:'ts'}
  const {code}=transformSync('namespace Lib {export const n=3; export function get(){return n}}',options)
  assert.equal(Function(code+'\nreturn Lib.get()')(),3)
  assert.throws(()=>transformSync('namespace Lib {if(x) const n=3}',options),new RegExp(message))
  assert.throws(()=>transformSync('export let'),/Expected identifier but found end of file/)
})
