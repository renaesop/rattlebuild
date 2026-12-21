import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,context,formatMessagesSync} from '../index.mjs'

const options={bundle:true,format:'cjs',outdir:'out',entryPoints:['entry.js'],write:false,minifyWhitespace:true}
function compile(theme,base,extra={}){
  const files={'entry.js':'import css from "./theme.module.css"; export default css',
    'theme.module.css':theme,'base.module.css':base,...extra}
  const {outputFiles}=buildSync({...options,files})
  const module={exports:{}}
  Function('module','exports',outputFiles.find(f=>f.path.endsWith('.js')).text)(module,module.exports)
  return {classes:{...module.exports.default},css:outputFiles.find(f=>f.path.endsWith('.css')).text}
}
test('a composition inserts a complete sheet before its importer and retains source identity of global symbols',()=>{
  const r=compile('.a{composes:b from "./base.module.css";color:red}.c{composes:a;composes:enabled from global}',
    '.b{composes:enabled from global;display:block}')
  assert.deepEqual(r.classes,{a:'enabled base_b theme_a',c:'enabled base_b theme_a enabled theme_c'})
  assert.equal(r.css,'.base_b{display:block}.theme_a{color:red}.theme_c{}')
})
test('a cross-file class cycle contributes each symbol once with the requesting class last',()=>{
  const r=compile('.a{composes:b from "./base.module.css";color:red}',
    '.b{composes:a from "./theme.module.css";display:block}')
  assert.deepEqual(r.classes,{a:'base_b theme_a'})
  assert.equal(r.css,'.base_b{display:block}.theme_a{color:red}')
})
test('diamond composition shares symbols and emits the shared rule only once',()=>{
  const r=compile('.root{composes:left from "./a.module.css";composes:right from "./b.module.css";padding:0}',
    '.shared{border:0}',{
      'a.module.css':'.left{composes:shared from "./base.module.css";display:block}',
      'b.module.css':'.right{composes:shared from "./base.module.css";color:blue}'})
  assert.deepEqual(r.classes,{root:'base_shared a_left b_right theme_root'})
  assert.doesNotMatch(r.css,/composes/)
  assert.equal(r.css.split('.base_shared').length,2)
})
test('a missing composed class does not become an empty export',()=>{
  assert.throws(()=>compile('.a{composes:unknown from "./base.module.css"}','.b{display:block}'),/unknown/)
})
test('grouped selectors, direct references and nested scopes preserve class order',()=>{
  const r=compile('.a,.b{composes:local;:global{composes:flag}composes:x from "./base.module.css"}'+
    '.a :global{composes:extra}.local{margin:0}', '.x{display:grid}')
  assert.deepEqual(r.classes,{
    a:'base_x flag theme_local extra theme_a',
    b:'base_x flag theme_local theme_b',
    local:'theme_local',
  })
})
test('CSS escapes, BOM and preceding edits do not change the target of a composition',()=>{
  const r=compile('\uFEFF:local(.外){composes:enabled from global;composes:b\\61 se __proto__ from url(./b\\61 se.module.css)}',
    '.base{display:block}.__proto__{margin:0}')
  assert.deepEqual(r.classes,{外:'base_base base___proto__ enabled theme_外'})
  assert.doesNotMatch(r.css,/composes/)
})
test('CSS namespace lifting retains __proto__ as an own key',()=>{
  const r=compile('.__proto__{composes:b from "./base.module.css"}','.b{display:block}')
  assert.deepEqual(r.classes,{['__proto__']:'base_b theme___proto__'})
})
test('composition diagnostics use the original class and property locations',()=>{
  const files={'entry.js':'import "./theme.module.css"',
    'theme.module.css':'/* 例 */\n:local(.a){composes:b from "./base.module.css";\n color:red}',
    'base.module.css':'.b{color:blue;color:green}'}
  const input={...options,files}
  const {warnings}=buildSync(input)
  assert.equal(warnings.length,1)
  const [w]=warnings
  assert.equal(w.id,'undefined-composes-from')
  assert.deepEqual(formatMessagesSync([w],{kind:'warning',logStyle:'visualstudio'}),
    ['theme.module.css(2,9): warning ES0040: The value of "color" in the "a" class is undefined\n'])
  assert.equal(w.text,'The value of "color" in the "a" class is undefined')
  assert.deepEqual([w.location,...w.notes.slice(0,2).map(n=>n.location)].map(l=>[l.file,l.line,l.column,l.length]),
    [['theme.module.css',2,8,1],['base.module.css',1,3,5],['theme.module.css',3,1,5]])
  assert.deepEqual(buildSync({...input,logOverride:{'undefined-composes-from':'silent'}}).warnings,[])
  assert.throws(()=>buildSync({...input,logOverride:{'undefined-composes-from':'error'}}),/value of "color"/)
  files['base.module.css']=':global(.b){color:green}'
  assert.throws(()=>buildSync(input),e=>{
    assert.match(e.message,/Cannot use global name "b" with "composes"/)
    assert.equal(e.errors[0].location.column,20)
    assert.equal(e.errors[0].notes[0].location.column,9)
    return true
  })
})
test('a failed plugin rebuild does not leave the previous class graph in the next build',async t=>{
  let style=':local(.b){composes:old}'
  const calls=[]
  const ctx=await context({...options,files:{
    'entry.js':'import theme from "./theme.module.css";console.log(theme)',
    'theme.module.css':'.a{composes:b from "palette"}',
  },plugins:[{name:'palette',setup(b){
    b.onResolve({filter:/^palette$/},args=>{
      calls.push(args.kind)
      return {path:'colors.css',namespace:'theme'}
    })
    b.onLoad({filter:/.*/,namespace:'theme'},()=>({contents:style,loader:'global-css'}))
  }}]})
  t.after(()=>ctx.dispose())
  const code=async()=>(await ctx.rebuild()).outputFiles.find(f=>f.path.endsWith('.js')).text
  assert.match(await code(),/old colors_b theme_a/)
  style='.b{color:red}'
  await assert.rejects(code(),/Cannot use global name "b"/)
  style=':local(.b){composes:new}'
  assert.match(await code(),/new colors_b theme_a/)
  assert.deepEqual(calls,['composes-from','composes-from','composes-from'])
})
