import {init,parse} from './node_modules/es-module-lexer/dist/lexer.js'
import {transform} from '../rattle/index.mjs'
import {newSession} from './_build/js/release/build/rattlebuild-moon.js'
import {compiler} from './frontend.mjs'
await init()
const build=compiler(parse,newSession,transform)
const $=id=>document.getElementById(id)
const examples={
 ts:await (await fetch('./example.json')).json(),
 jsx:await (await fetch('./card.json')).json()
}
examples.multi={entry:['store.js','admin.js'],files:{
 'store.js':"export const viewCard = () => import('./card')\nexport const help = () => import('./guide')",
 'admin.js':"export * from './card'",
 'card.js':"export * from './price'\nexport const receipt = () => import('./receipt')",
 'price.ts':"export const amount: number = 42",
 'guide.js':"export const title = '购物帮助'",
 'receipt.js':"import { amount } from './price'\nexport const line = 'CNY ' + amount"
}}
const pristine=structuredClone(examples)
let key='ts',selected,result,serial=0
const options=(id,values)=>$(id).replaceChildren(...values.map(([label,value])=>new Option(label,value)))
function reset(){
 serial++;result=null
 $('out').textContent='';$('map').textContent='';$('routes').hidden=true
 $('status').textContent='待构建';$('status').dataset.error='false'
 $('save').disabled=true;$('target').disabled=true;options('target',[['构建后可选','']])
}
function viewOutput(){
 $('out').textContent=result.files.find(f=>f.source===$('target').value).code
}
function viewSource(){
 const src=$('file').value
 $('edit').value=selected.files[src]
 if(result&&result.files.some(f=>f.source===src)){
   $('target').value=src;viewOutput()
 }
}
function sources(){
 $('deps').textContent=Object.entries(selected.files).map(([n,b])=>n+'\n'+b).join('\n\n')
}
function pick(k){
 reset();key=k;selected=examples[k]
 $('mapping').hidden=key!=='jsx'
 if(key==='jsx'){
   $('mode').value=selected.mode??selected.jsx
 }
 options('file',Object.keys(selected.files).map(f=>[f,f]))
 for(const name of Object.keys(examples))$(name).setAttribute('aria-pressed',String(name===k))
 viewSource();sources()
}
function tree(){
 const route=result.routes.find(r=>r.root===$('page').value)
 const bySource=new Map(route.visits.map(v=>[v.source,v]))
 const initial=route.visits.filter(v=>v.depth===0).length
 const other=result.files.length-route.visits.length
 $('explain').textContent='初始 '+initial+' 个，按需 '+(route.visits.length-initial)+' 个，仅其他入口使用 '+other+' 个。箭头 ⇢ 表示动态导入，层数取经过动态导入最少的路径。'
 const nodes=route.visits.map(v=>{
   const row=document.createElement('div');row.className='route'
   const span=(className,text)=>{
     const el=document.createElement('span')
     el.className=className;el.textContent=text;row.append(el)
   }
   span('name',v.source)
   span(v.depth?'tag lazy':'tag',v.depth?'按需 · 第 '+v.depth+' 层':'初始加载')
   const pieces=[]
   for(let n=v;n.parent;){
     const p=bySource.get(n.parent)
     pieces.push(n.source,n.depth>p.depth?' ⇢ ':' → ')
     n=p
   }
   span('path',v.parent?route.root+pieces.reverse().join(''):'当前入口')
   return row
 })
 $('tree').replaceChildren(...nodes)
}
async function run(){
 reset()
 const id=serial,{entry,files}=selected
 $('status').textContent='构建中…'
 try{
   const host=selected.mode==='host'
   const imports=host?{'@/labels':'labels.js'}:selected.imports
   const external=host?['react','react/jsx-runtime']:[]
   const jsx=selected.mode==='classic'?'classic':selected.jsx
   if(imports){
     $('bindings').textContent='精确映射　'+Object.entries(imports).map(([name,file])=>name+' → '+file).join('　·　')
   }
   const r=await build({entry,files:{...files},jsx,imports,external})
   if(id!==serial)return
   result=r
   options('target',r.files.map(f=>[f.name+' · '+f.source,f.source]))
   $('target').disabled=false
   $('target').value=r.files.find(f=>f.source===$('file').value)?.source??r.routes[0].root
   viewOutput()
   options('page',r.routes.map(({root})=>[root,root]))
   $('page').disabled=r.routes.length===1
   tree();$('routes').hidden=false
   $('map').textContent=r.omitted.length?'未引用 · '+r.omitted.join(' · '):''
   const hint=host?(r.external.length?'由宿主提供 '+r.external.join('、')+'。':'未用到宿主模块。'):jsx==='automatic'?'本例用本地模块生成组件树，无需联网。':jsx==='classic'?'运行传统 JSX 输出需要提供 React。':''
   $('status').textContent='已生成 '+r.files.length+' 个模块，跳过 '+r.omitted.length+' 个未引用文件。'+hint
   $('save').disabled=false
 }catch(e){
   if(id!==serial)return
   reset();$('status').dataset.error='true';$('status').textContent='构建失败'
   $('out').textContent=String(e.message)
 }
}
for(const k of Object.keys(examples))$(k).onclick=()=>{pick(k);run()}
$('mode').onchange=()=>{selected.mode=$('mode').value;run()}
$('edit').oninput=()=>{selected.files[$('file').value]=$('edit').value;reset();sources()}
$('edit').onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();run()}}
$('target').onchange=viewOutput
$('file').onchange=viewSource
$('page').onchange=tree
$('restore').onclick=()=>{examples[key]=structuredClone(pristine[key]);pick(key);run()}
$('run').onclick=run
$('save').onclick=()=>{
 if(!result)return
 const link=document.createElement('a')
 const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)+'\n'],{type:'application/json'}))
 link.href=url;link.download='rattlebuild-'+key+'.json';link.click()
 setTimeout(()=>URL.revokeObjectURL(url),5000)
}
pick('ts');await run()
