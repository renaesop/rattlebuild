import test from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {build,buildSync,transform,transformSync} from '../index.mjs'

function locate(code,map,token,source) {
  const payload=JSON.parse(map)
  const before=code.slice(0,code.indexOf(token)).split('\n')
  assert.ok(code.includes(token))
  const point=new SourceMap(payload).findEntry(before.length-1,before.at(-1).length)
  const original=source.slice(0,source.indexOf(token)).split('\n')
  assert.ok(payload.sourcesContent.includes(source))
  assert.deepEqual([point.originalLine,point.originalColumn],[original.length-1,original.at(-1).length])
}

test('source maps retain original UTF-16 columns after lowering and local CSS edits',()=>{
  for(const minify of [false,true]) {
    for(const [loader,source,token,extra] of [
      ['jsx','const tree=<p>😀{text}</p>','text',{}],
      ['tsx','const tree: JSX.Element=<div>你<span>{text}</span></div>','text',{jsx:'automatic'}],
      ['local-css','.card {\r\n  color: red;\n}','color',{}],
      ['global-css',':local(.title) { color: red }','color',{}],
      ...['cjs','esm','iife'].map(format=>['json','{"icon": "🌲",\n "amount": 123 }','123',{format}])
    ]) {
      const {code,map}=transformSync(source,{loader,minify,sourcemap:true,...extra})
      locate(code,map,token,source)
    }
  }
})

test('bundled JSON positions survive named, default and attributed imports',()=>{
  const source='{"icon": "🌲",\n "amount": 123 }'
  for(const statement of [
    'import {amount} from "./data.json"; console.log(amount)',
    'import data from "./data.json"; console.log(data.amount)',
    'import data from "./data.json" with {type:"json"}; console.log(data.amount)'
  ]) {
    const files={'data.json':source,'app.js':statement}
    const {outputFiles}=buildSync({files,entryPoints:['app.js'],bundle:true,write:false,sourcemap:true,outfile:'out.js'})
    locate(outputFiles.find(f=>f.path.endsWith('.js')).text,outputFiles.find(f=>f.path.endsWith('.map')).text,'123',source)
  }
})

test('explicit log options filter output without truncating returned warnings',async t=>{
  const log=t.mock.method(console,'error',()=>{})
  const contents='const obj={a:1,a:2,b:3,b:4}'
  const calls=[
    opts=>transform(contents,opts),opts=>transformSync(contents,opts),
    opts=>build({stdin:{contents},write:false,...opts}),opts=>buildSync({stdin:{contents},write:false,...opts}),
  ]
  for(const call of calls) {
    log.mock.resetCalls()
    const result=await call({color:false,logLevel:'warning',logLimit:1,logStyle:'visualstudio'})
    assert.equal(result.warnings.length,2)
    assert.equal(log.mock.callCount(),1)
    assert.match(log.mock.calls[0].arguments[0],/warning ES\d+: Duplicate key/)
    await call({logLevel:'silent'})
    assert.equal(log.mock.callCount(),1)
    for(const option of [{logStyle:'other'},{color:'yes'},{logLimit:-1},{logLevel:'warn'}])
      await assert.rejects(async()=>call(option),/Invalid/)
  }
})

test('a single static top-level await graph stays in one ESM chunk',async()=>{
  const files={'app.js':'import {n} from "./dep";export const value=n+1','dep.js':'export const n=await Promise.resolve(41)'}
  const {outputFiles}=await build({files,entryPoints:['app.js'],outdir:'out',bundle:true,splitting:true,format:'esm',write:false})
  assert.equal(outputFiles.length,1)
  const api=await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))
  assert.equal(api.value,42)
})

test('static cycles widen top-level bindings and retain nested lexical scopes',()=>{
  const files={
    'a.js':'import {b} from "./b"; export class Local{} export let a=1; export const value=[b,a,Local.name]; export function read(){return x;let x=0}',
    'b.js':'import {a,Local} from "./a"; export const b=[typeof a,typeof Local]',
  }
  for(const minify of [true,false]) {
    const {outputFiles}=buildSync({files,entryPoints:['a.js'],bundle:true,format:'cjs',write:false,minify,sourcemap:true,outfile:'out.js'})
    const module={}
    Function('module',outputFiles.find(f=>f.path.endsWith('.js')).text)(module)
    assert.deepEqual(module.exports.value,[['undefined','undefined'],1,'Local'])
    assert.throws(module.exports.read,ReferenceError)
  }
})

test('TSX and CSS Modules in one bundle map to the two authored files',()=>{
  const files={
    'app.tsx':'import styles from "./test.module.css"; export const view=<a className={styles.label}>{title}</a>',
    'test.module.css':'.label {\n color: red;\n}',
  }
  for(const minify of [false,true]) {
    const {outputFiles}=buildSync({files,entryPoints:['app.tsx'],bundle:true,write:false,sourcemap:true,outdir:'out',minify,format:'cjs'})
    for(const [ext,key,source] of [['js','title',files['app.tsx']],['css','color',files['test.module.css']]]) {
      const out=outputFiles.find(f=>f.path.endsWith('.'+ext))
      locate(out.text,outputFiles.find(f=>f.path===out.path+'.map').text,key,source)
    }
  }
})
