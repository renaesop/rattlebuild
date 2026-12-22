import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const warning='call-import-namespace'
const call='Calling "View" will crash at run-time because it\'s an import namespace object, not a function'
const construct='Constructing "View" will crash at run-time because it\'s an import namespace object, not a constructor'
const jsx='Using "View" in a JSX expression will crash at run-time because it\'s an import namespace object, not a component'
const suggestion='Consider changing "View" to a default import instead:'
const tsNote='Make sure to enable TypeScript\'s "esModuleInterop" setting so that TypeScript\'s type checker generates an error when you try to do this. You can read more about this setting here: https://www.typescriptlang.org/tsconfig#esModuleInterop'
const site=w=>[w.id,w.text,w.location.line,w.location.column,w.location.length]
const source='import * as View from "view";\nView(); View();\nnew View(); new View;'
test('format conversion warns once per kind and highlights the full namespace import',()=>{
  assert.deepEqual(transformSync(source).warnings,[])
  for(const format of ['esm','cjs','iife']) {
    const result=transformSync(source,{format})
    assert.deepEqual(result.warnings.map(site),[[warning,call,2,0,4],[warning,construct,3,4,4]])
    const notes=result.warnings[0].notes
    assert.deepEqual(notes.map(n=>[n.text,n.location.line,n.location.column,n.location.length,n.location.suggestion]),
      [[suggestion,1,7,9,'View']])
    if(format==='cjs') {
      assert.throws(()=>Function('require',result.code)(()=>({})),TypeError)
    }
  }
  assert.deepEqual(transformSync(source,{format:'esm',logOverride:{[warning]:'silent'}}).warnings,[])
  assert.throws(()=>transformSync(source,{format:'esm',logOverride:{[warning]:'error'}}),
    e=>e.errors.length===2 && e.errors[0].id===warning)
})

test('bundles distinguish direct calls from shadowed names and member calls',()=>{
  const bundle=source=>buildSync({entryPoints:['app.js'],files:{'app.js':source},write:false,bundle:true,external:['view'],format:'cjs'})
  const prelude='import * as View from "view";\n'
  const result=bundle(prelude+'(View)(); new (View)()')
  assert.deepEqual(result.warnings.map(site),[[warning,call,2,1,4],[warning,construct,2,15,4]])
  for(const code of [
    'import View from "view"; View(); new View()',
    'import {View} from "view"; View(); new View()',
    prelude+'View.create(); new View.Widget(); View.call(null)',
    prelude+'function f(View){return View()} const g=(View)=>new View()',
    prelude+'function f(){View(); var View} try{}catch(View){View()}',
    prelude+'{ let View; View() } const o={View(){}}'
  ]) assert.deepEqual(bundle(code).warnings,[],code)
})

test('JSX lowered factories and components point into the authored source',()=>{
  const options={format:'esm',loader:'jsx'}
  const factory='// @jsx View\nimport * as View from "ui"\n<div/>'
  const result=transformSync(factory,options)
  assert.equal(result.code,'import * as View from "ui";\n/* @__PURE__ */ View("div", null);\n')
  assert.deepEqual(result.warnings.map(site),[[warning,call,3,0,0]])
  const component='import * as View from "ui"\n<View />; <View/>; <View.Button/>'
  for(const mode of ['transform','preserve','automatic']) {
    const value=transformSync(component,{...options,jsx:mode})
    assert.deepEqual(value.warnings.map(site),[[warning,jsx,2,1,4]],mode)
  }
  for(const input of [
    'import * as View from "ui"; <View.Button/>',
    'import * as View from "ui"; function render(View){return <View/>}',
    'import {View} from "ui"\n<View/>',
    'import View from "ui"\n<View/>',
    'import * as View from "ui"; React.createElement(View,null)',
    'const s="a"\n< value;'
  ]) assert.deepEqual(transformSync(input,options).warnings,[],input)
})

test('TypeScript namespace use includes interop advice and ignores type positions',()=>{
  const source='import * as View from "ui";\nView<number>(); new View<string>()'
  const result=transformSync(source,{format:'esm',loader:'ts'})
  assert.deepEqual(result.warnings.map(site),[[warning,call,2,0,4],[warning,construct,2,20,4]])
  assert.deepEqual(result.warnings[0].notes[1],{text:tsNote,location:null})
  const dead=transformSync('import * as View from "ui";\nif(false) View()',{format:'esm',loader:'ts'})
  assert.deepEqual(dead.warnings.map(site),[[warning,call,2,10,4]])
  const type=transformSync('import type * as View from "ui"; type T=View.X',{format:'esm',loader:'ts'})
  assert.deepEqual(type.warnings,[])
})

test('a pending warning cannot corrupt a later module conversion error',()=>{
  assert.throws(()=>transformSync('import * as View from "pkg"; View(); export const __esModule=true',{format:'cjs'}),
    {name:'SyntaxError',message:'Cannot export __esModule to CommonJS'})
})
