import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync,printBundle} from '../index.mjs'

const bundle=(files,options={},build=buildSync)=>new TextDecoder().decode(build({
  files,entryPoints:['main.jsx'],format:'esm',jsx:'preserve',write:false,bundle:true,...options
}).outputFiles[0].contents)

test('fragment constants are values, not arbitrary expressions',()=>{
  const opts={loader:'jsx',jsxFactory:'h',jsxFragment:'"[]"'}
  assert.equal(transformSync('<></>',opts).code,'/* @__PURE__ */ h("[]", null);\n')
  for(const [fragment,expected] of [["'x'",'"x"'],['123','123'],['null','null'],['false','false']])
    assert.equal(transformSync('<></> // @jsxFrag '+fragment,opts).code,'/* @__PURE__ */ h('+expected+', null);\n')
  const bad=transformSync('<></> // @jsxFrag ``',opts)
  assert.equal(bad.code,'/* @__PURE__ */ h("[]", null);\n')
  assert.deepEqual(bad.warnings.map(w=>[w.text,w.location.column,w.location.length]),[['Invalid JSX fragment: ``',18,2]])
  for(const jsxFragment of ['"a"+f()','0,x()','null()','a\nb']) assert.throws(()=>transformSync('<></>',{...opts,jsxFragment}))
})

test('a preserved component alias remains a lexical component across module linking',()=>{
  const files={'main.jsx':'import {widget as Card} from "./a"; show(<Card/>);','a.js':'export class widget {}'}
  assert.equal(bundle(files,{},printBundle),'// a.js\nvar Widget = class {\n};\n\n// main.jsx\nshow(<Widget />);\n')
})

test('identifier minification keeps component tags paired and leaves intrinsic names and attributes alone',()=>{
  const code=bundle({'main.jsx':'run=()=>{class XZZZZZ{} return <XZZZZZ data-test="ok"><x-tag /></XZZZZZ>}'},{minifyIdentifiers:true})
  assert.match(code,/class Z\b/)
  assert.match(code,/<Z data-test="ok"><x-tag \/><\/Z>/)
})

test('component reads stay linked to arrow and class values in preserved JSX',()=>{
  const run=files=>{
    const code=bundle(files)
    const js=transformSync(code,{loader:'jsx',jsxFactory:'h'}).code
    const result=[]
    Function('show','h',js)((...args)=>result.push(args),(type,props,...children)=>({type,props,children}))
    return result
  }
  for(const producer of ['export const widget=()=>4','export class widget { value=4 }','export const widget=()=> <div/>']) {
    const [row]=run({'main.jsx':'import {widget as Card} from "./a"; show(<Card/>,Card);','a.jsx':producer})
    assert.equal(row[0].type,row[1])
  }
})

test('renamed components do not capture parameters, globals, or member property names',()=>{
  const files={'main.jsx':'import {widget as Card} from "./a"; function draw(Card){return <Card/>} show(<Card/>,Widget,Card,draw);','a.js':'export class widget {}'}
  for(const minifyIdentifiers of [false,true]) {
    const js=transformSync(bundle(files,{minifyIdentifiers}),{loader:'jsx',jsxFactory:'h'}).code
    let result
    Function('show','h','Widget',js)((...args)=>result=args,x=>x,'free')
    assert.equal(result[0],result[2])
    assert.equal(result[1],'free')
    assert.equal(result[3]('parameter'),'parameter')
  }
  const tree=bundle({'main.jsx':'const Comp=()=>null; const box={Comp};show(<Comp><box.Comp/><span>Comp</span></Comp>)'},{minifyIdentifiers:true})
  assert.match(tree,/<[A-Z_$]\w*><\w+\.Comp \/><span>Comp<\/span>/)
})

test('preserving a spread object can expose identifier keys without reordering computed keys and spreads',()=>{
  const opts={loader:'jsx',jsx:'preserve',minifySyntax:true}
  const source='<W {...{ a,b: prop,[i]: v,...rest,t }} />'
  assert.equal(transformSync(source,opts).code,'<W a={a} b={prop} {...{ [i]: v }} {...rest} t={t} />;\n')
  assert.equal(transformSync(source,{...opts,minifyWhitespace:true}).code,'<W a={a}b={prop}{...{[i]:v}}{...rest}t={t}/>;\n')
  assert.equal(transformSync('<W\n before\n {...{a, b:c}}\n/>',opts).code,'<W\n  before\n  a={a}\n  b={c}\n/>;\n')
  assert.equal(transformSync('<W {...{a}} />',{...opts,minifySyntax:false}).code,'<W {...{ a }} />;\n')
  for(const pair of ['__proto__: p','get value(){return 1}','fn(){}','a: call()','a: b, a: c']) {
    const text=transformSync('<W {...{'+pair+'}} />',opts).code
    assert.match(text,/\{\.\.\.\{/)
  }
})

test('spread prop expansion preserves reads, getters, and explicit override order',()=>{
  const source='const a=1, v=2, t=4; return <W {...{a,[i]:v,...rest,t}} />'
  const js=transformSync(source,{loader:'jsx',jsx:'preserve',minifySyntax:true}).code
  const run=transformSync(js,{loader:'jsx',jsxFactory:'h'}).code
  const trace=[]
  const i={toString(){trace.push('key');return 'b'}}
  const rest={get c(){trace.push('getter');return 3},t:0}
  const result=Function('h','W','i','rest',run)((_,props)=>props,{},i,rest)
  assert.deepEqual(trace,['key','getter'])
  assert.deepEqual(result,{a:1,b:2,c:3,t:4})
})

test('expanded attributes do not introduce duplicate or reserved automatic runtime props',()=>{
  for(const source of ['<W a={before} {...{a:x}}/>','<W {...{__source:loc}}/>','<W {...{__self:owner}}/>','<W {...{a:x}} {...{a:y}}/>']) {
    const jsx=transformSync(source,{loader:'jsx',jsx:'preserve',minifySyntax:true}).code
    assert.match(jsx,/\{\.\.\.\{/)
    assert.deepEqual(transformSync(jsx,{loader:'jsx',jsx:'automatic'}).warnings,[])
  }
})

test('automatic runtime imports and local CommonJS components keep distinct native names',async()=>{
  const opts={jsx:'automatic',external:['react/jsx-runtime']}
  const code=bundle({'main.jsx':'import {jsx,Fragment} from "./adapter"; show(<section slot={jsx}/>,<Fragment/>);','adapter.js':'module.exports={}'},opts,printBundle)
  assert.match(code,/var import_adapter = __toESM\(require_adapter\(\)\);\nimport \{ jsx as jsx2 \} from "react\/jsx-runtime";/)
  assert.match(code,/jsx2\("section", \{ slot: import_adapter\.jsx \}\)/)
  assert.match(code,/jsx2\(import_adapter\.Fragment, \{\}\)/)
  const jsxImportSource='data:text/javascript,export function jsx(type,props){if(this!==undefined)throw Error();return [type,props]}//'
  const run=bundle({
    'main.jsx':'import {jsx,Fragment} from "./adapter";let a=<section slot={jsx}/>;let b=<Fragment/>;if(a[1].slot!==7||b[0]!==8)throw Error("lost JSX binding");',
    'adapter.js':'module.exports={jsx:7,Fragment:8}'
  },{jsx:'automatic',external:['data:*'],jsxImportSource})
  await import('data:text/javascript,'+encodeURIComponent(run))
})

test('mixed external and CommonJS imports preserve live reads and strict call receivers',async()=>{
  const provider='data:text/javascript,export let n=8;export function bump(){if(this!==undefined)throw Error();n++}'
  const files={'main.js':'import {value} from "./dep";import {n,bump} from "'+provider+'";bump();if(value!==7||n!==9)throw Error("lost binding");','dep.js':'module.exports={value:7}'}
  const code=bundle(files,{entryPoints:['main.js'],jsx:'transform',external:['data:*']})
  assert.match(code,/import \{ n, bump \} from /)
  await import('data:text/javascript,'+encodeURIComponent(code))
  const alias={'main.js':'import {value} from "./dep";import {n as Math} from "data:text/javascript,export const n=9";if(value!==7||Math!==9)throw Error("captured");','dep.js':'module.exports={value:Math.floor(7.5)}'}
  await import('data:text/javascript,'+encodeURIComponent(bundle(alias,{entryPoints:['main.js'],jsx:'transform',external:['data:*']})))
})
