import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

let count=0
async function compile(src,target,minifyWhitespace){
  const {code}=transformSync(src,{target,minifyWhitespace})
  assert.doesNotMatch(code,/for\s+await\b/)
  return import('data:text/javascript,'+encodeURIComponent(code)+'#'+(++count))
}

const iterator=`
  function seq(log,name,fail){
    let next=0
    return {
      [Symbol.asyncIterator](){return this},
      next(){return Promise.resolve({value:++next,done:next>3})},
      return(){log.push("close "+name);return fail?Promise.reject("close failed"):Promise.resolve({done:true})}
    }
  }`

for(const target of ['es2015','es2017'])for(const compact of [false,true]){
  test('labelled for-await jumps close exactly the exited iterators '+target+' '+compact,async()=>{
    const {run}=await compile(iterator+`
      export async function run(fail) {
        const log=[]
        try {
          outer: again: for await (const n of seq(log,"outer")) {
            nested: for await (const i of seq(log,"inner",fail)) {
              if(i===1)continue nested
              log.push([n,i])
              if(n===1)continue outer
              if(n===2)continue again
              break outer
            }
          }
        }catch(e){log.push(e)}
        return log
      }`,target,compact)
    assert.deepEqual(await run(false),[[1,2],"close inner",[2,2],"close inner",[3,2],"close inner","close outer"])
    assert.deepEqual(await run(true),[[1,2],"close inner","close outer","close failed"])
  })

  test('a label bound to an enclosing statement stays outside the iterator protocol '+target+' '+compact,async()=>{
    const {run}=await compile(iterator+`
      export async function run() {
        const log=[]
        leave:{loop:for await(let x of seq(log,"a"))if(x<3)continue loop;else break leave;log.push("bad")}
        outer:for(let x of [1,2]){
          loop: for await (let v of seq(log,"b")){log.push(v);continue outer}
          log.push("bad")
        }
        return log
      }`,target,compact)
    assert.deepEqual(await run(),["close a",1,"close b",1,"close b"])
  })
}

test('non-iteration and out-of-scope labels are invalid for continue',()=>{
  for(const source of [
    'async function f(){done:{for await(let x of foo)continue done}}',
    'async function f(){done:for await(let x of foo){function g(){continue done}}}',
    'async function f(){for await(let x of foo)continue missing}',
  ]) assert.throws(()=>transformSync(source,{target:'es2015'}),/label/i)
})
