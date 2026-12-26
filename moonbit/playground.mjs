import {init,parse} from './node_modules/es-module-lexer/dist/lexer.asm.js'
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
function targetFor(build,src){
 return (build.files.find(f=>f.source===src)??build.files.find(f=>f.source===src+'?raw'))?.source
}
function viewSource(){
 const src=$('file').value
 $('edit').value=selected.files[src]
 const target=result&&targetFor(result,src)
 if(target){
   $('target').value=target;viewOutput()
 }
}
function sources(){
 $('deps').textContent=Object.entries(selected.files).map(([n,b])=>n+'\n'+b).join('\n\n')
}
function pick(k){
 reset();key=k;selected=examples[k]
 $('local-error').textContent=''
 $('entry-choice').hidden=k!=='local'
 if(k==='local'){
   const paths=Object.keys(selected.files).filter(f=>!f.endsWith('.css'))
   options('local-root',paths.map(f=>[f,f]))
   $('local-root').value=selected.entry
 }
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
   const host=key==='local'||selected.mode==='host'
   const imports=key==='local'?{}:host?{'@/labels':'labels.js'}:selected.imports
   const external=key==='local'?['react','react/jsx-runtime','react-dom','react-dom/client']:host?['react','react/jsx-runtime']:[]
   const jsx=selected.mode==='classic'?'classic':selected.jsx
   if(imports){
     $('bindings').textContent='精确映射　'+Object.entries(imports).map(([name,file])=>name+' → '+file).join('　·　')
   }
   const r=await build({entry,files:{...files},jsx,imports,external,packages:selected.packages})
   if(id!==serial)return
   result=r
   options('target',r.files.map(f=>[f.name+' · '+f.source,f.source]))
   $('target').disabled=false
   $('target').value=targetFor(r,$('file').value)??r.routes[0].root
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
// File.text is not used for decoding. A bad UTF-8 file must not replace
// the current editor selection with a lossy or partial file set.
// A folder grants access to many unrelated files. Inspect names before
// reading. Only take the source tree and root dependency *names*.
function folderEntries(items){
 const result=[]
 const excluded=new Set(['node_modules','dist','build','_build','coverage','vendor'])
 let root
 for(const file of items){
  const parts=file.webkitRelativePath.split('/')
  const folder=parts.shift()
  if(!folder||!parts.length||folder==='.'||folder==='..'||(root&&folder!==root))
   throw Error('请选择一个项目文件夹。')
  root=folder
  if(parts.some(s=>s==='.'||s==='..'||!s||s.includes('\\')))throw Error('目录路径无效。')
  if(parts.some(s=>s.startsWith('.'))||parts.slice(0,-1).some(s=>excluded.has(s)))continue
  const name=parts.join('/')
  if(name!=='package.json'&&!/\.(mjs|js|ts|tsx|jsx|css)$/.test(name))continue
  if(!parts.every(s=>/^[a-zA-Z0-9_.-]+$/.test(s)))throw Error('目录和源文件请使用英文、数字、点、下划线或短横线。')
  result.push([name,file])
  if(result.length>128)throw Error('一次最多选择 128 个文件。')
 }
 return result.sort(([a],[b])=>a<b?-1:a>b?1:0)
}
function packageRoots(text){
 let pkg
 try{pkg=JSON.parse(text)}catch{throw Error('无法解析根目录的 package.json。')}
 const dict=x=>x&&typeof x==='object'&&!Array.isArray(x)
 if(!dict(pkg))throw Error('package.json 应为对象。')
 const names=new Set()
 for(const k of ['dependencies','peerDependencies']){
  if(!(k in pkg))continue
  if(!dict(pkg[k]))throw Error('请检查 package.json 中的 '+k+'。')
  for(const name of Object.keys(pkg[k])){
   if(!/^(?:@[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name))throw Error('请检查 package.json 中的依赖名称。')
   names.add(name)
  }
 }
 return [...names].sort()
}
$('open-local').onclick=()=>$('local-files').click()
$('open-folder').hidden= !('webkitdirectory' in $('folder-files'))
$('open-folder').onclick=()=>$('folder-files').click()
$('local-files').onchange=$('folder-files').onchange=async event=>{
 const folder=event.target.id==='folder-files'
 const items=Array.from(event.target.files)
 event.target.value=''
 if(!items.length)return
 const initial=serial
 $('local-error').textContent=''
 $('open-folder').disabled=$('open-local').disabled=true
 try{
  const entries=folder?folderEntries(items):items.map(f=>[f.name,f])
  if(entries.length>128||entries.reduce((sum,[,f])=>sum+f.size,0)>2*1024*1024)
    throw Error('一次最多选择 128 个文件，共 2 MiB。')
  const files=Object.create(null)
  const names=new Set()
  let packages=[]
  for(const [name,file] of entries){
    if(!folder&&!/^[a-zA-Z0-9_.-]+\.(mjs|js|ts|tsx|jsx|css)$/.test(name))
      throw Error('请使用英文字母、数字、点、下划线或短横线命名的源文件。')
    if(names.has(name))throw Error('同名文件无法区分：'+name)
    names.add(name)
    if(file.size>256*1024)throw Error(name+' 超过单文件 256 KiB 限制。')
    const content=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    if(folder&&name==='package.json')packages=packageRoots(content)
    else files[name]=content
  }
  const scripts=Object.keys(files).filter(f=>!f.endsWith('.css'))
  if(!scripts.length)throw Error('还需选择至少一个脚本文件作为入口。')
  const priority=['main','index','App','src/main','src/index','src/App']
  const entry=priority.map(n=>scripts.find(f=>f.replace(/\.[^.]+$/,'')===n)).find(Boolean)??scripts[0]
  if(initial!==serial)return
  examples.local={entry,files,jsx:'automatic',packages}
  pristine.local=structuredClone(examples.local)
  $('local').hidden=false
  pick('local')
  $('file').value=entry;viewSource()
  await run()
 }catch(e){
  if(initial===serial)$('local-error').textContent=e.message
 }finally{
  $('open-folder').disabled=$('open-local').disabled=false
 }
}

$('local-root').onchange=()=>{
 if(key!=='local')return
 selected.entry=$('local-root').value
 $('file').value=selected.entry
 viewSource();run()
}
$('local').onclick=()=>{pick('local');run()}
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
