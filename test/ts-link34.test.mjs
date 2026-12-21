import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

function bundle(files,options={}) {
  const result=buildSync({files,entryPoints:['entry.ts'],write:false,bundle:true,format:'esm',...options})
  return result.outputFiles[0].text
}
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('local TS declarations take precedence over colliding type imports in a mixed clause',async()=>{
  const src='import {a,b,c,d,e,real as n} from "./dep";let a=2;const b=3;var c=4;'+
    'function d(){return 5} class e{} export const answer=[a,b,c,d(),typeof e,n]'
  for(const verbatimModuleSyntax of [false,true]){
    const tsconfigRaw={compilerOptions:{verbatimModuleSyntax}}
    const output=bundle({'entry.ts':src,'dep.ts':'export const real=6'},{tsconfigRaw})
    assert.deepEqual((await load(output)).answer,[2,3,4,5,'function',6])
    assert.match(transformSync(src,{loader:'ts',tsconfigRaw}).code,/import \{ real as n \} from "\.\/dep";/)
  }
})

test('a shadowed TS import can disappear before resolution but nested declarations cannot erase outer imports',async()=>{
  const code=bundle({'entry.ts':'import {T} from "./missing";export const T=12'})
  assert.equal((await load(code)).T,12)
  const other=bundle({'entry.ts':'import {v} from "./dep";function f(){const v=3;return v}export const both=[f(),v]',
    'dep.ts':'export const v=4'})
  assert.deepEqual((await load(other)).both,[3,4])
})

test('type re-exports disappear transitively while real bindings and evaluation survive',async()=>{
  const files={
    'entry.ts':'export * from "./barrel"; export {other as value} from "./barrel"',
    'barrel.ts':'export * from "./first"; export {Alias as Missing} from "./second"',
    'first.ts':'export {TypeOnly,other} from "./values"',
    'second.ts':'import {TypeOnly} from "./values"; export {TypeOnly as Alias}',
    'values.ts':'export type TypeOnly = number;export const other={n:42}',
  }
  for(const treeShaking of [false,true]){
    const m=await load(bundle(files,{treeShaking}))
    assert.deepEqual(Object.keys(m),['other','value'])
    assert.equal(m.other,m.value)
    assert.equal(m.value.n,42)
  }
  const output=bundle({'entry.ts':'export {T} from "./types";export const n=1',
    'types.ts':'export type T=string;record("side")'})
  assert.match(output,/record\("side"\)/)
})

test('a missing TS re-export does not supply a runtime value or relax JavaScript validation',async()=>{
  const files={'entry.ts':'export {T} from "./dep"','dep.js':'export const n=1'}
  assert.deepEqual(Object.keys(await load(bundle(files))),[])
  for(const src of ['import {T} from "./dep";console.log(T)',
    'import {T} from "./dep";export {T}; console.log(T)','export {T} from "./barrel"']){
    const entry=src.includes('./barrel')?'entry.js':'entry.ts'
    assert.throws(()=>bundle({...files,[entry]:src,'barrel.ts':'export {T} from "./dep"'},{entryPoints:[entry]}),/Missing export T/)
  }
  assert.throws(()=>bundle({...files,'entry.js':files['entry.ts']},{entryPoints:['entry.js']}),/Missing export T/)
  assert.throws(()=>bundle({'entry.ts':'export {x} from "./b"','b.ts':'export {x} from "./entry"'}),/Circular re-export/)
})

test('package resolution puts TypeScript after JavaScript and before CSS only in dependencies',async()=>{
  const files={
    'entry.ts':'import {app} from "./pair";import {js,ts} from "pkg";export {app,js,ts}',
    'pair.ts':'export const app="local TS"','pair.js':'export const app=0',
    'node_modules/pkg/index.ts':'export {js} from "./pair";export {ts} from "./style"',
    'node_modules/pkg/pair.js':'export const js="package JS"','node_modules/pkg/pair.ts':'export const js=0',
    'node_modules/pkg/style.css':'body{color:red}','node_modules/pkg/style.ts':'export const ts="package TS"',
  }
  for(const options of [{},{resolveExtensions:['.ts','.js','.css']}]){
    const m=await load(bundle(files,options))
    assert.deepEqual([m.app,m.js,m.ts],['local TS','package JS','package TS'])
  }
  const code=bundle({...files,'node_modules/pkg/index.ts':'export {js} from "./pair.ts";export {ts} from "./style"'})
  assert.equal((await load(code)).js,0)
})
