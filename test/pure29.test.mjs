import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {transformSync,transform,buildSync} from '../index.mjs'

const code=(source,options={})=>transformSync(source,{minifySyntax:true,...options}).code

test('pure paths apply to unbound calls, including import.meta, and retain argument reads',()=>{
  for(const name of ['report','console.log','import.meta.inspect']){
    const text=name+'(123, missing)'
    assert.equal(code(text,{pure:[]}),name+'(123, missing);\n')
    assert.equal(code(text,{pure:[name]}),'missing;\n')
    assert.equal(code(text,{pure:[name],ignoreAnnotations:true}),name+'(123, missing);\n')
  }
  assert.equal(code('result = report(123)',{pure:['report']}),'result = /* @__PURE__ */ report(123);\n')
  assert.equal(code('report(extra())',{pure:['report'],define:{unused:'123'}}),'extra();\n')
  assert.equal(code('report(data)',{pure:['report'],define:{data:'123'}}),'')
})

test('configured paths respect parameters, local bindings, TDZ, user methods and nested scopes',()=>{
  const o={pure:['report','tools.log']}
  const output=code(`
    const calls=[]
    function f(report){report(1)}
    function g(){tools.log(2);var tools}
    f(x=>calls.push(x))
    try{g()}catch(e){calls.push(e.name)}
    try{report(3);let report}catch(e){calls.push(e.name)}
    const obj={report(v){calls.push(v)}}
    obj.report(4); report(calls.push(5))
    return calls
  `,o)
  assert.deepEqual(Function(output)(),[1,'TypeError','ReferenceError',4,5])
  assert.match(code('import {report} from "mod";report(1)',o),/report\(1\)/)
  assert.equal(code('report(1);function f(report){report(2)}',o),'function f(report) {\n  report(2);\n}\n')
})

test('pure arguments keep evaluation order, short circuit and abrupt completion',()=>{
  for(const minify of [false,true]){
    const o={pure:['report'],minify}
    const result=code(`
      const log=[]
      const obj={get value(){log.push("get");throw Error("stop")}}
      try{ report(log.push(1),false && log.push(2),obj.value,log.push(3)) }
      catch(e){log.push(e.message)}
      return log
    `,o)
    assert.deepEqual(Function(result)(),[1,'get','stop'])
    assert.throws(Function(code('report(missing)',o)),ReferenceError)
    assert.equal(Function("report",code("return report(4)",o))(x=>x),4)
  }
})

test('ignoreAnnotations covers compact JSX, comments and explicit pure paths',()=>{
  const source='/* @__PURE__ */ fn(); <div/>'
  for(const ignoreAnnotations of [false,undefined]){
    assert.equal(code(source,{loader:'jsx',ignoreAnnotations}),'')
    assert.equal(code(source,{loader:'jsx',ignoreAnnotations,minify:true}),'')
  }
  assert.equal(code(source,{loader:'jsx',ignoreAnnotations:true}),'fn(), React.createElement("div", null);\n')
  for(const mark of ['/*#__PURE__*/','/*@__PURE__*/','// @__PURE__\n','// #__PURE__\n']){
    assert.equal(code(mark+'make(42)'),'')
    assert.equal(code(mark+'make(42)',{ignoreAnnotations:true}),'make(42);\n')
  }
  assert.equal(code('/*#__PURE__not*/make(42)'),'make(42);\n')
})

test('explicit ESM format prints a named export list and only drops unused declarations on request',()=>{
  const src='var gone = 7; var kept = 8; export {kept}'
  for(const treeShaking of [true,false,undefined]){
    const result=transformSync(src,{loader:'jsx',format:'esm',treeShaking})
    assert.equal(result.code,(treeShaking?'':'var gone = 7;\n')+'var kept = 8;\nexport {\n  kept\n};\n')
  }
})

test('tree shaking checks complete call boundaries and all arguments on unused bindings',()=>{
  const options={treeShaking:true,minifySyntax:false,pure:['make']}
  assert.equal(code('let a=/* @__PURE__ */ fn();let b=<div/>;let c=make(1,true,null)',{loader:'jsx',...options}),'')
  assert.equal(code('make(1)',options),'')
  assert.equal(code('let x=make(2);return x',options),'let x = /* @__PURE__ */ make(2);\nreturn x;\n')
  for(const input of ['const x=make(missing)','const x=make()()','const x=make() + fail()','const x=make(...iterable)']){
    assert.match(code(input,options),/make\(/)
  }
})

test('pure and ignoreAnnotations reach the build and CLI entry points',()=>{
  const build=(opts)=>buildSync({write:false,stdin:{contents:'report(1); /* @__PURE__ */ fn()'},minifySyntax:true,...opts}).outputFiles[0].text
  assert.equal(build({pure:['report']}),'')
  assert.equal(build({ignoreAnnotations:true}),'report(1), fn();\n')
  const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
  const output=spawnSync(process.execPath,[cli,'--minify-syntax','--pure:report','--pure:lib.trace'],{input:'report(1);lib.trace(2,x)',encoding:'utf8'})
  assert.equal(output.status,0,output.stderr)
  assert.equal(output.stdout,'x;\n')
})

test('pure options are validated and snapshotted before async compilation',async()=>{
  for(const value of [null,'a',[3],[''],['a\0b'],['call()'],['a.b;bad']]) assert.throws(()=>code('a()',{pure:value}),/pure/i)
  assert.throws(()=>code('a()',{ignoreAnnotations:1}),/ignoreAnnotations/)
  const pure=['report']
  const pending=transform('report(1); other(2)',{minifySyntax:true,pure})
  pure[0]='other'
  assert.equal((await pending).code,'other(2);\n')
})

test('bundling discards unused JSX and annotated allocations unless effects are requested',()=>{
  const source='let widget=/* @__PURE__ */ alloc(); let element=<aside/>'
  function bundled(options){
    return buildSync({stdin:{loader:'jsx',contents:source},bundle:true,write:false,...options}).outputFiles[0].text
  }
  for(const treeShaking of [true,undefined]) assert.equal(bundled({treeShaking}),'(() => {\n})();\n')
  for(const options of [{treeShaking:false},{ignoreAnnotations:true}]){
    const events=[]
    const text=bundled(options)
    Function('alloc','React',text)(()=>events.push('alloc'),{createElement(tag){events.push(tag)}})
    assert.deepEqual(events,['alloc','aside'])
    if(options.ignoreAnnotations) assert.doesNotMatch(text,/__PURE__/)
  }
})

test('ignoreAnnotations keeps imported code even when a package declares no side effects',()=>{
  const files={
    'entry.js':'import "fixture";log(2)',
    'node_modules/fixture/package.json':'{"main":"index.js","sideEffects":false}',
    'node_modules/fixture/index.js':'log(1)',
  }
  for(const ignoreAnnotations of [false,true]){
    const result=buildSync({files,entryPoints:['entry.js'],bundle:true,format:'iife',write:false,ignoreAnnotations})
    const log=[]
    Function('log',result.outputFiles[0].text)(x=>log.push(x))
    assert.deepEqual(log,ignoreAnnotations?[1,2]:[2])
  }
})

test('annotations do not change source coordinates or revive unsupported syntax',()=>{
  const options={pure:['lib.inspect'],target:'es2019',supported:{'optional-chain':false},define:{DEBUG:'false'}}
  assert.equal(code('lib.inspect(DEBUG)',options),'')
  assert.doesNotMatch(code('return get()?.x',options),/\?\./)
  assert.throws(()=>code('lib.inspect(x)\nx y',options),error=>{
    assert.deepEqual([error.errors[0].location.line,error.errors[0].location.column],[2,2])
    return true
  })
})

test('literal property paths and spread arguments preserve iteration and do not invoke the target',()=>{
  const options={pure:['api.run','api["trace-message"]']}
  assert.equal(code('api["run"](0, value)',options),'value;\n')
  assert.equal(code('api["trace-message"](0, value)',options),'value;\n')
  for(const minify of [true,false]){
    const result=code(`
      const list=[]
      const seq={*[Symbol.iterator](){list.push("iter");yield 1;list.push("done")}}
      api.run(list.push(1),...seq,list.push(2))
      try{api.run(...null,list.push(3))}catch(e){list.push(e.name)}
      return list
    `,{...options,minify})
    assert.deepEqual(Function(result)(),[1,'iter','done',2,'TypeError'])
  }
})

test('pure global paths cannot capture implicit this or arguments of a nested function',()=>{
  const result=code(`
    const events=[]
    function invoke(){
      arguments.log=x=>events.push(x)
      this.inspect(1)
      arguments.log(2)
      const run=()=>this.inspect(3)
      run()
    }
    class Example{inspect(x){events.push(x)} run(){this.inspect(4)}}
    const obj=new Example()
    invoke.call(obj)
    obj.run()
    return events
  `,{pure:['this.inspect','arguments.log']})
  assert.deepEqual(Function(result)(),[1,2,3,4])
})
