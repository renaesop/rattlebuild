import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const options={loader:'jsx',jsx:'preserve',mangleProps:/_$/,mangleCache:{}}

test('preserved JSX and expression containers share property names without counting a closing tag twice',()=>{
  const source='const source = {text_: 1}; export const view=<UI_.Icon_ text_={source.text_}>UI_.Icon_ <Left_.Icon_ /></UI_.Icon_>'
  const result=transformSync(source,options)
  assert.deepEqual(result.mangleCache,{text_:'a',Icon_:'b'})
  assert.equal(result.code,'const source = { a: 1 };\nexport const view = <UI_.b a={source.a}>UI_.Icon_ <Left_.b /></UI_.b>;\n')
})

test('module members and JSX attributes are distinct from intrinsic names, namespaces, expressions and literals',()=>{
  const source='const el: JSX.Element = <Box_.Row_.Cell_<T> value_="value_" a ns:keep_ data-safe {...p.more_}><tag_/><Ns_:Keep_ />{p?.value_}</Box_.Row_.Cell_>'
  const result=transformSync(source,{...options,loader:'tsx',reserveProps:/^more_/,mangleCache:{Row_:'R',Cell_:'C'}})
  assert.deepEqual(result.mangleCache,{Row_:'R',Cell_:'C',value_:'b'})
  assert.equal(result.code,'const el = <Box_.R.C b="value_" a ns:keep_ data-safe {...p.more_}><tag_ /><Ns_:Keep_ />{p?.b}</Box_.R.C>;\n')
})

test('a preserved JSX pass-through build shares a cache across entries',()=>{
  const r=buildSync({files:{'one.jsx':'export let tree=<UI.Title_ label_="label_" />',
    'two.jsx':'export let tree=<Item a label_={obj.label_}/>'},entryPoints:['one.jsx','two.jsx'],
    outdir:'out',bundle:false,write:false,jsx:'preserve',mangleProps:/_$/,mangleCache:{}})
  assert.deepEqual(r.mangleCache,{label_:'b',Title_:'c'})
  assert.deepEqual(r.outputFiles.map(x=>x.text),[
    'export let tree = <UI.c b="label_" />;\n','export let tree = <Item a b={obj.b} />;\n'])
})

test('classic factory and fragment references are visited after the JSX children',async()=>{
  const source='const V = { Panel_(p) { return <>{p.msg_}</> }, data_: "ok", make_(f,p,x){ return f(p,x) }, part_(p,x){return x} }; export const value = <V.Panel_ msg_={V.data_}/>'
  const result=transformSync(source,{...options,jsx:'transform',jsxFactory:'V.make_',jsxFragment:'V.part_'})
  assert.deepEqual(result.mangleCache,{make_:'a',Panel_:'b',msg_:'c',part_:'d',data_:'e'})
  const {value}=await import('data:text/javascript,'+encodeURIComponent(result.code))
  assert.equal(value,'ok')
})

test('preserving JSX rejects identifier renaming and position-sensitive modes',()=>{
  for(const extra of [{minifyIdentifiers:true},{sourcemap:true},{preserveFormatting:true}])
    assert.throws(()=>transformSync('const tree=<Foo bar_/>',{...options,...extra}),/Cannot rename|source map/)
  assert.throws(()=>buildSync({entryPoints:['app.jsx'],files:{'app.jsx':'<A.B_ attr_/>'},
    jsx:'preserve',bundle:true,mangleProps:/_$/,write:false}),/Cannot rename|preserved JSX/)
})

test('JSXIdentifier accepts hyphens and shares quoted property names when requested',async()=>{
  const source='const box={"data-id_":42}; function h(_,props){return props} export const result=<div data-id_={box["data-id_"]} ns:id_="data-id_" />'
  const preserved=transformSync(source,{...options,mangleQuoted:true})
  assert.deepEqual(preserved.mangleCache,{'data-id_':'a'})
  assert.ok(preserved.code.includes('<div a={'))
  const lowered=transformSync(preserved.code,{loader:'jsx',jsxFactory:'h'})
  const {result}=await import('data:text/javascript,'+encodeURIComponent(lowered.code))
  assert.deepEqual(result,{a:42,'ns:id_':'data-id_'})
  const keep=transformSync('const el=<div data-id_={box["data-id_"]} />',options)
  assert.equal(keep.code,'const el = <div a={box["data-id_"]} />;\n')
})

test('nested expression containers preserve shorthand bindings and comma evaluation',async()=>{
  const source='const seen=[]; const y_=9; function h(_,p){return [seen,p]} export const result=<div x_={(seen.push(1),seen.push(2))} y_={{y_}} />'
  const preserved=transformSync(source,{...options,minifyWhitespace:true})
  assert.deepEqual(preserved.mangleCache,{y_:'a',x_:'b'})
  const lowered=transformSync(preserved.code,{loader:'jsx',jsxFactory:'h'})
  const {result}=await import('data:text/javascript,'+encodeURIComponent(lowered.code))
  assert.deepEqual(result,[[1,2],{a:{a:9},b:2}])
})
