import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const preserve={loader:'jsx',jsx:'preserve'}

test('JSX comment lines follow the enclosing JS indent and keep empty children',()=>{
  const src='log(\n<>before{/*a*//*b*/}between{// line 1\n// line 2\n}after{}</>\n)'
  assert.equal(transformSync(src,preserve).code,`log(
  <>before{
    /*a*/
    /*b*/
  }between{
    // line 1
    // line 2
  }after{}</>
);
`)
})

test('JSX comments on attributes, spreads and children survive the preserved transform',()=>{
  const src='function view(){return <Q note={/*first*/ "ok"} {/*extra*/...obj}>{/*child*/ x}</Q>}'
  assert.equal(transformSync(src,preserve).code,`function view() {
  return <Q note={
    /*first*/
    "ok"
  } {
    /*extra*/
    ...obj
  }>{
    /*child*/
    x
  }</Q>;
}
`)
  assert.throws(()=>transformSync('<Q note={/*oops*/} />',preserve),/Missing JSX expression/)
  assert.equal(transformSync('<Q note={/*label*/ x}>{/*unused*/}</Q>',{...preserve,minifyWhitespace:true}).code,
    '<Q note={x}>{}</Q>;\n')
})

test('JSX text and quoted attributes retain raw line breaks, including comment-like text',()=>{
  const src='log(\n<p title="a\nb\0+" note={/*x*/value}>//text\n/*not syntax*/\0-</p>\n)'
  assert.equal(transformSync(src,preserve).code,'log(\n  <p title="a\nb\0+" note={\n    /*x*/\n    value\n  }>//text\n/*not syntax*/\0-</p>\n);\n')
})

test('automatic JSX fallback and an authored named import get distinct CommonJS bindings',()=>{
  const src='import {Link} from "ui/react"; const view = <Link {...attrs} key={id}/>'
  const {code}=transformSync(src,{loader:'jsx',jsx:'automatic',format:'cjs'})
  assert.equal(code,`var import_react = require("react");
var import_react2 = require("ui/react");
const view = /* @__PURE__ */ (0, import_react.createElement)(import_react2.Link, { ...attrs, key: id });
`)
  const seen=[]
  const runtime={createElement:function(tag,props){seen.push([this,tag,props]);return 0}}
  const lib={get Link(){seen.push('read');return 'link'}}
  Function('require','attrs','id',code)(spec=>{seen.push(spec);return spec==='react'?runtime:lib},{key:'old',title:'test'},'new')
  assert.deepEqual(seen,['react','ui/react','read',[undefined,'link',{key:'new',title:'test'}]])
})

test('direct CommonJS reads stay live and avoid capturing a user binding',()=>{
  const src='import {f,n as v} from "lib"; const import_lib=10;const result=f(v,import_lib,v)'
  const {code}=transformSync(src,{format:'cjs'})
  const seen=[]
  let n=0
  const dep={get n(){return ++n},f:function(...args){seen.push([this,...args])}}
  Function('require',code)(()=>dep)
  assert.deepEqual(seen,[[undefined,1,10,2]])
  assert.match(code,/var import_lib2 = require\("lib"\);/)
})

test('modules with observable strict mode or wrapper bindings keep a separate scope',()=>{
  const dep={f:function(...args){assert.deepEqual(args,[undefined,1,2])}}
  const src='import {f} from "lib";const require=1, module=2; const value=f(this,require,module)'
  Function('require',transformSync(src,{format:'cjs'}).code)(()=>dep)
  const assignment='import {f} from "lib"; const value=(obj.x=1)'
  assert.throws(()=>Function('require','obj',transformSync(assignment,{format:'cjs'}).code)(()=>dep,Object.freeze({})),TypeError)
})

test('development JSX omits only generated receivers before super, including globals and defines',()=>{
  const src='class Child extends Base { constructor(v=<p n={FLAG}/>){super(<q/>);jsxDEV("manual",this)} } send(new Child())'
  for(const jsxRuntimeImports of [false,true]) for(const define of [undefined,{FLAG:'1'}]) {
    const options={loader:'tsx',jsx:'automatic',jsxDev:true,jsxRuntimeImports,define}
    const code=transformSync(src,options).code
    const body=jsxRuntimeImports?code.slice(code.indexOf('\n')):code
    const seen=[]
    let child
    function dev(...args){seen.push(args)}
    Function('Base','jsxDEV','jsxDEV2','send','FLAG',body)(class {},dev,dev,x=>{child=x},2)
    assert.deepEqual(seen.map(a=>[a[0],a.length]),[['p',5],['q',5],['manual',2]])
    assert.equal(seen[0][1].n,define?1:2)
    assert.equal(seen[2][1],child)
  }
  const manual='class Child extends Base { constructor(){jsxDEV("manual",this); super(<p/>)} } new Child()'
  const code=transformSync(manual,{loader:'jsx',jsx:'automatic',jsxDev:true,jsxRuntimeImports:false}).code
  assert.throws(()=>Function('Base','jsxDEV',code)(class {},()=>{}),ReferenceError)
})

test('erased type arguments and assertions do not bind imported calls to the module',()=>{
  const source='import {f} from "helpers"; const x=[f<number>(),(f as any)(),f!(),f?.(),f`tag`]'
  const {code}=transformSync(source,{loader:'ts',format:'cjs'})
  const receivers=[]
  const dep={f:function(){receivers.push(this)}}
  Function('require',code)(()=>dep)
  assert.deepEqual(receivers,[undefined,undefined,undefined,undefined,undefined])
})

test('generated import reads keep external API names with property mangling enabled',()=>{
  const {code}=transformSync('import {read_} from "api"; const answer=read_()',{format:'cjs',mangleProps:/_$/})
  let calls=0
  Function('require',code)(()=>({read_(){calls++}}))
  assert.equal(calls,1)
})

test('comments after spread and leading pure annotations belong to the JS expression',()=>{
  const src='const x=<P {/*before*/.../*after*/data}>{/* @__PURE__ */f()}</P>'
  assert.equal(transformSync(src,preserve).code,'const x = <P {\n  /*before*/\n  .../*after*/\n  data\n}>{/* @__PURE__ */ f()}</P>;\n')
  assert.equal(transformSync('<P {...//after\ndata} />',preserve).code,'<P {...//after\ndata} />;\n')
})

test('a define can spell the generated callee without turning authored this into metadata',()=>{
  const src='class Child extends Base {constructor(){other("manual",this);super(<p/>)}} new Child()'
  const {code}=transformSync(src,{loader:'jsx',jsx:'automatic',jsxDev:true,define:{other:'jsxDEV'}})
  assert.throws(()=>Function('Base','jsxDEV',code.slice(code.indexOf('\n')))(class {},()=>{}),ReferenceError)
})

test('a spread key stays in props when preserved JSX is later lowered with the automatic runtime',()=>{
  const src='send(<Row {...base} {...{key: read()}} />)'
  const preserved=transformSync(src,{...preserve,minifySyntax:true})
  const {code}=transformSync(preserved.code,{loader:'jsx',jsx:'automatic',jsxRuntimeImports:false})
  const seen=[]
  const jsx=(type,props,key)=>{seen.push([type,props,key]);return 'rendered'}
  Function('send','Row','base','read','jsx',code)(v=>seen.push(v),'row',{enabled:true},()=>{seen.push('key');return 2},jsx)
  assert.deepEqual(seen,['key',['row',{enabled:true,key:2},undefined],'rendered'])
})
