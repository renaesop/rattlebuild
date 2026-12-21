import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function classes(input,options={}) {
  const config={loader:'tsx',sourcefile:'fixture.tsx',supported:{class:false},...options}
  let errors
  assert.throws(()=>transformSync(input,config),error=>{
    errors=error.errors
    return error instanceof SyntaxError
  })
  return errors.map(({text,location})=>{
    assert.match(text,/Transforming class syntax/)
    assert.equal(location.file,'fixture.tsx')
    assert.equal(location.length,5)
    return [location.line,location.column,location.lineText]
  })
}

test('JSX target diagnostics use original bytes before and after lowered elements',()=>{
  for(const loader of ['jsx','tsx'])for(const jsx of ['transform','automatic','preserve']){
    const options={loader,jsx}
    assert.deepEqual(classes('const x = <a/>;\nclass X {}',options),[[2,0,'class X {}']])
    const input='const π=<a/>;/*🍕*/class X {}'
    assert.deepEqual(classes(input,options),[[1,22,input]])
    const two='class Y {};<b/>;class X {}'
    assert.deepEqual(classes(two,options),[[1,0,two],[1,16,two]])
  }
})

test('imports inserted after directives, escaped names and definitions compose with JSX offsets',()=>{
  const source='"use client";\r\nconst \\u0061=<a/>;\r\nflag();\u2028  class X {}'
  assert.deepEqual(classes(source,{jsx:'automatic',define:{flag:'feature.enabled'}}),[[4,2,'  class X {}']])
  const options={loader:'tsx',jsx:'automatic',supported:{class:false}}
  assert.equal(transformSync('"use client";<p/>',options).code,
    '"use client";\nimport { jsx } from "react/jsx-runtime";\n/* @__PURE__ */ jsx("p", {});\n')
})

test('nested expressions, moved keys and child lists retain their own locations',()=>{
  const input='<Box\n key={\n class A{}}\n p={\n  class B{}}><b/>{\n   class C{}}</Box>'
  const key=[3,1,' class A{}}'],attr=[5,2,'  class B{}}><b/>{'],child=[6,3,'   class C{}}</Box>']
  assert.deepEqual(classes(input),[key,attr,child])
  for(const jsxDev of [false,true])for(const minifyWhitespace of [false,true]){
    assert.deepEqual(classes(input,{jsx:'automatic',jsxDev,minifyWhitespace}),[attr,child,key])
  }
  assert.deepEqual(classes('<A {...p} key={<B>{\nclass D{}}</B>}/>',{jsx:'automatic'}),[[2,0,'class D{}}</B>}/>']])
})

test('target warnings after generated helpers point into the original JSX input',()=>{
  const config={loader:'jsx',jsx:'automatic'}
  const [bigint]=transformSync('<a/>;\n 123n',{...config,target:'es2017'}).warnings
  assert.equal(bigint.id,'bigint')
  assert.deepEqual([bigint.location?.line,bigint.location?.column,bigint.location?.length],[2,1,4])
  const [assertion]=transformSync('<a/>;\nimport y from "m" assert {type:"json"}; use(y)',{...config,supported:{'import-assertions':false}}).warnings
  assert.equal(assertion.id,'assert-to-with')
  assert.deepEqual([assertion.location.line,assertion.location.column,assertion.location.length],[2,18,6])
})

test('regular expression diagnostics and notes share the original JSX coordinates',()=>{
  for(const jsx of ['transform','automatic','preserve']){
    assert.throws(()=>transformSync('<x/>;\nlet r=/a/gg',{loader:'tsx',jsx}),e=>{
      const [error]=e.errors
      assert.match(error.text,/Duplicate flag/)
      assert.deepEqual([error.location.line,error.location.column,error.location.length],[2,10,1])
      const first=error.notes[0].location
      assert.deepEqual([first.line,first.column,first.length],[2,9,1])
      return true
    })
  }
})

test('lexical declarations and generator errors after JSX retain the original columns',()=>{
  for(const [text,feature,column] of [[' const x=1','const-and-let',1],['function* g(){}','generator',8]]){
    assert.throws(()=>transformSync('<Box/>;\n'+text,{loader:'tsx',jsx:'automatic',supported:{[feature]:false}}),e=>{
      const [error]=e.errors
      assert.deepEqual([error.location.line,error.location.column,error.location.lineText],[2,column,text])
      return true
    })
  }
})
