import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

const compile=(source,options={},build=buildSync)=>build({files:{'app.js':source},entryPoints:['app.js'],
  bundle:true,write:false,external:['lib','extra'],format:'cjs',...options}).outputFiles[0].text
const load=text=>import('data:text/javascript,'+encodeURIComponent(text))

test('an external namespace keeps its own name and quoted keys in the printed plan',()=>{
  const source='import * as api from "lib"; track(api.raw,api["mapped"])'
  for(const minifySyntax of [false,true]){
    const printed=compile(source,{minifySyntax},printBundle)
    assert.equal(printed,'// app.js\nvar api = __toESM(require("lib"));\ntrack(api.raw, '+
      (minifySyntax?'api.mapped':'api["mapped"]')+');\n')
    const reads=[]
    Function('require','track',compile(source,{minifySyntax}))(()=>({raw:2,mapped:4}),(...pair)=>reads.push(pair))
    assert.deepEqual(reads,[[2,4]])
  }
})

test('distinct printed import declarations share one host load and one namespace at run time',()=>{
  const source='import * as api from "lib";import value from "lib";import {n} from "lib";track(api,value,n)'
  assert.equal(compile(source,{},printBundle),'// app.js\nvar api = __toESM(require("lib"));\n'+
    'var import_lib = __toESM(require("lib"));\nvar import_lib2 = require("lib");\ntrack(api, import_lib.default, import_lib2.n);\n')
  for(const minifyWhitespace of [false,true]){
    const body=compile('import * as again from "lib";'+source+';track(again,value,n)',{minifyWhitespace})
    const calls=[],views=[]
    const mod={get n(){calls.push('get');return 3}}
    const run=Function('require','track',body)
    run(id=>{calls.push(id);return mod},(ns,value,n)=>{views.push(ns);assert.equal(value,mod);assert.equal(n,3)})
    assert.deepEqual(calls,['lib','get','get'])
    assert.equal(views[0],views[1])
    const error=new Error('loader failed')
    assert.throws(()=>run(()=>{throw error},()=>assert.fail()),e=>e===error)
  }
})

test('a named call loses its receiver, a member keeps it, and a constructor receives new.target',()=>{
  const source='import {Item} from "lib";track(Item(),new Item())'
  assert.equal(compile(source,{},printBundle),'// app.js\nvar import_lib = require("lib");\n'+
    'track((0, import_lib.Item)(), new import_lib.Item());\n')
  const member='import unused,* as api from "lib";track(api.Item(),new api.Item())'
  assert.equal(compile(member,{},printBundle),'// app.js\nvar api = __toESM(require("lib"));\n'+
    'track(api.Item(), new api.Item());\n')
  function Item(){if(new.target){this.ctor=new.target;return}return this}
  const mod={Item}
  for(const code of [source,member]){
    Function('require','track',compile(code))(()=>mod,(receiver,object)=>{
      if(code===source)assert.equal(receiver,undefined)
      if(code===member)assert.equal(receiver.default,mod)
      assert.equal(object.ctor,Item)
    })
  }
  const captured=[]
  Function('require','track','import_lib',compile('import {Item} from "lib";track(import_lib,Item?.())'))(
    ()=>mod,(...values)=>captured.push(values),'outer')
  assert.deepEqual(captured,[['outer',undefined]])
})

test('native imports for a CommonJS entry run outside the lazy factory',async()=>{
  const source='import * as api from "node:path"; import {join} from "node:path";exports.api=api;exports.join=join'
  const opts={format:'esm',platform:'node'}
  assert.equal(compile(source,opts,printBundle),'// app.js\nimport * as api from "node:path";\n'+
    'import { join } from "node:path";\nvar require_app = __commonJS({\n  "app.js"(exports) {\n'+
    '    exports.api = api;\n    exports.join = join;\n  }\n});\nexport default require_app();\n')
  const {default:api}=await load(compile(source,opts))
  assert.equal(api.join,api.api.join)
  assert.equal(api.join('a','b'),(await import('node:path')).join('a','b'))
})

test('an optional host request stays inside the catch boundary',async()=>{
  const source='try{exports.value=require("lib")}catch(error){exports.failed=true}'
  const opts={format:'esm'}
  const printed=compile(source,opts,printBundle)
  assert.match(printed,/var require_app = __commonJS\(/)
  assert.match(printed,/try \{\s*exports.value = __require\("lib"\);/)
  const text=compile(source,opts)
  const run=Function('require',text.replace('export default ','return '))
  const error=new Error('missing')
  assert.deepEqual(run(()=>{throw error}),{failed:true})
  assert.deepEqual(run(name=>name),{value:'lib'})
})

test('a side effect import followed by a value import uses the original evaluation position',()=>{
  const text=compile('import "lib"; import "extra"; import {n} from "lib"; track(n)')
  const events=[]
  Function('require','track',text)(name=>{events.push(name);return {n:5}},n=>events.push(n))
  assert.deepEqual(events,['lib','extra',5])
})

test('required external re-exports are live, cached and isolated across forwarding modules',async()=>{
  const url='data:text/javascript,'+encodeURIComponent('export let n=1;export function next(){n++}export default 7')
  const opts={format:'esm',external:['data:*'],files:{
    'app.js':'capture(require("./one"),require("./two"),require("./one"))',
    'one.js':'import * as api from "'+url+'"; export {api}',
    'two.js':'export * from "'+url+'"',
  }}
  const plan=compile('',opts,printBundle)
  assert.match(plan,/var init_one = __esm\(\{/)
  assert.match(plan,/__reExport\(two_exports, /)
  const code=compile('',opts)
  const {capture}=await load(code+'\nexport function capture(...args){capture.args=args}')
  const [one,two,again]=capture.args
  assert.equal(one,again)
  assert.deepEqual(Object.keys(one),['api'])
  assert.equal(one.api.default,7)
  assert.equal(two.__esModule,true)
  assert.equal('default' in two,false)
  assert.equal(two.n,1)
  one.api.next()
  assert.equal(two.n,2)
  assert.equal(Object.getOwnPropertyDescriptor(two,'n').set,undefined)
  const missing={...opts,files:{...opts.files,'one.js':'export {missing} from "'+url+'"'}}
  await assert.rejects(load(compile('',missing)),/does not provide an export named/)
})

test('host helper and local names do not capture user bindings',()=>{
  const mod={n:4}
  const source='import * as api from "lib";track(api.n,__toESM)'
  const result=[]
  Function('require','track','__toESM',compile(source))(()=>mod,(...pair)=>result.push(pair),6)
  const shadow='import * as first from "lib";import {n} from "lib";function read(first){return [first,n]}track(first.n,read(7))'
  Function('require','track',compile(shadow))(()=>mod,(...pair)=>result.push(pair))
  assert.deepEqual(result,[[4,6],[4,[7,4]]])
})
