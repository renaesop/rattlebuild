// These are fixed, reviewed fixtures. Never execute playground downloads here.
import assert from 'node:assert/strict'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import card from '../card.json' with {type:'json'}
import {build,context,emit} from '../build.mjs'

const sandbox = await mkdtemp(fileURLToPath(new URL('./trial-',import.meta.url)))
const compile = context()
const observations=[]
async function render(name,input,props,expected,dependencies) {
  const output=await compile(input)
  assert.deepEqual(output,await build(input))
  assert.deepEqual(output.external,dependencies)
  const dir=join(sandbox,name)
  const {entry}=await emit(output,dir)
  const mod=await import(pathToFileURL(join(dir,entry)))
  const Component=mod.Status??(await mod.open()).Status
  const html=renderToStaticMarkup(React.createElement(Component,props))
  assert.equal(html,expected)
  observations.push({name,dependencies,html})
}
try {
  assert.equal(globalThis.React,undefined)
  const imports={'@/labels':'labels.js'}
  const external=['react','react/jsx-runtime']
  const base={...card,imports,external}
  const expected='<section class="card"><b>待处理</b><span>7</span></section>'
  await render('automatic',base,{count:7},expected,['react/jsx-runtime'])
  await render('update-label',{...base,files:{...base.files,'labels.js':"export const label='A & B'"}},
    {count:'<7>'},'<section class="card"><b>A &amp; B</b><span>&lt;7&gt;</span></section>',['react/jsx-runtime'])
  await render('classic',{...base,jsx:'classic',files:{...base.files,
    'Status.jsx':"import React from 'react'\n"+base.files['Status.jsx']
  }},{count:7},expected,['react'])
  await render('lazy-tsx',{entry:'app.js',jsx:'automatic',external,imports,files:{
    'app.js':"export const open=()=>import('./Status')",
    'Status.tsx':"import {label} from '@/labels'; export function Status({count}:{count:number}){return <><b>{label}</b><span>{count}</span></>}",
    'labels.js':card.files['labels.js']
  }},{count:13},'<b>待处理</b><span>13</span>',['react/jsx-runtime'])
  assert.equal(globalThis.React,undefined)
  console.log(JSON.stringify({node:process.version,react:React.version,observations},null,2))
} finally {
  await rm(sandbox,{recursive:true,force:true})
}
