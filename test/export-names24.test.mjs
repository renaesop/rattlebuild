import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const run=code=>{
  const m={exports:{}}
  Function('module','exports',code)(m,m.exports)
  return m.exports
}
function emit(files,opts={}){
  return buildSync({files,entryPoints:['app.js'],format:'cjs',write:false,...opts}).outputFiles[0].text
}
const load=text=>import('data:text/javascript,'+encodeURIComponent(text))

for(const bundle of [true,undefined])for(const minify of [false,true]){
  test('string import names are distinct from namespace records, bundle='+bundle+' minify='+minify,()=>{
    const files={
      'lib.js':String.raw`const n=27;export {n as "*", n as "", n as "\x00", n as "\uD800\uDC00",n as "🧩"}`,
      'app.js':String.raw`import * as ns from "./lib";import {"*" as star,"" as empty,"\0" as nul,"𐀀" as plane,"🧩" as emoji} from "./lib";export const values=[star, empty, nul, plane, emoji, ns["*"], ns[""]]`,
    }
    assert.deepEqual(run(emit(files,{bundle,minify})).values,[27,27,27,27,27,27,27])
    assert.throws(()=>emit({...files,'lib.js':'export const n=5'},{bundle,minify}),/Missing export \*/)
  })
}

test('arbitrary names survive metadata, star re-exports and direct ESM emission',async()=>{
  const source=String.raw`let a=7; export {a as "", a as "A B", a as "A\nI \"fake\"", a as "\";throw 1;//", a as "__proto__", a as "\u2028", a as "\u00a0", a as "*"}`
  for(const files of [
    {'app.js':source},
    {'lib.js':source,'app.js':'export * from "./lib"'},
  ]){
    const result=buildSync({files,entryPoints:['app.js'],format:'esm',metafile:true,write:false,bundle:true})
    const mod=await load(result.outputFiles[0].text)
    const expected=['','A B','A\nI "fake"','";throw 1;//','__proto__','\u2028','\u00a0','*'].sort()
    assert.deepEqual(Object.keys(mod).sort(),expected)
    for(const key of expected) assert.equal(mod[key],7)
    assert.deepEqual(Object.values(result.metafile.outputs)[0].exports,expected)
  }
})

test('cyclic re-export of one name and a namespace with an empty name',()=>{
  const lib=run(emit({'app.js':'export let n=9; export {n as " "} from "./app"; export * as "" from "./app"'},{bundle:true}))
  assert.equal(lib[' '],9)
  assert.equal(lib[''],lib)
  assert.equal(lib[''].n,9)
})

test('CommonJS conversion keeps opaque aliases distinct across both directions',()=>{
  const input=String.raw`import {"*" as x, "a b" as y} from "pkg";export {x as "one two",y as "quoted\"key"}; export {"*" as ""} from "pkg";export * as "all values" from "pkg";export function read(){return [x,y]}`
  const dep={'*':4,'a b':9},m={exports:{}}
  const {code}=transformSync(input,{format:'cjs'})
  Function('module','require',code)(m,id=>{assert.equal(id,'pkg');return dep})
  assert.equal(m.exports['one two'],4)
  assert.equal(m.exports['quoted"key'],9)
  assert.equal(m.exports[''],4)
  assert.equal(m.exports['all values'].default,dep)
  assert.equal(m.exports['all values']['a b'],9)
  dep['*']=42
  assert.deepEqual(m.exports.read(),[42,9])
})

test('unpaired surrogates and collisions after decoding still reject',()=>{
  assert.throws(()=>emit({'app.js':String.raw`export {x as "\uD800"};let x=0`},{bundle:true}),/unpaired Unicode surrogate/)
  assert.throws(()=>emit({'app.js':String.raw`let x=0;export {x as "z",x as "\u007a"}`},{bundle:true}),/Duplicate export|Multiple exports/)
  assert.throws(()=>emit({'app.js':String.raw`import {"x" as "data"} from "./lib"`,'lib.js':'export let x=0'},{bundle:true}),/identifier/)
})
