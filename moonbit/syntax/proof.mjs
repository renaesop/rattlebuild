// Run after moon build --target js,native --release. No npm install.
// Only the checked-in cases below are executed. No user-provided source.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'

const url = rel => new URL(rel, import.meta.url)
const lib = url('../_build/js/release/build/syntax/syntax.js')
const exe = fileURLToPath(url('../_build/native/release/build/cmd/compile/compile.exe'))
const sha = s => createHash('sha256').update(s).digest('hex')
const sample = JSON.parse(readFileSync(url('tickets.json')))
const compiler = readFileSync(lib, 'utf8')
assert.doesNotMatch(compiler, /WebAssembly|rattlebuild\.wasm|\bes-module-lexer\b/)
const wasm = globalThis.WebAssembly
let count = 0
const outcomes = [], pairs = []
const root = mkdtempSync(join(tmpdir(), 'moon-syntax-'))
try {
  Object.defineProperty(globalThis, 'WebAssembly', {value:undefined, configurable:true})
  const {compileProject} = await import(lib)
  function both(project, bad=false) {
    const raw = JSON.stringify(project)
    const result = spawnSync(exe, [raw], {encoding:'utf8',timeout:10000})
    assert.equal(result.status, bad?1:0, result.stderr + result.stdout.slice(0,160))
    const native = JSON.parse(result.stdout)
    const js = JSON.parse(compileProject(raw))
    assert.deepEqual(js,native)
    assert.equal(typeof js.error === 'string',bad)
    if (bad) assert(!js.files)
    pairs.push(sha(JSON.stringify(js)))
    return js
  }
  async function load(out) {
    const folder = mkdtempSync(join(root, 'run-'))
    for (const f of out.files) {
      assert.match(f.name,/^m\d+\.mjs$/)
      writeFileSync(join(folder, f.name), f.code)
    }
    count++
    return import(pathToFileURL(join(folder,out.entry)))
  }
  for (const [value,amount,kind] of [['null','45.00','家庭票'],['0','36.00','标准票'],['650','42.50','家庭票']]) {
    const project = structuredClone(sample)
    project.files['prices.ts'] = project.files['prices.ts'].replace('child: null','child: '+value)
    const built = both(project)
    for(const f of built.files) assert.doesNotMatch(f.code,/\?\?|: number|interface Trip|<article/)
    const card = (await load(built)).default
    assert.deepEqual(card,{tag:'article',props:{title:'大人 & 儿童','data-trip':'H17'},children:[
      {tag:'small',props:null,children:['渡口 07 · ','夜航']},
      {tag:'ticket-parts',props:null,children:[
        {tag:'strong',props:null,children:['¥',amount]},
        {tag:'span',props:null,children:[kind]}
      ]}
    ]})
    outcomes.push({value,amount,kind})
  }
  const one = (src,entry='in.js')=>({entry,files:{[entry]:src}})
  const f = await load(both(one('export function choose(first, __rb0) { return first() ?? __rb0(); }')))
  for (const v of [null,undefined,false,0,'',NaN,3]) {
    let calls = 0, fallback = 0
    assert.equal(f.choose(()=>{calls++;return v},()=>{fallback++;return 12}),v??12)
    assert.equal(calls,1)
    assert.equal(fallback,Number(v==null))
  }
  // Independent reference is the JS engine, using *untransformed* expressions.
  const terms = ['a','b','c','(a ?? b)','(a ? b : c)','(a + b * c)','(a < b ? c : a)','(b && c)']
  let cases = 0
  const values = [undefined,null,-1,0,2,4,false,'7']
  for (const op of ['??','+','*','>=','===','||']) {
    const expressions = terms.flatMap(x=>terms.map(y=>x+' '+op+' '+y))
    const body = '['+expressions.join(', ')+']'
    const reference = Function('a','b','c','return '+body)
    const compiled = await load(both(one('export const run = (a: number, b: number, c: number) => '+body+';','test.ts')))
    for(const a of values) for(const b of values) for(const c of values) {
      assert.deepEqual(compiled.run(a,b,c),reference(a,b,c))
      cases+=expressions.length
    }
  }
  const invalid = [
    one('export default a ?? b && c;'),
    one('export default <b>x</i>;','broken.tsx'),
    one('export default <p>bad','bad.jsx'),
    one('export default {x: 1;'),
    one('export function f(){return\n 1;}'),
    one('import {x} from "./missing";'),
    one('export const x: number = 1;'),
    one('const n: = 2;','bad.ts'),
    one('export default ' + '('.repeat(200) +'5'+ ')'.repeat(200)+';'),
  ]
  for(const bad of invalid) both(bad,true)
  const input=JSON.stringify(sample)
  const expected=compileProject(input)
  const times=[]
  for(let i=0;i<125;i++){
    const start=performance.now()
    const actual=compileProject(input)
    const end=performance.now()
    assert.equal(actual,expected)
    if(i>=25)times.push(end-start)
  }
  times.sort((a,b)=>a-b)
  console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
    wasmAvailable:typeof WebAssembly !== 'undefined',compilerSHA256:sha(compiler),nativeSHA256:sha(readFileSync(exe)),
    equalNativeAndJs:pairs.length,outputDigest:sha(pairs.join('\n')),projectsExecuted:count,
    rejectCases:invalid.length,sideEffectCases:7,comparisons:cases,outcomes,
    threeFileWarmBuildMs:{samples:times.length,median:(times[49]+times[50])/2,p95:times[94]}},null,2))
} finally {
  Object.defineProperty(globalThis,'WebAssembly',{value:wasm,configurable:true,writable:true})
  rmSync(root,{recursive:true,force:true})
}
