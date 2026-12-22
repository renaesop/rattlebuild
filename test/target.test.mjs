import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {build, stop, transform, transformSync} from '../index.mjs'

test('ES2015 strips call and parameter commas and introduces a fresh catch binding', () => {
  const input='function f(x,){try {throw 0} catch {let e=2;return [e,x,__rbCatch]}} const __rbCatch=3; return f(1,)'
  const {code}=transformSync(input,{target:'ES6'})
  assert.doesNotMatch(code,/,\s*\)|catch\s*\{/)
  assert.deepEqual(Function(code)(),[2,1,3])
  assert.match(transformSync('try{}catch{}',{target:'es2019'}).code,/catch\s*\{/)
})

test('targets compare numeric version components and allow explicit feature overrides', async () => {
  const input='return x?.y ?? z'
  for(const target of ['es2020','node16.10.0','safari13.1','esnext']) {
    assert.equal(transformSync(input,{target}).code,'return x?.y ?? z;\n')
  }
  const result=await transform(input,{target:['es2022','node16.8.1']})
  assert.doesNotMatch(result.code,/\?\./)
  assert.match(result.code,/\?\?/)
  const {code}=transformSync(input,{target:'es2018',supported:{'optional-chain':true}})
  assert.match(code,/\?\./)
  assert.doesNotMatch(code,/\?\?/)
  assert.equal(Function('x','z',code)(null,42),42)
  assert.doesNotMatch(transformSync(input,{supported:{'optional-chain':false}}).code,/\?\./)
})

test('invalid targets, overrides and unsupported module operations are explicit', () => {
  for(const target of ['es2014','es2015.1','chrome','node1.2.3.4','es4',null,{},[undefined]]) {
    assert.throws(()=>transformSync('0',{target}),/target/i)
  }
  assert.equal(transformSync('var x = 1',{target:'es5'}).code,'var x = 1;\n')
  for(const supported of [null,[],{'optional-chain':0},{'not-a-feature':true}]) {
    assert.throws(()=>transformSync('0',{supported}),/support|feature/i)
  }
  assert.throws(()=>transformSync('await x',{target:'es2021'}),/top-level await/i)
  const events=[]
  const lowered=transformSync('using x=open();x.read()',{target:'es2019'}).code
  Function('open',lowered)(()=>({read(){events.push('read')},[Symbol.dispose??Symbol.for('Symbol.dispose')](){events.push('close')}}))
  assert.deepEqual(events,['read','close'])
  assert.match(transformSync('await x',{target:'es2022'}).code,/await x/)
  assert.match(transformSync('const o={using:1}',{target:'es2019'}).code,/using/)
})

test('target is snapshotted with supported across stop and async compilation', async () => {
  const target=['es6'],supported={'logical-assignment':false}
  const pending=transform('function f(x){ x ||= 4; return x ** 2 } return f(0)',{target,supported})
  stop()
  target[0]='esnext'
  supported['logical-assignment']=true
  const {code}=await pending
  assert.doesNotMatch(code,/\*\*|\|\|=/)
  assert.equal(Function(code)(),16)
})

test('ES2015 object spread copies enumerable own data, symbols and __proto__ in evaluation order', () => {
  const source='let order=[];const key=Symbol(); const src=Object.create({inherited:true});'+
    'Object.defineProperty(src,"__proto__",{value:42,enumerable:true});src[key]=4;'+
    'Object.defineProperty(src,"n",{enumerable:true,get(){order.push("read");return 2}});'+
    'const target={set n(x){throw 0}, ...src, ...null, last:order.push("last"), get sum(){return this.n+this[key]}};'+
    'return [order,target.sum,target.inherited,target.__proto__,Object.getPrototypeOf(target)===Object.prototype,Object.keys(target)]'
  for(const minify of [false,true]) {
    const {code}=transformSync(source,{target:'es6',minify})
    assert.doesNotMatch(code,/\.\.\./)
    assert.deepEqual(Function(code)(),[['read','last'],6,undefined,42,true,['n','__proto__','last','sum']])
  }
})

test('ES2015 object rest excludes previously read keys and only copies enumerable own values', () => {
  const source='let n=0;function init(){n++;return {get a(){n++;return 1}, b:2, c:3}} const {a:x, b, ...tail}=init();return [n,x,b,tail]'
  const {code}=transformSync(source,{target:'es2015'})
  assert.doesNotMatch(code,/\.\.\./)
  assert.deepEqual(Function(code)(),[2,1,2,{c:3}])
})

test('target composes with TSX, stdin, tree shaking and imported modules', async () => {
  for(const treeShaking of [true,false]) {
    const {outputFiles}=await build({bundle:true,treeShaking,target:'es6',format:'cjs',
      stdin:{contents:'import { f } from "./f"; export const answer=f({x:6})',loader:'ts'},
      files:{'f.ts':'export function f(o: {x:number}){return (o?.x ?? 0) ** 2}'}})
    const code=outputFiles[0].text
    assert.doesNotMatch(code,/\?\.|\?\?|\*\*/)
    const mod={}
    Function('module',code)(mod)
    assert.equal(mod.exports.answer,36)
  }
  const {code}=await transform('const o: any={x:42};return <A a={o?.x}/>',{loader:'tsx',target:'es2015',jsxFactory:'h'})
  assert.doesNotMatch(code,/\?\./)
  assert.equal(Function('h','A',code)((_,props)=>props.a,0),42)
})

test('CLI applies target list and supported flags, rejects invalid values', () => {
  const cli=(...args)=>spawnSync(process.execPath,['bin/rattlebuild.mjs',...args],{input:'return x?.y ?? 42',encoding:'utf8'})
  const result=cli('--target=es2022,chrome70','--supported:optional-chain=true')
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stdout,/\?\./)
  assert.doesNotMatch(result.stdout,/\?\?/)
  assert.equal(Function('x',result.stdout)(null),42)
  assert.equal(cli('--supported:optional-chain=no').status,1)
})

test('syntax-free targets retain byte-exact source maps for unchanged code', () => {
  const {code,map}=transformSync('let x=1',{target:'es6',sourcemap:true})
  assert.equal(code,'let x = 1;\n')
  assert.equal(JSON.parse(map).mappings,'AAAA,IAAI,IAAE;')
})

test('nested rest assignment targets never turn into function calls', () => {
  const source='let a,x; [{a,...x}]=[{a:1,b:2}]; return [a,x]'
  const output=transformSync(source,{target:'es2015'}).code
  assert.doesNotMatch(output,/\.\.\./)
  assert.deepEqual(Function(output)(),[1,{b:2}])
  const loop='class C{#r; f(rows){for ([{a:this.a,...this.#r}] of rows);return [this.a,this.#r]}}return new C().f([[{a:3,x:4}]])'
  assert.deepEqual(Function(transformSync(loop,{target:'es6'}).code)(),[3,{x:4}])
  assert.throws(()=>transformSync('({[f()]:a,...b}=x)',{target:'es6'}),/rest assignment/i)
  assert.deepEqual(Function(transformSync(source,{target:'es2018'}).code)(),[1,{b:2}])
  const fn=transformSync('function f({x,...rest}){return [x,rest]}return f({x:1,b:2})',{target:'es6'}).code
  assert.deepEqual(Function(fn)(),[1,{b:2}])
  const later=transformSync('function f({x,...rest},y=rest){return y}return f({x:0,b:42})',{target:'es6'}).code
  assert.deepEqual(Function(later)(),{b:42})
})

test('old targets replace unsupported import.meta without changing member names', () => {
  const legacy=transformSync('import.meta.url',{target:'es6'})
  assert.equal(legacy.code,'const import_meta = {};\nimport_meta.url;\n')
  assert.deepEqual(legacy.warnings.map(w=>w.text),[
    '"import.meta" is not available in the configured target environment ("es2015") and will be empty'
  ])
  assert.equal(transformSync('import.meta.url',{target:'es2022'}).code,'import.meta.url;\n')
  const src='const f=1;export {f as "f!"}'
  assert.throws(()=>transformSync(src,{target:'es6'}),/target/i)
  assert.match(transformSync(src,{target:'es2022'}).code,/f!/)
  assert.equal(transformSync('obj.import.meta',{target:'es6'}).code,'obj.import.meta;\n')
  assert.throws(()=>transformSync('x?.y',{target:'es6',sourcemap:true}),/source maps/i)
})

test('BigInt fallback retains precision and reports the runtime prerequisite', () => {
  const {code,warnings}=transformSync('return 90_071_992_547_409_931n',{target:'es6'})
  assert.doesNotMatch(code,/\dn/)
  assert.equal(Function(code)(),90071992547409931n)
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].id,'bigint')
  assert.equal(warnings[0].location.column,7)
  assert.equal(transformSync('1n',{target:'es2020'}).warnings.length,0)
})

test('nested spread preserves source order when later getters remove keys', () => {
  const src='const a={get first(){delete this.last;return 1},last:2};return { ...{...a}, second:3,...{third:4}}'
  const {code}=transformSync(src,{target:'es2015'})
  assert.deepEqual(Function(code)(),{first:1,second:3,third:4})
})

test('tagged template invalid escapes preserve undefined cooked entries, raw text and site identity', () => {
  const src='let prev; const obj={tag(x,n){let same=x===prev;prev=x;return [this===obj,same,x[0],x.raw[0],n,x[1],Object.isFrozen(x),Object.isFrozen(x.raw)]}};function f(n){return obj.tag`\\u${n}ok`}f(1);return f(2)'
  for(const minify of [false,true]) {
    const {code}=transformSync(src,{target:'es2015',minify})
    assert.doesNotMatch(code,/`\\u/)
    assert.deepEqual(Function(code)(),[true,true,undefined,'\\u',2,'ok',true,true])
  }
  assert.match(transformSync(src,{target:'es2018'}).code,/`\\u/)
})
