import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(members,body,options={},more={}) {
  const files={'values.ts':'export enum Signal {'+members+'}',
    'main.ts':'import {Signal as S} from "./values";'+body,...more}
  return buildSync({files,entryPoints:['main.ts'],bundle:true,format:'esm',write:false,...options}).outputFiles[0].text
}
function run(code,next) {
  const rows=[]
  Function('next','record',code)(next,(...args)=>rows.push(args))
  return rows
}

test('a computed numeric member stays live beside inlined number and string constants',()=>{
  const code=bundle('Start, Read=+next(), Tag="ready"', 'record(S.Start,S.Read,S["Tag"])')
  assert.equal(code,`// values.ts
var Signal = ((Signal2) => {
  Signal2[Signal2["Start"] = 0] = "Start";
  Signal2[Signal2["Read"] = +next()] = "Read";
  Signal2["Tag"] = "ready";
  return Signal2;
})(Signal || {});

// main.ts
record(0 /* Start */, Signal.Read, "ready" /* Tag */);
`)
  let calls=0
  assert.deepEqual(run(code,()=>{calls++;return '12'}),[[0,12,'ready']])
  assert.equal(calls,1)
})

test('removing the last imported read never removes a dynamic initializer or a throw',()=>{
  for(const minify of [false,true]) {
    const code=bundle('Start=7,Read=next() | 0','record(S.Start)',{minify})
    assert.match(code,/record\(7\b/)
    const events=[]
    assert.deepEqual(run(code,()=>{events.push('init');return 4}),[[7]])
    assert.deepEqual(events,['init'])
    const error=new Error('stop')
    assert.throws(()=>run(code,()=>{throw error}),value=>value===error)
    const unary=bundle('Start=7,Read=+next()','record(S.Start)',{minify})
    assert.throws(()=>run(unary,()=>Symbol()),TypeError)
  }
})

test('unknown reverse keys can replace earlier members, while later stores win',()=>{
  const code=bundle('Start=3,Read=next(),Tag="ready"','record(S.Start,S.Tag)')
  assert.match(code,/record\(Signal\.Start, "ready" \/\* Tag \*\/\);/)
  assert.deepEqual(run(code,()=> 'Start'),[['Read','ready']])
  assert.deepEqual(run(code,()=> 'Tag'),[[3,'ready']])
  const hints=[]
  assert.deepEqual(run(code,()=>({[Symbol.toPrimitive](hint){hints.push(hint);return 'Start'}})),[['Read','ready']])
  assert.deepEqual(hints,['string'])
})

test('imported enum constants inline independently of runtime reverse mappings',()=>{
  const code=bundle('Start,Count=123,Tag="ready",Read=next','record(S.Start,S.Count,S.Tag,S.Read)')
  assert.deepEqual(run(code,5),[[0,123,'ready',5]])
  assert.deepEqual(run(code,'Count'),[[0,123,'ready','Count']])
  assert.deepEqual(run(code,'Tag'),[[0,123,'ready','Tag']])
  const table=bundle('Start,Count=123,Tag="ready",Read=next','record(S)')
  for(const name of ['Count','Tag']) assert.equal(run(table,name)[0][0][name],'Read')
})

test('calls in the enum can mutate or expose its object and members',()=>{
  for(const minify of [false,true]) {
    const leak=bundle('Start=4,Read=+next(Signal)','record(S.Start,S.Read)',{minify})
    assert.deepEqual(run(leak,obj=>{obj.Start=19;return 7}),[[19,7]])
    const write=bundle('Start=4,Read=+(Start=8)','record(S.Start,S.Read)',{minify})
    assert.deepEqual(run(write),[[8,8]])
    const text=bundle('Start=4,Read=next()+""','record(S.Start)',{minify})
    assert.deepEqual(run(text,()=> 'Start'),[['Read']])
  }
})

test('aliases and shadowed parameters remain distinct for partial enums',()=>{
  const files={'bridge.ts':'export {Signal as Channel} from "./values"',
    'main.ts':'import {Channel as A} from "./bridge";function f(A){return A.Start}record(A.Start,f({Start:11}),A.Read)'}
  const code=bundle('Start=6,Read=+next()','',{},files)
  assert.match(code,/record\(6 \/\* Start \*\//)
  assert.deepEqual(run(code,()=>9),[[6,11,9]])
  const changed=bundle('Start=6,Read=+next()','const obj=S;obj.Start=10;record(S.Start,S.Read)')
  assert.deepEqual(run(changed,()=>9),[[10,9]])
})

test('dynamic string templates retain their conversion and do not generate reverse keys',()=>{
  const code=bundle('Start=2,Tag=`${next()}`','record(S.Start,S.Tag)')
  assert.match(code,/record\(2 \/\* Start \*\/, Signal\.Tag\)/)
  assert.deepEqual(run(code,()=> 'Start'),[[2,'Start']])
  assert.throws(()=>run(code,()=>Symbol()),TypeError)
})

test('an implicit value after a computed member can overwrite the undefined key',()=>{
  const code=bundle('undefined=5, Read=+next(), Missing','record(S.undefined,S.Missing)')
  assert.deepEqual(run(code,()=>3),[['Missing',undefined]])
})
