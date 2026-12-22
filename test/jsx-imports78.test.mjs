import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const runtime='record("runtime");export function jsx(tag){return tag}'
const compile=(code,format)=>buildSync({files:{'app.jsx':code,'dep.js':'record("authored")',
  'node_modules/react/jsx-runtime.js':runtime},entryPoints:['app.jsx'],format,jsx:'automatic',
  bundle:true,write:false,metafile:true})

test('generated JSX runtime dependencies follow authored imports when bundling',()=>{
  for(const format of ['esm','iife','cjs']) {
    const result=compile('import "./dep";record(<p/>)',format)
    const seen=[]
    Function('record',result.outputFiles[0].text)(tag=>seen.push(tag))
    assert.deepEqual(seen,['authored','runtime','p'])
    assert.deepEqual(result.metafile.inputs['app.jsx'].imports.map(x=>x.path),
      ['dep.js','node_modules/react/jsx-runtime.js'])
  }
})

test('an explicit runtime import still runs at its own site and the module executes once',()=>{
  const source='import "react/jsx-runtime"; import "./dep"; record(<p/>)'
  const result=compile(source,'esm')
  const seen=[]
  Function('record',result.outputFiles[0].text)(tag=>seen.push(tag))
  assert.deepEqual(seen,['runtime','authored','p'])
  const text=transformSync('"use client";import "./dep";record(<p/>)',{loader:'jsx',jsx:'automatic'}).code
  assert.equal(text,'"use client";\nimport { jsx } from "react/jsx-runtime";\nimport "./dep";\nrecord(/* @__PURE__ */ jsx("p", {}));\n')
})

test('jsxDEV never reads an uninitialized derived constructor receiver',()=>{
  const source='class Child extends Base{constructor(value=<x/>){super(<y/>);this.child=<z/>}} send(new Child())'
  const code=transformSync(source,{loader:'tsx',jsx:'automatic',jsxDev:true}).code
  const seen=[]
  let child
  Function('Base','send','jsxDEV',code.slice(code.indexOf('\n')))(class {},instance=>{child=instance},
    (...args)=>{seen.push([args[0],args.length]);return args[0]})
  assert.equal(child.child,'z')
  assert.deepEqual(seen,[['x',5],['y',5],['z',5]])
})

test('jsxDEV in an enum or namespace omits generated self and preserves authored this errors',()=>{
  const options={loader:'tsx',jsx:'automatic',jsxDev:true}
  for(const source of ['enum Foo { x = <span/> }','namespace Foo { export const x=<span/> }']) {
    const code=transformSync(source+';send(Foo.x)',options).code
    const seen=[]
    Function('send','jsxDEV',code.slice(code.indexOf('\n')))(value=>seen.push(value),
      (...args)=>{seen.push(args.length);return args[0]})
    assert.deepEqual(seen,[5,'span'])
    assert.throws(()=>transformSync(source.replace('<span/>','read(this)')+';send(<span/>)',options),/Cannot use "this" here/)
  }
})
