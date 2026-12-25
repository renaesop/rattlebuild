import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'
function run(src,expected) {
  for(const minify of [false,true]){
    const {code}=transformSync(src,{target:'es2017',loader:'ts',minify})
    assert.doesNotMatch(code,/\.\.\.\s*(rest|next|copy)\b/)
    assert.deepEqual(Function(code)(),expected)
  }
}
test('object rest defaults, function length and property effects are preserved',()=>{
  run('let calls=0;function d(){return {k:++calls}}const f=function({...rest}=d()){return rest.k};return [f.length,f(),f({k:4}),f(),calls]',[0,1,4,2,2])
  run('const log=[];function mark(x,y){log.push(x);return y}function f({a=mark(2,20),...rest},{c:d=mark(5,20),...next}){return a+d+rest.x+next.y}const n=f({get a(){log.push(1)},get x(){return mark(3,1)}},{get c(){log.push(4)},get y(){return mark(6,1)}});return [f.length,n,log]',[2,42,[1,2,3,4,5,6]])
  run('let n=0;const pick=({a=++n,...rest})=>[a,rest.b];return [pick({a:0,b:2}),pick({b:3}),n]',[[0,2],[1,3],1])
})
test('an object pattern inside an array rest parameter uses the correct argument',()=>{
  run('class C { read(x,...[y,{...rest}]){return x+y+rest.k} }const c=new C;return [c.read.length,c.read(1,2,{k:39},0)]',[1,42])
  run('let count=0;const f=(...[x,{...copy}])=>{count++;return copy};return [f(1,null),count]',[{},1])
  run('let count=0;const f=(...[x,{y,...copy}])=>{count++;return copy};try{f(1,null)}catch(e){return [count,e instanceof TypeError]}',[0,true])
})
test('catch rest copies own data properties and runs before the body',()=>{
  run('try{throw {a:1,b:2}}catch({a,...rest}){return [a,rest.b,Object.keys(rest)]}',[1,2,['b']])
  run('try{throw null}catch({...rest}){return rest}',{})
  run('let n=0;try{try{throw null}catch({a,...rest}){n++}}catch(e){return [e instanceof TypeError,n]}',[true,0])
})
test('for-in and for-of preserve per-iteration captures, shadowing and outer declarations',()=>{
  run('let read=[];for(const {...rest} of [{x:1},{x:2}])read.push(()=>rest.x);for(let {...copy} in {ab:1,cd:2}){read.push(()=>copy[1])}for(var {...next} of [{k:42}]);return [read.map(f=>f()),next.k]',[[1,2,'b','d'],42])
  run('const{...copy}={n:40};let n=0;for(let{...rest}of[{n:2}])n+=rest.n;return n+copy.n',42)
  run('let acc=0;label:for(const {a,...rest} of [{a:1},{a:2,b:41}]){if(a===1)continue label;{const a=1;acc=a+rest.b}}return acc',42)
  run('let items=[];for(const {...rest} of [null,undefined])items.push(rest);return items',[{},{}])
  run('let closed=false;function* values(){try{yield null}finally{closed=true}}try{for(const {a,...rest} of values()){return false}}catch(e){return [closed,e instanceof TypeError]}',[true,true])
})
test('async loop rest closes the iterator even on a thrown getter',async()=>{
  const src='return async function(){let log=[];async function* values(){try{yield {get x(){throw 42}}}finally{log.push("done")}}try{for await(const {...rest} of values())log.push("bad")}catch(e){log.push(e)}return log}'
  const {code}=transformSync(src,{target:'es2017'})
  assert.deepEqual(await Function(code)()(),['done',42])
})
test('file builds handle rest patterns with TypeScript namespaces and loop bodies',()=>{
  const src='namespace N {export let {...values}={x:40}};function plus({a=2,...rest}={}){return a} for(const {...rest} of [N.values])record(rest.x+plus())'
  const {outputFiles}=buildSync({files:{'in.ts':src},entryPoints:['in.ts'],target:'es2017',bundle:false,write:false})
  const log=[]
  Function('record',outputFiles[0].text)(x=>log.push(x))
  assert.deepEqual(log,[42])
  assert.throws(()=>transformSync('for (let {...rest,x} of xs);',{target:'es2017'}),SyntaxError)
})

test('parameter defaults have their own environment and do not read body hoists',async()=>{
  run('let n=11;function f({x=n,...rest}){var n=42;return x}return f({})',11)
  run('function f({x=1,...rest}){var x;return x}return f({})',1)
  run('function f({x=()=>y,...rest},y){return [x(),arguments[1],f.length]}return f({},42)',[42,42,2])
  run('let x=2;class C{async get({n=x,...rest}){return n}read({n=this.k,...rest}){return n}}let c=new C;c.k=42;return c.read({})',42)
  for(const src of ['function f({x=x,...rest}){return x}return f({})',
    'function f({x=y,...rest},{y=1,...r}){return x}return f({},{})',
    'function f({x=y,...rest},y){return x}return f({},42)',
    'let x=11;function f({x,...rest}={x}){return x}return f()',
    'function f({a=()=>x,...rest}){let x=1;return a()}return f({})']){
    for(const minify of [false,true])assert.throws(()=>Function(transformSync(src,{target:'es2017',minify}).code)(),ReferenceError)
  }
  const fn=Function(transformSync('return async function({n=41,...rest}){return (await n)+1}',{target:'es2017'}).code)()
  assert.equal(await fn({}),42)
  await assert.rejects(fn(null),TypeError)
})
test('lexical loop bindings have a separate TDZ while evaluating the iterable',()=>{
  for(const minify of [false,true]){
    for(const src of ['let item=[{a:1}];for(let {...item} of item)return item.a',
      'let item=[{a:1}];for(const {a:item,...rest} of item)return item.a',
      'let item=[{a:1}],read;for(let {...item} of (read=()=>item,[{}])){}return read()']){
      const code=transformSync(src,{target:'es2017',minify}).code
      assert.throws(()=>Function(code)(),ReferenceError)
    }
  }
})

test('plain parameters can read earlier object rest values and capture later ones',()=>{
  run('function f({x,...rest},y=rest){return [y,rest===y]}return [f({x:1,b:42}),f.length]',[[{b:42},true],1])
  run('function f(x=()=>rest,{...rest}){return [x(),x()===rest]}return [f(undefined,{n:42}),f.length]',[[{n:42},true],0])
  run('function f({a=41,...rest},x=1){return [a+x,arguments.length,x]}return f({})',[42,1,1])
})
