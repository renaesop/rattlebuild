import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function build(files,extra={}) {
  const r=buildSync({files,entryPoints:['app.js'],bundle:true,write:false,format:'esm',outdir:'dist',
    loader:{'.css':'local-css'},...extra})
  assert.deepEqual(r.warnings,[])
  return Object.fromEntries(r.outputFiles.map(f=>[f.path.slice(6),f.text]))
}
async function run(text) {
  return import('data:text/javascript,'+encodeURIComponent(text))
}

test('sibling CSS modules disambiguate the symbol and leave unrelated selectors unchanged',async()=>{
  const result=build({
    'app.js':'import * as left from "./x/card.css"; import * as right from "./y/card.css"; export const pair=[left.title,right.title,left.default.cover,right.default.body]',
    'x/card.css':'.title{color:red}.cover{margin:0}',
    'y/card.css':'.title{color:blue}.body{content:"card_title"}'
  })
  assert.deepEqual((await run(result['app.js'])).pair,['card_title','card_title2','card_cover','card_body'])
  assert.match(result['app.css'],/\.card_title2 \{\n  color: blue;/)
  assert.match(result['app.css'],/\.card_body \{\n  content: "card_title";/)
  assert.doesNotMatch(result['app.js'],/__rb_styles|\.failed\)/)
})

test('global names across files are reserved before local allocation in either import order',async()=>{
  for(const first of [true,false]){
    const use='import {btn} from "./ui.css";',global='import "./base.css";'
    const result=build({'app.js':(first?use+global:global+use)+'export let key=btn',
      'base.css':':global(.ui_btn),:global(#ui_btn2){color:red}', 'ui.css':'.btn{color:blue}'})
    assert.equal((await run(result['app.js'])).key,'ui_btn3')
    assert.match(result['app.css'],/\.ui_btn3 \{/)
  }
})

test('minified module names stay synchronized with animation names, composed classes and asset rewrites',async()=>{
  const result=build({
    'app.js':'import styles, {spin,tab} from "./ui.css";export const values=[tab,styles.tab,spin,styles.spin]',
    'ui.css':'.tab{composes:common from "./base.css";animation:spin 1s;content:"ui_tab";background:url("./icon.svg#x")}@keyframes spin{to{opacity:1}}',
    'base.css':'.common{margin:0}', 'icon.svg':'x'
  },{minifyIdentifiers:true,loader:{'.css':'local-css','.svg':'base64'}})
  const [one,two,spin,animated]=(await run(result['app.js'])).values
  assert.equal(one,two)
  assert.equal(spin,animated)
  assert.match(one,/^[a-zA-Z_] [a-zA-Z_]$/)
  const [tab,common]=one.split(' ')
  assert.equal(new Set([tab,common,spin]).size,3)
  const text=result['app.css']
  assert.ok(text.includes('.'+common+' {')&&text.includes('.'+tab+' {'))
  assert.ok(text.includes('@keyframes '+spin+' {')&&text.includes('animation: '+spin+' 1s;'))
  assert.match(text,/content: "ui_tab"/)
  assert.match(text,/data:image\/svg\+xml;base64,eA==#x/)
})

test('local identifier minification skips global selectors from ordinary CSS',async()=>{
  const alphabet='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'
  const result=build({
    'app.js':'import "./globals.css";import {item} from "./x.module.css";export const name=item',
    'globals.css':[...alphabet].map(x=>'.'+x).join(',')+'{color:red}',
    'x.module.css':'.item{color:blue}'
  },{minifyIdentifiers:true,loader:{'.module.css':'local-css','.css':'css'}})
  const {name}=await run(result['app.js'])
  assert.match(name,/^[a-zA-Z_][a-zA-Z0-9_]$/)
  assert.ok(result['app.css'].includes('.'+name+' {'))
})

test('CSS import names cannot capture a shorthand, a shadowing parameter or a free read',async()=>{
  const result=build({
    'app.js':'import {tag as style} from "./ui.css";const tag=1;export function inspect(tag){return [tag,{style},style]}export const n=tag',
    'ui.css':'.tag{color:red}'
  })
  const m=await run(result['app.js'])
  assert.equal(m.n,1)
  assert.deepEqual(m.inspect(2),[2,{style:'ui_tag'},'ui_tag'])
})

test('named CSS values survive changes to the default object and a re-export',async()=>{
  for(const metafile of [false,true]){
    const result=build({
      'app.js':'import styles,{title} from "./barrel.js";styles.title="new";export const pair=[title,styles.title];export {title}',
      'barrel.js':'export {default,title} from "./card.css"',
      'card.css':'.title{color:red}'
    },{metafile})
    const m=await run(result['app.js'])
    assert.deepEqual(m.pair,['card_title','new'])
    assert.equal(m.title,'card_title')
  }
})

test('a namespace member chain keeps the receiver and a direct call sees the namespace',async()=>{
  const result=build({
    'app.js':'import * as ns from "./dep.js";export const pair=[ns.default.get(),ns.direct()]',
    'dep.js':'export const value=12;export function direct(){return this.value};export default {value:30,get(){return this.value}}'
  })
  assert.deepEqual((await run(result['app.js'])).pair,[30,12])
})

test('CSS module names are available directly and through explicit exports, but not through export star',async()=>{
  const files={
    'app.js':'import * as styles from "./barrel.js";export const keys=Object.keys(styles)',
    'barrel.js':'export {default} from "./card.css";export * from "./card.css"',
    'card.css':'.title{color:red}'
  }
  const result=build(files)
  assert.deepEqual((await run(result['app.js'])).keys,['default'])
  assert.match(result['app.css'],/\.card_title \{/)
  assert.throws(()=>build({...files,'app.js':'import {title} from "./barrel.js";console.log(title)'}),
    /Missing export title in .*barrel\.js/)
  const direct=build({...files,'app.js':'import * as styles from "./card.css";export const keys=Object.keys(styles).sort()'})
  assert.deepEqual((await run(direct['app.js'])).keys,['default','title'])
})
