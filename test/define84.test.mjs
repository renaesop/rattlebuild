import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

test('a define followed by a sibling enum identifier resolves inside that enum',()=>{
  const source='enum Size { Base=12, Next=ALIAS, Last }'
  const {code}=transformSync(source,{loader:'ts',define:{ALIAS:'Base'}})
  assert.equal(code,`var Size = /* @__PURE__ */ ((Size2) => {
  Size2[Size2["Base"] = 12] = "Base";
  Size2[Size2["Next"] = 12 /* Base */] = "Next";
  Size2[Size2["Last"] = 13] = "Last";
  return Size2;
})(Size || {});
`)
  const read=Function('Base',code+'return [Size.Next,Size.Last,Size[12]]')
  assert.deepEqual(read(90),[12,13,'Next'])
})

test('enum alias resolution respects later declarations, function parameters and nested scopes',()=>{
  const source=`enum Top { Seed=9, Copy=FROM }
    function local(FROM:number) {enum A {Seed=3,Copy=FROM} return A.Copy}
    function another() {let FROM=11;enum B {Seed=4,Copy=FROM} return B.Copy}
    function late(){enum C {Seed=1,Copy=FROM} let FROM=99;return C.Copy}
    return [Top.Copy,local(7),another(),late]`
  const {code}=transformSync(source,{loader:'ts',define:{FROM:'Seed'}})
  const [n,a,b,late]=Function('Seed',code)(12)
  assert.deepEqual([n,a,b],[9,7,11])
  assert.throws(late,ReferenceError)
})

test('string and computed enum aliases preserve value type and initializer evaluation count',()=>{
  for(const minify of [true,false]) {
    const {code}=transformSync(`enum Label {Seed='word',Copy=FROM}
      enum Count {Seed=next(),Copy=FROM}
      return [Label.Copy,Label.word,Count.Copy,Count[41]]`,{loader:'ts',minify,define:{FROM:'Seed'}})
    let calls=0
    assert.deepEqual(Function('next','Seed',code)(()=>{calls++;return 41},101),['word',undefined,41,'Copy'])
    assert.equal(calls,1)
  }
})

test('define aliases resolve to injected exports and comparisons permit sharing a scope',()=>{
  const files={'entry.js':'observe(flag===4, source===3, base.key===5, source<=4, source!=7)',
    'provider.js':'export let flag=99; export let source=2; export let target=3; let target2=5; export {target2 as "obj.key"}'}
  const code=buildSync({files,entryPoints:['entry.js'],bundle:true,inject:['./provider.js'],format:'esm',write:false,
    define:{flag:'4',source:'target','base.key':'obj.key'}}).outputFiles[0].text
  let observed
  Function('observe',code)((...values)=>observed=values)
  assert.deepEqual(observed,[true,true,true,true,true])
  assert.match(code,/observe\(true, target === 3, target2 === 5, target <= 4, target != 7\);/)
  assert.doesNotMatch(code,/__rb\d+_/)
})

test('strictness-changing writes are kept isolated from injected strict modules',()=>{
  const files={'entry.js':'record(message); obj.x = 1','provider.js':'export let message=3'}
  const {outputFiles}=buildSync({files,entryPoints:['entry.js'],bundle:true,format:'esm',inject:['./provider.js'],write:false})
  const seen=[]
  Function('obj','record',outputFiles[0].text)(Object.freeze({}),x=>seen.push(x))
  assert.deepEqual(seen,[3])
})

test('compound enum expressions resolve each unbound alias while keeping nested parameters',()=>{
  const source=`enum T { Seed=4, Twice=FROM*2, More=(FROM)+(FROM), Nested=((FROM:number)=>FROM)(19) }
    enum Other { Seed=6, Mixed=FROM + get() }
    return [T.Twice,T.More,T.Nested,Other.Mixed]`
  for(const minify of [false,true]){
    const {code}=transformSync(source,{loader:'ts',define:{FROM:'Seed'},minify})
    let calls=0
    assert.deepEqual(Function('Seed','get',code)(15,()=>{calls++;return 3}),[8,8,19,9])
    assert.equal(calls,1)
  }
})

test('a dynamic reverse mapping or callback can replace an earlier enum member before a later read',()=>{
  for(const reference of ['FROM','Seed','Values.Seed']){
    for(const initializer of ['key','mutate(Values)']){
      const source='enum Values {Seed=3,Write='+initializer+',Read='+reference+'} return Values.Read'
      const {code}=transformSync(source,{loader:'ts',define:reference==='FROM'?{FROM:'Seed'}:{}})
      let calls=0
      const value=Function('Seed','key','mutate',code)(91,'Seed',table=>{calls++;table.Seed=7;return 1})
      assert.equal(value,initializer==='key'?'Write':7)
      assert.equal(calls,initializer==='key'?0:1)
    }
  }
})
