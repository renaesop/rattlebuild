import {test} from 'node:test'
import assert from 'node:assert/strict'
import {get} from 'node:http'
import * as api from '../index.mjs'

test('virtual paths use lexical components independent of the host cwd',()=>{
  const rel=api.relativePath
  assert.equal(rel('/work//lib/../src','/work/src/./mod.js'),'mod.js')
  assert.equal(rel('abc/../src','src'),'.')
  assert.equal(rel('/work','work'),undefined)
  assert.equal(rel('work','/work'),undefined)
  assert.equal(rel('../src','../out/file'),'../out/file')
  assert.equal(rel('/a','/A'),'../A')
  assert.equal(rel('/a/b','/a'),'..')
  assert.equal(rel('/','/a'),'a')
})

test('Windows virtual drives inherit the configured volume, not the host volume',()=>{
  const rel=(a,b)=>api.relativePath(a,b,true,'Q:\\src')
  assert.equal(rel('q:\\lib','\\lib'),'.')
  assert.equal(rel('Q:\\A','q:\\a'),'..\\a')
  assert.equal(rel('Q:\\one\\.\\two','q:\\one/other'),'..\\other')
  assert.equal(rel('x:\\lib','\\lib'),undefined)
  assert.equal(rel('\\lib','lib'),undefined)
  assert.equal(rel('..\\src','..\\src\\value'),'value')
})

test('strip removes exactly one directory boundary and preserves raw suffixes',()=>{
  const strip=api.stripDirPrefix
  assert.equal(strip('/foo','','/'),'/foo')
  assert.equal(strip('/foo','/','/'),'foo')
  assert.equal(strip('/foo','/foo','/'),'')
  assert.equal(strip('/foo//src','/foo','/'),'/src')
  assert.equal(strip('/foobar','/foo','/'),undefined)
  assert.equal(strip('Q:\\a/b','Q:\\a','\\/'),'b')
  assert.equal(strip('Q:/a/b','Q:\\a','\\/'),undefined)
  assert.equal(strip('Q:\\a\\b','q:\\a','\\/'),undefined)
  assert.equal(strip('Q:\\a\\b','Q:\\a','/'),undefined)
})

test('an in-memory output directory lists only descendants of the requested component',async t=>{
  const ctx=await api.context({files:{'a.js':'export default 1','b.js':'export default 2'},
    entryPoints:{'app/first':'a.js','app-sibling/second':'b.js'},outdir:'/',write:false})
  t.after(()=>ctx.dispose())
  const {port}=await ctx.serve({port:0})
  const html=await new Promise((resolve,reject)=>{
    get({host:'127.0.0.1',port,path:'/app/'},res=>{
      let body=''
      res.setEncoding('utf8')
      res.on('data',x=>body+=x)
      res.on('end',()=>resolve(body))
      res.on('error',reject)
    }).on('error',reject)
  })
  assert.match(html,/href="\/app\/first\.js"/)
  assert.doesNotMatch(html,/second|sibling/)
})
