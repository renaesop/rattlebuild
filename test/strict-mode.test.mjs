import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function problem(input,expected,at,note,point){
  assert.throws(()=>transformSync(input),error=>{
    const [d]=error.errors
    assert.equal(d.text,expected,input)
    assert.equal(d.location.column,at,input)
    if(note){
      assert.equal(d.notes[0].text,note,input)
      assert.equal(d.notes[0].location.column,point,input)
    }
    return true
  })
}
const reason='Strict mode is triggered by the "use strict" directive here:'

test('strictness includes the name and parameters, without escaping into adjacent code',()=>{
  problem('function f(a,a){"use strict"}','"a" cannot be bound multiple times in the same parameter list',13,'The name "a" was originally bound here:',11)
  problem('function eval(){"use strict"}','Declarations with the name "eval" cannot be used in strict mode',9,reason,16)
  for(const s of ['function f({x:a},a){}','(a,a)=>0','({f(a,a){}})','function f(a,a=1){}','function f(a,...a){}']){
    assert.throws(()=>transformSync(s),/cannot be bound multiple times/,s)
  }
  for(const s of ['function f(a,a){}','function f({a:b},a){}','function f(a,b=a){}',
    'function f(){"use strict"} with(o) x','class X{} with(o)x','{ "use strict"; with(o)x }']){
    assert.doesNotThrow(()=>transformSync(s))
  }
})

test('strict identifier checks distinguish property names and references',()=>{
  for(const name of ['implements','interface','package','private','protected','public','static']){
    const s='"use strict";let '+name
    problem(s,'"'+name+'" is a reserved word and cannot be used in strict mode',17,reason,0)
  }
  for(const tail of ['eval++','++arguments','[eval]=[]','({x:arguments}=o)','eval=0']){
    assert.throws(()=>transformSync('"use strict";'+tail),/Invalid assignment target/)
  }
  for(const tail of ['obj.eval++','eval.x=0','[obj.arguments]=[]','({eval:x}=o)','({x=[eval]}=o)','({x=[arguments]}=o)','({protected:1})','obj.protected','delete o.x','delete (0,x)']){
    assert.doesNotThrow(()=>transformSync('"use strict";'+tail))
  }
  assert.throws(()=>transformSync('"use strict"; ({protected})'),/reserved word/)
  problem('"use strict";delete (x)','Delete of a bare identifier cannot be used in strict mode',21,reason,0)
})

test('strict diagnostics identify module markers and class boundaries',()=>{
  problem('with(o)x; export {}','With statements cannot be used in an ECMAScript module',0,'This file is considered to be an ECMAScript module because of the "export" keyword here:',10)
  problem('class C {f(){ with(o)x }}','With statements cannot be used in strict mode',14,'All code inside a class is implicitly in strict mode',0)
  problem('with(o)x; import.meta','With statements cannot be used in an ECMAScript module',0,'This file is considered to be an ECMAScript module because of the use of "import.meta" here:',10)
  assert.doesNotThrow(()=>transformSync('with(o)x; import("path")'))
})

test('strict module duplicates report both the binding and the scope boundary',()=>{
  assert.throws(()=>transformSync('function f(){} function f(){} export {}'),error=>{
    const [d]=error.errors
    assert.equal(d.text,'The symbol "f" has already been declared')
    assert.deepEqual(d.notes.map(n=>[n.location.column,n.text]),[
      [9,'The symbol "f" was originally declared here:'],
      [30,'Duplicate top-level function declarations are not allowed in an ECMAScript module. This file is considered to be an ECMAScript module because of the "export" keyword here:']
    ])
    return true
  })
  assert.doesNotThrow(()=>transformSync('function f(){"use strict";function g(){}function g(){}}'))
  assert.doesNotThrow(()=>transformSync('"use strict";({[eval]:x}=obj)'))
})

test('class static blocks have their own var scope, nested blocks use lexical declarations',()=>{
  assert.doesNotThrow(()=>transformSync('class C { static { function f(){} function f(){} } }'))
  assert.throws(()=>transformSync('class C { static { {function f(){} function f(){}} } }'),/already been declared/)
})
