import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync,transformSync} from '../index.mjs'

const opts={bundle:true,write:false,format:'cjs'}
function compile(source,options={}) {
  return buildSync({...opts,entryPoints:['entry.js'],files:{'entry.js':source},...options}).outputFiles[0].text
}
function execute(code) {
  const m={exports:{}}
  Function('module','exports',code)(m,m.exports)
  return m.exports
}

test('an empty try skips catch dependencies including parameter defaults and keeps finally',()=>{
  const src=`
    const log=[];
    function run(){
      try { /* empty */ } catch ({x=require('./missing-default')}) {
        var old=require('./missing-init')
        require('./missing')
        import('./missing-dynamic')
      } finally { log.push('finally') }
      return old
    }
    module.exports=[run(),log]
  `
  for(const minify of [false,true]) for(const treeShaking of [false,true]){
    const code=compile(src,{minify,treeShaking})
    assert.doesNotMatch(code,/missing/)
    assert.deepEqual(execute(code),[undefined,['finally']])
  }
})

test('only reachable require and import calls reach plugins and the metafile',async()=>{
  const contents=`
    try {}catch{require("unused");module.require("unused2");require.resolve("unused3")}
    if (false) require('no')
    else require('yes')
    if (true) { try { throw 1 } catch { require('catch') } } else { require('never') }
    false && require('skip1')
    true || require('skip2')
    0 ?? require('skip3')
    const x = false ? import('bad') : require('value')
    const y = true ? require('other') : import('bad2')
    try {}catch{import('never')}finally{require('done')}
    module.exports=x+y
  `
  for(const minify of [false,true]){
    const seen=[]
    const result=await build({...opts,minify,metafile:true,stdin:{contents,resolveDir:'/virtual'},
      plugins:[{name:'counts',setup(api){
        api.onResolve({filter:/.*/},args=>{
          seen.push([args.path,args.kind])
          return {path:args.path,namespace:'fixture'}
        })
        api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'module.exports=21'}))
      }}]})
    assert.deepEqual(seen,[['yes','require-call'],['catch','require-call'],['value','require-call'],['other','require-call'],['done','require-call']])
    assert.doesNotMatch(JSON.stringify(result.metafile),/unused|never|skip|bad/)
    assert.equal(execute(result.outputFiles[0].text),42)
  }
})

test('unreachable imports stay out of split chunks and never need a loader',async()=>{
  const result=await build({...opts,format:'esm',splitting:true,outdir:'out',metafile:true,
    entryPoints:['entry.js'],files:{'entry.js':'try{}catch{import("./missing")} export const a=false?import("./bad"):42','bad.js':'invalid file'}})
  assert.equal(result.outputFiles.length,1)
  assert.deepEqual(Object.keys(result.metafile.inputs),['entry.js'])
  const mod=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
  assert.equal(mod.a,42)
})

test('constant branches still validate syntax and keep reachable resolution errors',()=>{
  for(const s of ['try{throw 1}catch{require("./bad")}','try{}catch{}finally{require("./bad")}',
    'if(flag)require("./bad")','false||require("./bad")','true&&require("./bad")',
    'null??require("./bad")','0?42:require("./bad")','1?require("./bad"):42',
    'const undefined=false;undefined||require("./bad")',
    'try{try{}finally{throw 1}}catch{require("./bad")}']){
    assert.throws(()=>compile(s),/Could not resolve/,s)
  }
  assert.throws(()=>compile('try{}catch{const bad=;}'),/Expected|Unexpected|Invalid/)
})

test('nested dead branches cannot suppress a live sibling or swallow a finally',()=>{
  const code=compile(`
    const log=[];
    if(true) {
      if(false){require('a')}else{log.push(1)}
      try {} catch { if(true) require('b') } finally {log.push(2)}
    } else if(true) require('c')
    log.push(false ? require('d') : true ? 3 : require('e'))
    module.exports=log
  `)
  assert.deepEqual(execute(code),[1,2,3])
})

test('format conversion suppresses unreachable require warnings inside an empty catch',()=>{
  const {warnings}=transformSync('try{}catch{require("unreachable")}finally{require("live")}',{format:'esm'})
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].location.column,42)
})

test('a long chain of labels uses one loop target without consuming the nesting budget per name',()=>{
  const chain=Array.from({length:384},(_,i)=>'tag'+i+':').join('')
  const source='let sum=0;'+chain+'for(let i=0;i<5;i++){if(i===1)continue tag144;sum+=i;if(i===3)break tag0}return sum'
  for(const minifyIdentifiers of [false,true]){
    const code=transformSync(source,{minifyIdentifiers,minifyWhitespace:true}).code
    if(minifyIdentifiers)assert.doesNotMatch(code,/tag144/)
    assert.equal(Function(code)(),5)
  }
  assert.throws(()=>transformSync(chain+'tag317:while(1)break'),/Duplicate label "tag317"/)
  assert.throws(()=>transformSync(chain+'{continue tag24}'),/Cannot continue to label "tag24"/)
  assert.throws(()=>transformSync(chain+'{function f(){break tag24}}'),/no containing label/)
})

test('label slots survive intervening blocks but are reusable after the labelled statement',()=>{
  const prefix=Array.from({length:24},(_,i)=>'outer'+i+':').join('')
  const labels=Array.from({length:16},(_,i)=>Array.from({length:14},(_,j)=>'block'+i+'x'+j+':').join('')+'{').join('')
  const src='let n=0;'+prefix+labels+'n++;break outer1;'+'}'.repeat(16)+prefix+'{n+=41}return n'
  assert.equal(Function(transformSync(src,{minifyIdentifiers:true,minifyWhitespace:true}).code)(),42)
  assert.throws(()=>transformSync(prefix+'{outer15:;}'),/Duplicate label "outer15"/)
  assert.throws(()=>transformSync('('.repeat(256)+'1'+')'.repeat(256)),/Nesting limit/)
})

test('compact unbundled entry files end with a single LF before hashing and byte counts',()=>{
  const emit=(src,options={})=>buildSync({entryPoints:['in.js'],files:{'in.js':src},bundle:false,
    write:false,minifyWhitespace:true,metafile:true,...options})
  const result=emit('go(1)')
  assert.equal(result.outputFiles[0].text,'go(1);\n')
  assert.equal(Object.values(result.metafile.outputs)[0].bytes,7)
  assert.equal(emit('go(1)',{footer:{js:'stop()'}}).outputFiles[0].text,'go(1);\nstop()\n')
  assert.equal(emit('').outputFiles[0].text,'')
  assert.equal(emit('go(1)',{minifyWhitespace:false}).outputFiles[0].text,'go(1);\n')
})
