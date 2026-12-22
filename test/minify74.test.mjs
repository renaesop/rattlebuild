import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

const options=(files,extra={})=>({
  files,entryPoints:['main.js'],bundle:true,write:false,minifyIdentifiers:true,format:'esm',...extra
})
const render=(files,extra={})=>printBundle(options(files,extra)).outputFiles[0].text
const output=(files,extra={})=>buildSync(options(files,extra)).outputFiles[0].text
const compact={minifySyntax:true,minifyWhitespace:true}
const run=(files,extra={})=>{
  const events=[],module={exports:{}}
  Function('capture','module','exports',output(files,extra))((...args)=>events.push(args),module,module.exports)
  return {events,value:module.exports}
}

test('minifying local CommonJS factories preserves destructuring keys and JSON identity',()=>{
  const files={
    'main.js':'const {read}=require("./worker");capture(read(),require("./items.json").ready,require("./items.json")===require("./items.json"))',
    'worker.js':'exports.read=function(){return 17}',
    'items.json':'{"ready":true}'
  }
  const code=render(files,compact)
  assert.match(code,/^var [a-z]=[a-z]\([a-z]=>\{/)
  assert.match(code,/var\{read:[a-z]\}=[a-z]\(\);/)
  assert.doesNotMatch(code,/__rb|__commonJS|require_|\.json/)
  assert.deepEqual(run(files,compact).events,[[17,true,true]])
})

test('a self-require sees the current module.exports while initialization is in progress',()=>{
  const files={'main.js':'module.exports={id:9};capture(require("./main")===module.exports)'}
  const code=render(files,{format:'cjs'})
  assert.match(code,/^\/\/ main.js\nvar ([a-z]) = [a-z]\(\([a-z], [a-z]\) => \{[\s\S]*module\.exports = \1\(\);\n$/)
  assert.deepEqual(run(files,{format:'cjs'}),{events:[[true]],value:{id:9}})
})

test('a thrown initializer can be retried and a successful factory stays cached',()=>{
  const files={'main.js':'try{require("./dep")}catch(e){capture(e.message)}capture(require("./dep"),require("./dep"))',
    'dep.js':'if(!globalThis.attempt++)throw Error("retry");module.exports=globalThis.attempt'}
  const code=output(files,compact)
  const events=[],context={attempt:0}
  Function('capture','globalThis',code)((...args)=>events.push(args),context)
  assert.deepEqual(events,[['retry'],[2,2]])
  assert.equal(context.attempt,2)
})

test('the lexical wrapper does not capture user globals or a local module parameter',()=>{
  const files={'main.js':'const {apply}=require("./worker");capture(apply(20),o,e)',
    'worker.js':'exports.apply=function(module){return module+1}'}
  const events=[]
  Function('capture','o','e',output(files,compact))((...args)=>events.push(args),6,7)
  assert.deepEqual(events,[[21,6,7]])
})

test('path letters and comments do not influence identifier ranking across output files',()=>{
  const file=(path,comment)=>({
    'main.js':'/*'+comment+'*/const value=require("./'+path+'");capture(value)',
    [path+'.js']:'module.exports=12'
  })
  const a=render(file('XXXXXXXXXXXXXXXXXXXX','AAAAAAAAAAAAAAAA'),compact)
  const b=render(file('YYYYYYYYYYYYYYYYYYYY','BBBBBBBBBBBBBBBB'),compact)
  assert.equal(a,b)
  assert.match(a,/^var [a-z]=[a-z]\(\([a-z],[a-z]\)=>\{/)
})

test('CommonJS host bindings stay external to minified live namespace getters',()=>{
  const files={
    'main.js':'import * as first from "./a";import * as second from "./b";capture(module.exports===exports,first,second)',
    'a.js':'export let a=11','b.js':'export let b=22'
  }
  const opts={format:'cjs',platform:'node'}
  const code=render(files,opts)
  assert.doesNotMatch(code,/__export|_exports/)
  assert.match(code,/module\.exports === exports/)
  const [[same,first,second]]=run(files,opts).events
  assert.equal(same,true)
  assert.equal(first.a,11)
  assert.equal(second.b,22)
  assert.equal(Reflect.set(first,'a',0),false)
})

test('publishing a minified CommonJS entry works with an exports-only host',()=>{
  const files={'main.js':'module.exports={count:require("./value")}', 'value.js':'module.exports=9'}
  const code=output(files,{format:'cjs',...compact})
  const exports={}
  Function('module','exports',code)(undefined,exports)
  assert.deepEqual(exports,{count:9})
})

test('an imported default uses the local source alphabet even with repeated filename letters',()=>{
  const project=name=>({
    'main.js':'import read from "./'+name+'";capture(read,"abcdefghijklmnopqrstuvwxyz")',
    [name+'.js']:'export default 21'
  })
  const a=render(project('ZZZZZZZZZZZZZZZZZ'),compact)
  const b=render(project('YYYYYYYYYYYYYYYYY'),compact)
  assert.equal(a,b)
  assert.doesNotMatch(a,/ZZZZ|YYYY/)
  assert.deepEqual(run(project('ZZZZZZZZZZZZZZZZZ'),compact).events,[[21,'abcdefghijklmnopqrstuvwxyz']])
})
