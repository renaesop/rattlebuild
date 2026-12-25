import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync, transformSync} from '../index.mjs'

test('lowering skips empty static blocks without moving public or private initializers',()=>{
  const source=`
    const log = []
    class Base { constructor() { log.push("base") } }
    class C extends Base {
      static {}
      #x = log.push("private");
      static y = log.push("static");
      value = this.#x
    }
    return [new C().value, log]
  `
  for(const minify of [false,true]) {
    const {code}=transformSync('function run(){'+source+'}',{target:'es2017',minifyWhitespace:minify})
    assert.deepEqual(Function(code+'\nreturn run()')(),[3,['static','base','private']])
  }
})

test('generated object-rest helpers avoid user bindings and numbered suffixes',()=>{
  const source=`
    let __objRest=1, __objRest2=2
    function read({a,...other}) { return [other, __objRest, __objRest2] }
  `
  const {code}=transformSync(source,{target:'es2017'})
  assert.deepEqual(Function(code+'\nreturn read({a:0,k:42})')(),[{k:42},1,2])
})

test('identical conditional arms still evaluate the test after loop rewriting',()=>{
  const source='function run(){let i=0;while(i++<2) log(i?1:1);return missing?3:3}'
  const {code}=transformSync(source,{minify:true})
  const values=[]
  const run=Function('log',code+'\nreturn run')(x=>values.push(x))
  assert.throws(run,ReferenceError)
  assert.deepEqual(values,[1,1])
})

test('a mapped ESM bundle records the license and source map as distinct outputs',()=>{
  const files={'main.js':'/*! notice */\nimport {f} from "./dep"; console.log(f())','dep.js':'export const f=()=>42'}
  const {outputFiles,metafile}=buildSync({files,entryPoints:['main.js'],outdir:'out',format:'esm',
    bundle:true,write:false,metafile:true,legalComments:'linked',sourcemap:'external'})
  for(const name of ['main.js.LEGAL.txt','main.js.map']) {
    const file=outputFiles.find(f=>f.path.endsWith('/'+name))
    assert.ok(file)
    assert.deepEqual(metafile.outputs['out/'+name],{imports:[],exports:[],inputs:{},bytes:file.contents.length})
  }
})
