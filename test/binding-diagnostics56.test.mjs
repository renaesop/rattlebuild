import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync,formatMessagesSync} from '../index.mjs'

const bundle=(source,opts={})=>buildSync({entryPoints:['entry.js'],files:{'entry.js':source},write:false,bundle:true,...opts})

test('the immutable inner name survives class field and method lowering',()=>{
  const src='class Box {\n  static #put() { Box = null }\n  static run() { this.#put() }\n}\nBox.run()'
  for(const target of ['es2022','es2015']){
    const {code,warnings}=transformSync(src,{target,sourcefile:'cls.js'})
    assert.throws(()=>Function(code)(),TypeError)
    assert.deepEqual(warnings.map(w=>[w.id,w.text,w.location.file,w.location.line,w.location.column,w.location.length,
      w.notes[0].text,w.notes[0].location.column]),[
      ['assign-to-constant','This assignment will throw because "Box" is a constant','cls.js',2,18,3,
        'The symbol "Box" was declared a constant here:',6]
    ])
    const init='class A { static #s = A = 1 }'
    assert.equal(transformSync(init,{target}).warnings[0].location.column,22)
    assert.throws(()=>Function(transformSync(init,{target}).code)(),TypeError)
    for(const source of [src,init])assert.throws(()=>bundle(source,{target,logOverride:{'assign-to-constant':'silent'}}),err=>{
      assert.equal(err.errors.length,1)
      assert.equal(err.errors[0].text,source===src?'Cannot assign to "Box" because it is a constant':'Cannot assign to "A" because it is a constant')
      assert.equal(err.errors[0].id,'')
      assert.equal(err.errors[0].notes[0].location.column,6)
      return true
    })
  }
})

test('class name writes respect class expressions, arrow parameters and hoisted shadows',()=>{
  for(const src of [
    'class A { static run() { A.x=1 } } A=1',
    'class A { m(A){ A++ } }',
    'class A { m(){ A=3; if(false) var A } }',
    'class A { m(){try{}catch(A){A++}} }',
    'class A { m(){return (A)=>A++} }',
    'class A { m(){return A=>A=2} }',
    'class A { m(){return function A(){ A=2 }} }',
    'class A { m(){ class A{} A++ } }',
    'class A { m(){ let A; { A=123 } } }',
  ])assert.deepEqual(transformSync(src).warnings,[],src)
  for(const src of ['let C=class X { m(){ X++ } }','class X { m(){return ()=>++X} }',
    'class X { field=(X=2) }','class X { static { X+=1 } }','class X { m(arg=(X=1)){} }',
    'class X { m(){class Y { m(){X=0} }} }']){
    assert.deepEqual(transformSync(src).warnings.map(w=>w.id),['assign-to-constant'],src)
    assert.throws(()=>bundle(src),/Cannot assign to "X" because it is a constant/)
  }
})

test('a const binding in an outer function is distinct from a local var or parameter',()=>{
  const src='const k=1;function f(){ k=2 }'
  assert.equal(transformSync(src).warnings[0].location.column,24)
  assert.throws(()=>bundle(src),/Cannot assign to "k" because it is a constant/)
  for(const src of ['const k=1;function f(){var k;k++}','const k=1;function f(k){k++}',
    'const k=1;function f(){function k(){}k++}','const k=1;with(o){k=2}']){
    assert.deepEqual(transformSync(src).warnings,[],src)
  }
})

test('error summaries include the byte position of a missing expression at EOF',()=>{
  assert.throws(()=>transformSync('1+'),{message:'Transform failed with 1 error:\n<stdin>:1:2: ERROR: Unexpected end of file'})
  assert.throws(()=>bundle('π+\n'),error=>{
    assert.equal(error.message,'Build failed with 1 error:\nentry.js:2:0: ERROR: Unexpected end of file')
    assert.equal(error.errors[0].location.length,0)
    return true
  })
})

test('long diagnostic lines center the marker and clip only the distant ends',()=>{
  const location={file:'example.js',line:12,column:7,length:3,lineText:'0123456789abcdefghijklmnopqrstuvwxyz'}
  const [message]=formatMessagesSync([{text:'problem',location}],{kind:'warning',terminalWidth:31})
  assert.equal(message,'▲ [WARNING] problem\n\n    example.js:12:7:\n      12 │ 0123456789abcdefg...\n         ╵        ~~~\n\n')
})

test('lowered methods distinguish receiver checks from a missing accessor',()=>{
  const source=`class Box {
    #field
    #run(){}
    get #read(){return 7}
    set #write(v){this.#field=v}
    check(obj) {
      return [()=>obj.#run,()=>obj.#run=3,()=>obj.#field,()=>obj.#read,()=>obj.#write=5,
        ()=>this.#write,()=>this.#read=8,()=>this.#run=3]
    }
  }
  send(new Box().check({}))`
  for(const minify of [false,true]){
    const {code}=transformSync(source,{target:'es2015',minify})
    let tasks
    Function('send',code)(value=>tasks=value)
    const messages=['Cannot access private method','Cannot write to private field','Cannot read from private field',
      'Cannot read from private field','Cannot write to private field','member.get is not a function',
      'member.set is not a function','member.set is not a function']
    assert.equal(tasks.length,messages.length)
    tasks.forEach((fn,i)=>assert.throws(fn,{name:'TypeError',message:messages[i]}))
  }
})

test('namespace diagnostics follow re-exports, static names and lexical scope',()=>{
  const source='import * as ns from "./dep.mjs";\nlog(ns.count,ns.missing,ns.missing,ns["absent"])'
  const options={files:{'entry.js':source,'dep.mjs':'export * from "./shared"','shared.js':'export const count=1'}}
  const result=bundle(source,options)
  assert.deepEqual(result.warnings.map(w=>[w.id,w.text,w.location.line,w.location.column,w.location.length]),[
    ['import-is-undefined','Import "missing" will always be undefined because there is no matching export in "dep.mjs"',2,16,7],
    ['import-is-undefined','Import "absent" will always be undefined because there is no matching export in "dep.mjs"',2,38,8],
  ])
  let seen
  Function('log',result.outputFiles[0].text)((...items)=>seen=items)
  assert.deepEqual(seen,[1,undefined,undefined,undefined])
  assert.deepEqual(bundle(source,{...options,logOverride:{'import-is-undefined':'silent'}}).warnings,[])
  assert.throws(()=>bundle(source,{...options,logOverride:{'import-is-undefined':'error'}}),/Import "missing" will always be undefined/)
  for(const text of ['function f(ns){return ns.missing}','if(false)log(ns.missing)','log(ns?.missing)']){
    const src='import * as ns from "./dep.mjs";'+text
    assert.deepEqual(bundle(src,{files:{'entry.js':src,'dep.mjs':''}}).warnings,[],text)
  }
  for(const code of ['module.exports={}','export * from "external"']){
    const src='import * as ns from "./dep.js";log(ns.unknown)'
    assert.deepEqual(bundle(src,{files:{'entry.js':src,'dep.js':code},external:['external']}).warnings,[])
  }
})

test('misspelled CSS module names point to the original escaped selector',()=>{
  const src='import * as ns from "./ui.css";log(ns.buton)'
  const {warnings}=bundle(src,{files:{'entry.js':src,'ui.css':'.bu\\74 ton {color: red}'},loader:{'.css':'local-css'},outfile:'out.js'})
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].location.suggestion,'button')
  const [note]=warnings[0].notes
  assert.deepEqual([note.text,note.location.file,note.location.column,note.location.length],
    ['Did you mean to import "button" instead?','ui.css',1,9])
})

test('destructuring writes include only targets and report defaults once',()=>{
  for(const [src,cols] of [
    ['const a=0; ({a}=x)',[13]],
    ['const a=0; [a,a]=x',[12,14]],
    ['const a=0; ({a=3}=x)',[13]],
    ['const a=0; ({b:a=1}=x)',[15]],
    ['const a=0; ({[a]:b,...a}=x)',[22]],
    ['const a=0; for ([a] of x) {}',[17]],
    ['const a=0; [obj[a],b=a]=x',[]],
    ['const a=0; ({a:b,[a]:c}=x)',[]],
    ['const a=0; function f([a=1]){a++}',[]],
  ]){
    assert.deepEqual(transformSync(src).warnings.map(w=>w.location.column),cols,src)
    if(cols.length) assert.throws(()=>bundle(src),e=>{
      assert.deepEqual(e.errors.map(item=>item.location.column),cols)
      return true
    })
    else assert.deepEqual(bundle(src).warnings,[],src)
  }
})
