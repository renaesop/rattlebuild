import test from 'node:test'
import assert from 'node:assert/strict'
import {version, rattlebuildVersion, buildSync, transformSync, printParsed} from '../index.mjs'
import {readFileSync} from 'node:fs'

const css = (source, extra={}) => transformSync(source, {loader:'css',minify:true,...extra}).code

test('the JS API reports the supported esbuild version separately from the package version',()=>{
  assert.equal(version,'0.28.2')
  assert.equal(rattlebuildVersion, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version)
})

test('color minification uses esbuild byte rounding and angle interpolation',()=>{
  assert.equal(css('a{color:rgba(1 2 3/.5);fill:rgba(1 2 3/50%);stroke:hsl(.75turn 100% 50%)}'),
    'a{color:#01020380;fill:#0102037f;stroke:#7f00ff}\n')
  assert.equal(css('a{color:hsla(30 25% 50%/50%);fill:hwb(.75turn 20% 40%/.75)}'),
    'a{color:#9f80607f;fill:#663399bf}\n')
  assert.equal(css('a{color:hsl(30px 25% 50%);--c:rgb(1 2 3/.5)}'),
    'a{color:hsl(30px 25% 50%);--c:rgb(1 2 3/.5)}\n')
})

test('trailing decimal points are trimmed without consuming neighboring tokens',()=>{
  assert.equal(css('a{width:+0.%;height:-0.px;animation:spin 1.s;--x:1.s}'),
    'a{width:+0%;height:-0px;animation:spin 1s;--x:1.s}\n')
  assert.equal(css('a{width:1.2px;height:1.0.5em}'),'a{width:1.2px;height:1 .5em}\n')
})

test('root selectors drop a redundant ancestor but nested type selectors retain it',()=>{
  assert.equal(css('& a,& b{& p{color:red}}'),'a,b{& p{color:red}}\n')
  assert.equal(css('@media print{& .card{&:hover{opacity:1}}}'),'@media print{.card{&:hover{opacity:1}}}\n')
  assert.equal(css('a,span:before{&{color:red}}'),'a,span:before{&{color:red}}\n')
})

test('lowered identifier imports resolve inside the promise callback',async()=>{
  for(const target of ['chrome48','chrome62']) {
    const {code}=transformSync('var name="early"; var modulePromise=import(name); name="late"; return modulePromise',{target})
    assert.match(code,/__toESM\(require\(name\)\)/)
    assert.equal((await Function('require',code)(x=>x)).default,'late')
  }
})

test('CSS defaults and conservative mode cover precision, fallback order, and specificity',()=>{
  for(const [source,expected] of [
    ['a{color:rgba(1 2 3/.5)}','a{color:#01020380}'],
    ['div,span:hover{&{color:red}}','div,span:hover{color:red}'],
    ['a/**/b{color:red}','ab{color:red}'],
    ['a{left:5px;inset:1px 2px 3px 4px}','a{inset:1px 2px 3px 4px}'],
    ['a{padding:1px 2px 3px 4px;padding-left:-4px;padding-right:-2px}','a{padding:1px -2px 3px -4px}'],
  ]) {
    assert.equal(css(source),expected+'\n')
    assert.equal(css(source,{preserveCSSSemantics:true}),source+'\n')
  }
  const supported={nesting:false,'is-pseudo-class':false}
  const nested='#hero,.card{&>.item{color:red}}'
  assert.equal(css(nested,{supported}),'#hero>.item,.card>.item{color:red}\n')
  assert.equal(css(nested,{supported,preserveCSSSemantics:true}),':is(#hero,.card)>.item{color:red}\n')
  assert.equal(css('.a{&{z:1}y:3}'),'.a{y:3;z:1}\n')
  assert.equal(css('.a{&{z:1}y:3}',{preserveCSSSemantics:true}),'.a{z:1;y:3}\n')
})

test('build and transform agree on CSS compatibility options',()=>{
  const source='a{color:rgba(1 2 3/.5)}'
  const options={files:{'a.css':source},entryPoints:['a.css'],write:false,bundle:true,minify:true}
  for(const preserveCSSSemantics of [false,true]) {
    const result=buildSync({...options,preserveCSSSemantics})
    assert.equal(result.outputFiles[0].text.trim(),css(source,{preserveCSSSemantics}).trim())
  }
  assert.throws(()=>css(source,{preserveCSSSemantics:'true'}),/Expected boolean/)
  assert.throws(()=>buildSync({...options,preserveCSSSemantics:1}),/Expected boolean/)
})

const bundle=(files,options={})=>buildSync({files,entryPoints:[Object.keys(files)[0]],bundle:true,
  write:false,format:'esm',...options}).outputFiles[0].text

test('the initial CommonJS receiver is isolated from unbound calls and honors explicit strict mode',()=>{
  for(const [prefix,strict] of [['',false],['"use strict";',true],['export {};',true]]) {
    const code=bundle({'entry.js':prefix+`import {foo} from 'dep'; record(this,foo(),(function(){return this})())`},
      {format:'cjs',external:['dep']})
    const exports={}
    Function('exports','module','require','record',code)(exports,{exports},()=>({foo:Function('return this')}),
      (top,imported,local)=>{
        assert.equal(top,prefix==='export {};'?undefined:exports)
        assert.equal(imported,globalThis)
        assert.equal(local,strict?undefined:globalThis)
      })
  }
})

test('tree shaking an unused CommonJS import alias keeps initialization and skips the getter',()=>{
  const files={
    'entry.js':"import {foo, bar} from './foo'; let unused=foo; record(bar)",
    'foo.js':'record("init"); module.exports={get foo(){record("getter")}, bar:2}',
  }
  for(const treeShaking of [false,true]) {
    const log=[]
    Function('record',bundle(files,{treeShaking,format:'iife'}))(value=>log.push(value))
    assert.deepEqual(log,treeShaking?['init',2]:['init','getter',2])
  }
})

test('module var declarations move out of loops without moving destructuring defaults',()=>{
  const code=bundle({'entry.js':`if (true) {
    var a;
    for (var {b, x:[c=next()]} of items) record(b,c)
  }
  record(a,b,c)`})
  assert.match(code,/for \(\{ b, x: \[c = next\(\)\] \} of items\)/)
  assert.match(code,/var a;\nvar b;\nvar c;/)
  const log=[]
  Function('record','items','next',code)((...args)=>log.push(args),[{b:1,x:[2]},{b:3,x:[]}],()=>4)
  assert.deepEqual(log,[[1,2],[3,4],[undefined,3,4]])
})

test('a dynamic numeric enum initializer keeps previous export constants available to importers',()=>{
  const code=bundle({'entry.ts':"import {E} from './lib'; record(E.A, E.B, E.C)",
    'lib.ts':'export enum E { A, B="text", C=external }'})
  assert.match(code,/0 \/\* A \*\//)
  assert.match(code,/"text" \/\* B \*\//)
  let result
  Function('external','record',code)(9,(...args)=>result=args)
  assert.deepEqual(result,[0,'text',9])
})

test('side-effect imports retain class evaluation without capturing names in the entry',()=>{
  const files={
    'entry.js':'import "./early"; import "./unused"; import "./one"; import "./two"',
    'early.js':'return\n123',
    'unused.js':'typeof missing == "null"',
    'one.js':'class Foo extends Bar {method(){return 1}}',
    'two.js':'class Foo extends Bar {method(){return 2}}',
  }
  const code=bundle(files)
  assert.doesNotMatch(code,/123|typeof missing/)
  assert.match(code,/var Foo = class extends Bar/)
  assert.match(code,/var Foo2 = class extends Bar/)
  const trace=[]
  const Bar=new Proxy(class {},{
    get(target,name,receiver) {
      if(name==='prototype') trace.push('extends')
      return Reflect.get(target,name,receiver)
    }
  })
  Function('Bar',code)(Bar)
  assert.deepEqual(trace,['extends','extends'])
  const guarded=bundle({...files,'entry.js':files['entry.js']+'; record(typeof Foo)'})
  Function('Bar','record',guarded)(Bar,value=>trace.push(value))
  assert.deepEqual(trace,['extends','extends','extends','extends','undefined'])
})

test('parser diagnostics use Go loader options while public transforms describe the JS API',async()=>{
  await assert.rejects(printParsed('<a/>',{loader:'js'}),error=>{
    assert.match(error.errors[0].notes[0].text,/Loader: map\[string\]api.Loader/)
    return true
  })
  assert.throws(()=>transformSync('<a/>',{loader:'js'}),error=>{
    assert.match(error.errors[0].notes[0].text,/loader: \{ '\.js': 'jsx' \}/)
    return true
  })
})

test('discarded computed properties retain evaluations and only rename the key result',()=>{
  const source=`
    export var value
    record((value, "_argument"))
    ;({[key("_input")]:value})
    ;({["_dropped"]:value})
    ;({[(step,"_read")]:value})
    ;(class { [(step,"_read")]=value })
    ;(step,"_read") in target
  `
  for(const mangleQuoted of [true,false]) {
    const {code}=transformSync(source,{minifySyntax:true,mangleProps:/^_/,mangleQuoted})
    assert.doesNotMatch(code,/__rb_|_dropped|record\(\(value/)
    const events=[]
    const target=new Proxy({},{has(_,name){events.push(name);return false}})
    Function('record','key','step','target',code.replace('export ',''))(
      name=>events.push(name),name=>{events.push(name);return 'x'},0,target)
    assert.deepEqual(events,['_argument','_input',mangleQuoted?'a':'_read'])
  }
  const script=transformSync('record((value,"x"));var value',{minifySyntax:true}).code
  assert.match(script,/record\(\(value, "x"\)\)/)
})

test('standalone outputs allocate independent property names unless they share a cache',()=>{
  const options={write:false,outdir:'out',bundle:false,entryPoints:['a.js','b.js'],
    files:{'a.js':'data.first_=1','b.js':'data.second_=2'},mangleProps:/_$/}
  const outputs=opts=>buildSync(opts).outputFiles.map(file=>file.text)
  assert.deepEqual(outputs(options),['data.a = 1;\n','data.a = 2;\n'])
  assert.deepEqual(outputs({...options,mangleCache:{}}),['data.a = 1;\n','data.b = 2;\n'])
})

test('TypeScript retains selected enum accesses and preserves parameter property declarations',()=>{
  const source=`
    enum Mode { off_, on_, fixed_ }
    class Box { constructor(public value_:number) {} }
    return [Mode.off_, Mode["on_"], Mode.fixed_, new Box(8).value_]
  `
  for(const mangleQuoted of [true,false]) for(const minifyWhitespace of [true,false]) {
    const {code}=transformSync(source,{loader:'ts',mangleProps:/_$/,reserveProps:/^fixed/,
      mangleQuoted,minifyWhitespace,mangleCache:{off_:'x',on_:'y',value_:'z'}})
    assert.match(code,/Mode\.x/)
    assert.match(code,/value_;/)
    assert.doesNotMatch(code,/__rb_parameter|Mode\.fixed_/)
    // The enum table is emitted with quoted keys. Only mangleQuoted
    // renames those definitions along with unquoted property reads.
    assert.deepEqual(Function(code)(),[mangleQuoted?0:undefined,1,2,8])
  }
})

test('adjacent block functions share local slots without exposing bindings to the outer function',async()=>{
  const source=`
    export function compute(flag:boolean, value:number) {
      let result=0
      if(flag) {
        function twice(n:number){return n*2}
        function half(n:number){return n/2}
        result=twice(value)+half(value)
      }
      return result
    }`
  for(const alwaysStrict of [true,false]) {
    const options={write:false,files:{'main.ts':source},entryPoints:['main.ts'],bundle:true,
      tsconfigRaw:{compilerOptions:{alwaysStrict}},format:'esm',minifyIdentifiers:true}
    const code=buildSync(options).outputFiles[0].text
    assert.equal(code,buildSync(options).outputFiles[0].text)
    const {compute}=await import('data:text/javascript,'+encodeURIComponent(code))
    assert.equal(compute(true,8),20)
    assert.equal(compute(false,8),0)
  }
})

test('development JSX receives the class or instance after lowering and keeps pure annotations',async()=>{
  for(const [file,source] of [
    ['main.tsx','export class Example extends Object { view=<div/> }'],
    ['main.jsx','export class Example { static view=<div/> }']
  ]) {
    const code=buildSync({write:false,files:{[file]:source},entryPoints:[file],bundle:true,
      jsxDev:true,jsx:'automatic',external:['react/*'],format:'esm',supported:{'class-static-field':false},
      tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}).outputFiles[0].text
    assert.match(code,/\/\* @__PURE__ \*\/ jsxDEV\(/)
    const stub='data:text/javascript,export function jsxDEV(...args){return args[5]}'
    const {Example}=await import('data:text/javascript,'+encodeURIComponent(code.replace('react/jsx-dev-runtime',stub)))
    const receiver=file.endsWith('.tsx')?new Example():Example
    assert.equal(receiver.view,receiver)
  }
})

test('bundled JSON entries expose the same object through named and default bindings',async()=>{
  const code=buildSync({bundle:true,format:'esm',write:false,entryPoints:['items.json'],
    files:{'items.json':'{"data":{"nested":true},"__proto__":{"safe":true}}'}}).outputFiles[0].text
  const values=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.equal(values.data,values.default.data)
  assert.ok(Object.hasOwn(values.default,'__proto__'))
  assert.equal(Object.getPrototypeOf(values.default),Object.prototype)
})

test('conditional layer ordering follows esbuild unless conservative CSS output is requested',()=>{
  const files={
    'main.css':'@import "./a.css" supports(display:grid);@import "./a.css" supports(display:flex);',
    'a.css':'@layer base;@import "https://cdn.example/style";',
  }
  const output=options=>{
    const result=buildSync({entryPoints:['main.css'],bundle:true,files,write:false,minifyWhitespace:true,
      metafile:true,...options})
    assert.deepEqual(result.warnings,[])
    const [meta]=Object.values(result.metafile.outputs)
    assert.equal(meta.imports.filter(item=>item.path==='https://cdn.example/style').length,2)
    return result.outputFiles[0].text
  }
  assert.equal(output({}),'@supports (display:grid){@layer base;}'+
    '@import"https://cdn.example/style"supports(display:grid);'+
    '@import"https://cdn.example/style"supports(display:flex);@supports (display:flex){@layer base;}')
  assert.match(output({preserveCSSSemantics:true}),/^@import"data:text\/css;base64,/)
})
