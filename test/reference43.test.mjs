import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {buildSync,printParsed,transformSync} from '../index.mjs'

const parse=async (source,target='es2019')=>(await printParsed(source,{target})).code
function check(source,expected){
  for(const target of ['es2015','es2019'])for(const minify of [false,true]){
    const {code}=transformSync(source,{target,minify})
    assert.doesNotMatch(code,/\?\./)
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('a member call saves the reference before invoking a getter and retains the rest of the chain',async()=>{
  assert.equal(await parse('store?.[key].method?.(arg).read()'),
    'var _a, _b;\n(_b = store == null ? void 0 : (_a = store[key]).method) == null ? void 0 : _b.call(_a, arg).read();\n')
  assert.equal(await parse('read().run?.(3)'),
    'var _a, _b;\n(_b = (_a = read()).run) == null ? void 0 : _b.call(_a, 3);\n')
  check('var log=[],s={get key(){log.push("key");return holder}},holder={id:3,get run(){log.push("get");holder=null;return f}};'+
    'function f(x){log.push(this.id,x);return {read(){return 7}}}f.call=f.apply=null;'+
    'var n=s?.key.run?.((log.push("arg"),5)).read();return [n,holder,log]',[7,null,['key','get','arg',3,5]])
  check('var n=0,s=null,t={};return [s?.[++n]?.(++n).v,t.m?.(++n).v,n]',[undefined,undefined,0])
  assert.throws(()=>transformSync('a?.m?.()=3',{target:'es2019'}),SyntaxError)
})

test('grouped method calls evaluate arguments before failure and reuse each template site',async()=>{
  assert.equal(await parse('(source()?.[key])()'),
    'var _a;\n((_a = source()) == null ? void 0 : _a[key]).call(_a);\n')
  assert.equal(await parse('(item?.tag)\x60ok\x60'),
    'var _a;\n(item == null ? void 0 : item.tag).call(item, _a || (_a = __template(["ok"])));\n')
  check('var s=null,n=0;try{(s?.m)(++n)}catch(e){if(!(e instanceof TypeError))throw e}try{(s?.m)\x60\x24{++n}\x60}catch(e){return [n,e.name]}',[2,'TypeError'])
  check('let previous;function f(s,n){const ok=s===previous;previous=s;return [this.n,ok,n,s.raw[0]]}f.call=0;const t={n:3,f};'+
    'function read(n){return (t?.f)\x60hello\x24{n}\x60}read(4);return read(9)',[3,true,9,'hello'])
})

test('method temporaries in parameter initializers are local to each evaluation',async()=>{
  assert.equal(await parse('function select(x=source.current.run?.()){}','es2015'),
    'function select(x = ((_a) => ((_b) => (_b = (_a = source.current).run) == null ? void 0 : _b.call(_a))())()) {\n}\n')
  assert.equal(await parse('({[item?.key?.()]: x})=>x','es2015'),
    '({ [((_a) => (_a = item == null ? void 0 : item.key) == null ? void 0 : _a.call(item))()]: x }) => x;\n')
  check('let item={id:1,get key(){let orig=item; item={id:2,key(){return this.id}};let v=get();return function(){return [this===orig,v]}}};'+
    'function get(x=item?.key?.()){var item,_a,_b;return x}return get()', [true,2])
  check('class Base{get read(){return function(n){return this.v+n}}}class Box extends Base{f(n,x=super.read?.(arguments[0])){return x}}const a=new Box;a.v=7;return a.f(3)',10)
  for(const minify of [false,true]){
    let reads=0
    const {code}=transformSync('function choose(v=store?.read?.()){return v}choose()',{target:'es2019',minify})
    assert.equal(runInNewContext(code,{get store(){reads++;return {x:3,read(){return this.x}}}}),3)
    assert.equal(reads,1)
  }
})

test('computed logical assignment snapshots the reference and converts a symbol key only once',async()=>{
  assert.equal(await parse('load()[key()] ??= rhs()'),
    'var _a, _b, _c;\n(_c = (_a = load())[_b = key()]) != null ? _c : _a[_b] = rhs();\n')
  assert.equal(await parse('store[name] ||= next','es2020'),'store[name] || (store[name] = next);\n')
  check('var log=[],k=Symbol(),obj={get [k](){log.push("get");obj={};return null},set [k](x){log.push(x)}};'+
    'function get(){log.push("base");return obj}function key(){log.push("key");return {[Symbol.toPrimitive](hint){log.push(hint);return k}}}'+
    'var v=get()[key()] ??= (log.push("rhs"),6);return [v,log,obj[k]]',[6,['base','key','string','get','rhs',6],undefined])
  check('let log=[];function key(){log.push(1);return {toString(){log.push(2)}}}try{null[key()] ||= 3}catch(e){log.push(e.name)}return log',[1,'TypeError'])
})

test('a bundled call cannot be intercepted by custom call or apply properties',async()=>{
  assert.equal(await parse('class B extends A{f(){super.run?.(4)}}'),
    'class B extends A {\n  f() {\n    var _a;\n    (_a = super.run) == null ? void 0 : _a.call(this, 4);\n  }\n}\n')
  const files={'a.js':'import {obj} from "./dep";export const value=obj?.run?.(3)',
    'dep.js':'function run(v){return this.x+v}run.call=run.apply=0;export const obj={x:5,run}'}
  const {outputFiles}=buildSync({files,entryPoints:['a.js'],target:'es2019',bundle:true,format:'esm',write:false})
  assert.doesNotMatch(outputFiles[0].text,/\?\./)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))).value,8)
})

test('a selected global callee stays indirect and the linked call reads the binding once',async()=>{
  const options={target:'es2019',minifySyntax:true}
  assert.equal((await printParsed('(true ? eval : other)?.(text)',options)).code,
    'eval == null || (0, eval)(text);\n')
  assert.equal(Function(transformSync('var localOnly=1;return (1 ? eval : 0)?.("typeof localOnly")',options).code)(),'undefined')
  for(const name of ['eval','fn']) {
    let reads=0
    const ctx={get [name](){return ++reads===1 ? v=>v+1 : null}}
    assert.equal(runInNewContext(transformSync('(true?'+name+':other)?.(41)',options).code,ctx),42)
    assert.equal(reads,1)
  }
})

test('a dot after a numeric receiver cannot be absorbed by the literal',()=>{
  check('return [2 .toString?.(),12?.toString?.(2),(2?.toString)(2)]',['2','1100','10'])
  check('return 2 .valueOf ||= 0, 2 .missing ||= 3',3)
})

test('intermediate calls and property reads in a guarded receiver execute once in source order',()=>{
  check('let trace=[];const first={get nested(){trace.push(1);return this},next(){trace.push(2);return {get last(){trace.push(3);return obj}}}};'+
    'const obj={id:4,read(){trace.push(this.id);return 6}};function take(x=first?.nested.next().last.read?.()){return x}'+
    'return [first?.nested.next().last.read?.(),take(),trace]',[6,6,[1,2,3,4,1,2,3,4]])
  check('var a=null,n=0;try{(a?.nested.next().read)(++n)}catch(e){return [e.name,n]}',['TypeError',1])
})
