import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(entry,styles){
 const result=buildSync({entryPoints:['a.css'],bundle:true,write:false,minifyWhitespace:true,preserveCSSSemantics:true,
  files:{'a.css':entry,...styles}})
 return result.outputFiles[0].text
}
const remote='@import "https://cdn.example/base.css";'

test('conditional layer order precedes external import without illegal nested imports',()=>{
 const text=bundle('@import "./b.css" supports(display:grid);p{color:red}',{'b.css':'@layer a;'+remote})
 assert.equal(text,'@import"data:text/css;base64,QGxheWVyIGE7"supports(display:grid);@import"https://cdn.example/base.css"supports(display:grid);p{color:red}')
})

test('conditional layer prefixes preserve Unicode, nested conditions and source order',()=>{
 const text=bundle('@import "./b.css" screen;@import "./b.css" print;',{'b.css':'@layer 蓝, red;'+remote})
 const urls=[...text.matchAll(/@import"([^"]+)"(screen|print);/g)]
 assert.equal(urls.length,4)
 assert.deepEqual(urls.map(x=>x[2]),['screen','screen','print','print'])
 for(const [,url] of [urls[0],urls[2]]){
   assert.match(url,/^data:text\/css;base64,/)
   assert.equal(Buffer.from(url.split(',')[1],'base64').toString(),'@layer 蓝, red;')
 }
 assert.equal(urls[1][1],'https://cdn.example/base.css')
 assert.equal(urls[3][1],'https://cdn.example/base.css')
 const nested=bundle('@import "./b.css" screen;',{'b.css':'@import "./c.css" print;','c.css':'@layer a;'+remote})
 const children=[...nested.matchAll(/@import"data:text\/css;base64,([^"]+)"screen;/g)].map(x=>Buffer.from(x[1],'base64').toString())
 assert.deepEqual(children,['@import "data:text/css;base64,QGxheWVyIGE7" print;','@import "https://cdn.example/base.css" print;'])
})

test('unconditional order stays inline, and anonymous groups must retain one layer identity',()=>{
 assert.equal(bundle('@import "./b.css";',{'b.css':'@layer a;'+remote}),'@layer a;@import"https://cdn.example/base.css";')
 assert.throws(()=>bundle('@import "./b.css" layer print;',{'b.css':'@layer a;'+remote+'p{color:red}'}),/anonymous layer/)
})
