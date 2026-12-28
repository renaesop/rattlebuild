// Run from moonbit after "moon build --target js --release".
// Timed calls include project JSON decoding, transforms, linking and encoding.
// No file I/O, generated ESM execution, input construction or Node startup.
import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const lib=new URL('../_build/js/release/build/syntax/syntax.js',import.meta.url)
assert.doesNotMatch(readFileSync(lib,'utf8'),/WebAssembly|rattlebuild\.wasm/)
Object.defineProperty(globalThis,'WebAssembly',{value:undefined,configurable:true})
const {compileProject,createCompiler}=await import(lib)

const hash=createHash('sha256')
function board(count, tick, all=false) {
  const files={'view.js':'export function h(tag, props, ...children) { return {tag, props, children}; }'}
  const imports=[], names=[]
  for(let i=0;i<count;i++){
    const name='fare'+i
    const amount=(all||i===0)?tick:100+i
    const path='cards/'+name+'.tsx'
    files[path]=[
      'import { h } from "../view";',
      'interface Ride { price?: number | null; line: string }',
      'const ride: Ride = { price: '+amount+', line: "渡口 '+i+'" };',
      'const label = (n: number): string => (n / 100).toFixed(2);',
      'export const '+name+' = <article data-trip="'+i+'"><b>{ride.line}</b><span>&#165;{label(ride.price ?? 0)}</span></article>;'
    ].join('\n')
    imports.push('import { '+name+' } from "./cards/'+name+'";')
    names.push(name)
  }
  files['board.ts']=imports.join('\n')+'\nexport default ['+names.join(', ')+'];'
  return JSON.stringify({entry:'board.ts',files})
}
async function verifyESM(output,count,tick,all){
  const {entry,files}=JSON.parse(output)
  assert.equal(files.length,count+2)
  const dir=mkdtempSync(join(tmpdir(),'mb-fares-'))
  try {
    for(const mod of files){
      assert.match(mod.name,/^m\d+\.mjs$/)
      writeFileSync(join(dir,mod.name),mod.code)
    }
    const cards=(await import(pathToFileURL(join(dir,entry)))).default
    assert.equal(cards.length,count)
    for(const [i,card] of cards.entries()){
      assert.equal(card.tag,'article')
      assert.equal(card.children[0].children[0],'渡口 '+i)
      assert.equal(card.children[1].children.join(''),'¥'+(((all||i===0)?tick:100+i)/100).toFixed(2))
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
}

const stats=xs=>{
  const a=xs.toSorted((x,y)=>x-y)
  const p=n=>a[Math.ceil(n*a.length)-1]
  return {medianMs:p(.50),p95Ms:p(.95)}
}
const measured=(fn,raw,xs)=>{
  const start=performance.now()
  const text=fn(raw)
  xs.push(performance.now()-start)
  return text
}
async function trial(count,mode,n){
  const all=mode==='allCards'
  const tick=i=>mode==='unchanged'?1000:1000+i
  const editor=createCompiler()
  const inputs=Array.from({length:n+12},(_,i)=>board(count,tick(i),all))
  const full=[],edit=[]
  let last
  for(const [i,raw] of inputs.entries()){
    if(i<12){
      assert.equal(editor(raw),compileProject(raw))
      continue
    }
    let expected
    if(i%2===0){
      last=measured(editor,raw,edit)
      expected=measured(compileProject,raw,full)
    }else{
      expected=measured(compileProject,raw,full)
      last=measured(editor,raw,edit)
    }
    assert.equal(last,expected)
    assert.ok(!JSON.parse(last).error)
    hash.update(last)
  }
  await verifyESM(last,count,tick(inputs.length-1),all)
  const rebuild=stats(full),session=stats(edit)
  return {files:count+2,mode,pairs:n,rebuild,session,ratio:rebuild.medianMs/session.medianMs}
}

const results=[]
for(const size of [1,63]){
  for(const mode of ['one','allCards','unchanged'])results.push(await trial(size,mode,100))
}
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
  wasmAvailable:!!globalThis.WebAssembly,executedProjects:results.length,
  checkedPairs:results.reduce((n,x)=>n+x.pairs,0),digest:hash.digest('hex'),results},null,2))
