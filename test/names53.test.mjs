import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync,printParsed} from '../index.mjs'

const compile=(src,opts={})=>transformSync(src,{target:'es2017',...opts}).code
test('regexp constructors avoid local captures without changing data properties',()=>{
 const source='function read(RegExp){return new RegExp(/./d,"d")}'
 assert.equal(compile(source),'function read(RegExp2) {\n  return new RegExp2(new RegExp(".", "d"), "d");\n}\n')
 for(const minify of [false,true]){
   const src='const RegExp2=22;const obj={RegExp:3};return function read(RegExp){return [RegExp,RegExp2,({RegExp}).RegExp,obj.RegExp,/a/s.test("a")]}'
   const read=Function(compile(src,{minify}))()
   assert.deepEqual(read(17),[17,22,17,3,true])
   const work=Function(compile('return function({RegExp}, n=/x/s){return [RegExp,n.test("x"),/a/d.hasIndices]}',{minify}))()
   assert.deepEqual(work({RegExp:42}),[42,true,true])
   assert.equal(Function(compile('return (RegExp=>/a/s.test("a")&&RegExp)(42)',{target:'es5',minify}))(),42)
 }
 assert.throws(()=>compile('function test(RegExp){return /bad/gg}'),SyntaxError)
})

test('regexp lowering retains free names, nested closures, shadow boundaries and direct eval',()=>{
 const src='let free=RegExp;function local(RegExp){return ()=>[RegExp,/x/s]} return [free,...local(42)()]'
 const got=Function(compile(src))()
 assert.equal(got[0],RegExp)
 assert.equal(got[1],42)
 assert.equal(got[2].source,'x')
 const f=Function(compile('return function(RegExp){return [eval("RegExp"),/a/s.test("a")]}'))()
 assert.deepEqual(f(42),[42,true])
 const [key,pattern]=Function(compile('const RegExp=21;return [RegExp,/a/s]'))()
 assert.equal(key,21)
 assert.equal(pattern.dotAll,true)
})

test('a shadowed regexp constructor is safe inside a bundled export',async()=>{
 const {outputFiles}=buildSync({entryPoints:['e.js'],files:{'e.js':'export function wrap(RegExp){return new RegExp(/./d,"d")}'},
    format:'esm',target:'es2021',bundle:true,write:false})
 const m=await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))
 const object=m.wrap(class {constructor(expr,flags){this.value=[expr.source,expr.hasIndices,flags]}})
 assert.deepEqual(object.value,['.',true,'d'])
})

test('property calls and private postfix updates use property grammar',()=>{
 const src='promise.catch(f);obj.return[0]();obj?.if(42);try{run()}catch(e){log(e)}'
 assert.equal(compile(src,{target:'esnext'}),'promise.catch(f);\nobj.return[0]();\nobj?.if(42);\ntry {\n  run();\n} catch (e) {\n  log(e);\n}\n')
 const code=compile('class Counter {#n=0;inc(){return this.#n++} dec(){return this.#n--}} return new Counter()', {target:'esnext'})
 assert.match(code,/this\.#n\+\+;/)
 assert.match(code,/this\.#n--;/)
 const counter=Function(code)()
 assert.deepEqual([counter.inc(),counter.dec()],[0,1])
})

test('enum and namespace IIFE parameters avoid collisions with their outer bindings',async()=>{
 const ts={loader:'ts'}
 const output=transformSync('enum Page { Index }',ts).code
 assert.equal(output,'var Page = /* @__PURE__ */ ((Page2) => {\n  Page2[Page2["Index"] = 0] = "Index";\n  return Page2;\n})(Page || {});\n')
 assert.match((await printParsed('enum Page { Index }',ts)).code,/\(\(Page\) =>/)
 for(const minify of [false,true]){
  const src='let M2=40;namespace M {export const first=M;export const n=M2+2;export function read(M){return M.n}export namespace C{export const ref=M}};enum E{Same=E};return [M.first===M,M.n,M.read({n:3}),M.C.ref===M,E.Same===E]'
  const code=transformSync(src,{...ts,minify}).code
  assert.deepEqual(Function(code)(),[true,42,3,true,true])
 }
 assert.match(transformSync('const M2=1;namespace M{export let n=M2}',ts).code,/\(\(M3\) =>/)
})

test('namespace and enum substitutions preserve single-parameter arrows',async()=>{
 for(const minify of [false,true]){
   const src='namespace N {export const read=N=>N;export const task=async N=>N;export const identity={N}} enum E { X=(E=>E)(42) };return [N.read(1),N.task(2),N.identity.N===N,E.X]'
   const out=transformSync(src,{loader:'ts',minify}).code
   assert.deepEqual(await Promise.all(Function(out)()),[1,2,true,42])
 }
})
