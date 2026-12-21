import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printParsed} from '../index.mjs'

const code=(text,options={})=>transformSync(text,options).code
const syntax={minifySyntax:true}
function errors(text,options={}){
  let result
  assert.throws(()=>code(text,options),e=>{
    assert.equal(e.name,'SyntaxError')
    result=e.errors
    return true
  })
  return result
}

test('new.target is lexical across arrows and rejects escaped spellings',()=>{
  for(const source of ['const f=()=>new.target','class A { [new.target]() {} }','new.target']){
    const [err]=errors(source)
    assert.equal(err.text,'Cannot use "new.target" here:')
    assert.deepEqual([err.location.column,err.location.length],[source.indexOf('new'),10])
  }
  for(const source of ['new.t\\u0061rget','function F(){return new.t\\u0061rget}']){
    const [err]=errors(source)
    assert.equal(err.text,'Unexpected "t\\\\u0061rget"')
    assert.equal(err.location.column,source.indexOf('t\\'))
  }
  assert.equal(errors('function F(){new.bad}')[0].text,'Unexpected "bad"')
  assert.deepEqual(Function(code('function F(){return [(()=>new.target===F)(),(function(){return new.target})()]} return new F()'))(),[true,undefined])
  assert.doesNotThrow(()=>code('class A { field = new.target; static { new.target } }'))
})

test('generator grammar keeps yield grouped and separates fields from generator methods',()=>{
  for(const key of ['get','set','accessor']){
    const [err]=errors('class C { '+key+' *pair(v) {} }')
    assert.equal(err.text,'Expected ";" but found "*"')
  }
  assert.equal(errors('function* values(){return 1 + yield 2}')[0].text,'Cannot use a "yield" expression here without parentheses:')
  assert.doesNotThrow(()=>Function(code('class C{get\n*values(){return -(yield 1)} async *pair(){} }')))
  assert.doesNotThrow(()=>code('class C { get; *items(){} }',{loader:'ts'}))
})

test('await using reports the enclosing function and switch clauses require a block',()=>{
  for(const [src,column] of [['function f(){await using r = open()}',0],['const f = () => {await using r=open()}',10]]){
    const [err]=errors(src)
    assert.equal(err.text,'"await" can only be used inside an "async" function')
    assert.equal(err.location.column,src.indexOf('await'))
    assert.equal(err.notes[0].text,'Consider adding the "async" keyword here:')
    assert.equal(err.notes[0].location.column,column)
  }
  for(const src of ['switch(x){case 1:using r=open()}','switch(x){default:await using r=open()}']){
    const [err]=errors(src)
    assert.equal(err.text,'Cannot use a "using" declaration directly inside a switch case')
    assert.deepEqual([err.location.column,err.location.length],[src.indexOf('using'),5])
    assert.equal(err.notes[0].text,'Wrap this declaration in a block statement to use it here.')
    assert.equal(err.notes[0].location,null)
  }
  assert.doesNotThrow(()=>code('switch(x){default:{using r=open()}}'))
  assert.equal(errors('switch(x){default: case 1: default: }')[0].text,'Multiple default clauses are not allowed')
  assert.throws(()=>code('switch(x){run();case 0:break}'),SyntaxError)
  assert.doesNotThrow(()=>code('switch(x){default:switch(y){default:break}}'))
  assert.equal(Function(code('let n=0;switch(2){case ++n,2:break;default:n=-1}return n'))(),1)
})

test('minification keeps only the last var-scoped function of each name after validation',async()=>{
  const src='var task; function task(){lost()} async function task(){return 6}'
  assert.equal((await printParsed(src,syntax)).code,'var task;\nasync function task() {\n  return 6;\n}\n')
  const js=code('const a=read(); function read(){return 1} function read(){return 2} function outer(){function read(){return 3} return read()}return [a,outer()]',syntax)
  assert.deepEqual(Function(js)(),[2,3])
  assert.doesNotMatch(js,/return 1/)
  assert.throws(()=>code('function f(){} function f(){} export {}',syntax),SyntaxError)
  assert.throws(()=>code('function f(){} let f',syntax),SyntaxError)
  assert.equal(Function(code('function x(){} "use strict";function x(){} return this===undefined',syntax))(),false)
  assert.equal(Function(code('function read(){return 2} if(true){function read(){return 3}} return read()',syntax))(),3)
})

test('trailing undefined returns preserve async generator and shadowed parameter semantics',()=>{
  assert.equal(code('function job(){return undefined}',syntax),'function job() {\n}\n')
  assert.equal(code('async function* job(){return undefined}',syntax),'async function* job() {\n  return void 0;\n}\n')
  assert.equal(Function(code('function job(undefined){return undefined} return job(8)',syntax))(),8)
  assert.equal(Function(code('function job(){if(true)return undefined;return 7}return job()',syntax))(),undefined)
})

test('an empty immediate synchronous arrow can be annotated without dropping arguments',()=>{
  assert.equal(code('result = (((x)=>{})(run()))'),'result = /* @__PURE__ */ ((x) => {\n})(run());\n')
  for(const src of ['(() => run())()','(async () => {})()','((x=run())=>{})()','(({x})=>{})()']) assert.doesNotMatch(code(src),/__PURE__/)
  for(const minify of [false,true]){
    const output=code('let count=0;const out=((x)=>{})(++count);return [count,out]',{minify})
    assert.deepEqual(Function(output)(),[1,undefined])
  }
})

test('ASI warnings require an expression in the same statement list and point just after return',()=>{
  for(const separator of ['\n','\r\n','/*\u2028*/']){
    const src='function f(){return'+separator+'2}'
    const {warnings}=transformSync(src)
    assert.equal(warnings.length,1)
    const [warning]=warnings
    assert.equal(warning.id,'semicolon-after-return')
    assert.equal(warning.text,'The following expression is not returned because of an automatically-inserted semicolon')
    assert.deepEqual([warning.location.line,warning.location.column,warning.location.length],[1,19,0])
  }
  for(const src of ['return;\n2','return (\n2)','return\nlet x=1','if(x)return\nrun()','function f(){return\n}\nrun()']){
    assert.deepEqual(transformSync(src).warnings,[],src)
  }
  for(const [head,name] of [['async function f()', 'await'],['function* g()','yield']]){
    const list=errors(head+'{let\n'+name+' 2}')
    assert.deepEqual(list.map(e=>e.text),['Cannot use "'+name+'" as an identifier here:','Expected ";" but found "2"'])
    assert.equal(list[1].location.line,2)
  }
  assert.equal(code('do work();while(more)next()'),'do\n  work();\nwhile (more);\nnext();\n')
})

test('TS import assignments that become constants produce the same write warning as a const',()=>{
  const src='import foo = api.foo; foo = api.other'
  const {warnings}=transformSync(src,{loader:'ts'})
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].id,'assign-to-constant')
  assert.equal(warnings[0].location.column,22)
  assert.equal(warnings[0].notes[0].location.column,7)
  assert.deepEqual(transformSync('import foo=api.foo; {let foo;foo=1}',{loader:'ts'}).warnings,[])
})

test('parentheses on erased TS casts preserve assignment name inference and ASI',()=>{
  assert.equal(code('x = value as T\n(item as T) = 5',{loader:'ts'}),'x = value;\nitem = 5;\n')
  assert.equal(Function(code('let item;(item as any) = function(){}; return item.name',{loader:'ts'}))(),'')
})
