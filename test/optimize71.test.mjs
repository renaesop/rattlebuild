import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync, buildSync} from '../index.mjs'

const optimize=(source,options={})=>transformSync(source,{minifySyntax:true,...options}).code
const tsx=source=>optimize(source,{loader:'tsx',minify:true})
const bundle=(source,options={})=>buildSync({
  files:{'entry.js':source},entryPoints:['entry.js'],write:false,bundle:true,
  minifySyntax:true,format:'iife',...options
}).outputFiles[0].text

test('TSX inlines a primitive argument past an erased generic annotation',()=>{
  const output=tsx('const a:Box<T>=42;const v=<Box<T> x={a}/>;')
  assert.equal(output,'const a=42,v=React.createElement(Box,{x:42});\n')
  const events=[]
  const React={createElement(tag,props){events.push(tag,props.x);return props}}
  const value=Function('React','Box',output+'return v')(React,'box')
  assert.deepEqual(events,['box',42])
  assert.deepEqual(value,{x:42})
})

test('TSX value substitution preserves lexical shadowing, TDZ and property keys',()=>{
  const React={createElement:(_,props)=>props}
  const execute=source=>Function('React','Box',tsx(source))(React,'box')
  assert.deepEqual(execute('const n:number=7;return <Box n={n} />'),{n:7})
  assert.deepEqual(execute('const n:number=7;function render(n){return <Box n={n}/>};return render(3)'),{n:3})
  assert.throws(()=>execute('const el=<Box n={n}/>;const n:number=1;return el'),ReferenceError)
  assert.throws(()=>execute('const n:number=1;({x:n}={x:2});return <Box n={n}/>'),TypeError)
  assert.deepEqual(execute('const n:number=7;return <Box value={eval("n")} />'),{value:7})
  assert.deepEqual(execute('let counter=0;const n:number=++counter;return <Box a={n} b={counter}/>'),{a:1,b:1})
})

test('selected expressions merge in order and preserve short-circuit failure',()=>{
  const output=optimize('const n=1;record(n);if(true){const m=2;record(m)}if(true){const m=3;record(m)}')
  assert.equal(output,'const n = 1;\nrecord(1), record(2), record(3);\n')
  const seen=[]
  assert.throws(()=>Function('record',output)(v=>{seen.push(v);if(v===2)throw Error('stop')}),/stop/)
  assert.deepEqual(seen,[1,2])
})

test('bundled local constants disappear but loop writes still throw',()=>{
  const output=bundle('const n=4;record(n);if(true){const m=5;record(m)}for(const item of items)record(item)')
  assert.doesNotMatch(output,/\b(?:var|const) n\b/)
  assert.match(output,/for \(let item of items\)/)
  const seen=[]
  Function('record','items',output)(v=>seen.push(v),[6,7])
  assert.deepEqual(seen,[4,5,6,7])
  for(const source of [
    'for(const item of [1])item++',
    'for(const item in {a:1})item=2',
    'for(const item=1;;){item=2;break}',
    'for(const item of [1]){const f=()=>item=2;f()}',
  ]) assert.throws(()=>bundle(source),/Cannot assign to "item" because it is a constant/)
  assert.throws(()=>Function(bundle('for(const item of [1])eval("item=2")'))(),TypeError)
})

test('bundled constant propagation preserves pre-initialization errors and dynamic reads',()=>{
  const seen=[]
  Function('record',bundle('const answer=8;record(answer,eval("answer"))'))((...args)=>seen.push(args))
  assert.deepEqual(seen,[[8,8]])
  assert.throws(()=>Function('record',bundle('record(value);const value=9'))(()=>{}),ReferenceError)
})

test('anonymous default export names ignore file names and comments in linked modules',async()=>{
  const source='export default function(left,right){return left-right}'
  const output=(file,body)=>buildSync({
    files:{[file]:body},entryPoints:[file],write:false,bundle:true,
    minifyIdentifiers:true,format:'esm'
  }).outputFiles[0].text
  const a=output('verylongfilename.js',source)
  const b=output('other.js',source+'\n// '+ 'Z'.repeat(512))
  assert.equal(a.slice(a.indexOf('\n')),b.slice(b.indexOf('\n')))
  assert.doesNotMatch(a,/verylongfilename_default|\b(?:left|right)\b/)
  const mod=await import('data:text/javascript,'+encodeURIComponent(a))
  assert.equal(mod.default(7,5),2)
})

test('literal substitution keeps computed property coercion and side effects in source order',()=>{
  const source='const n=42;record({before:n,[key]:read(),after:n})'
  const output=bundle(source)
  assert.doesNotMatch(output,/\b(?:var|const) n\b/)
  const events=[]
  const sym=Symbol('key')
  const key={[Symbol.toPrimitive](hint){events.push(hint);return sym}}
  Function('key','read','record',output)(key,()=>{events.push('read');return 3},obj=>events.push(obj))
  assert.deepEqual(events,['string','read',{before:42,[sym]:3,after:42}])
  assert.throws(()=>Function('key','read','record',output)({
    [Symbol.toPrimitive](){throw Error('conversion')}
  },()=>assert.fail('unexpected read'),()=>assert.fail('unexpected record')),/conversion/)
  assert.throws(()=>bundle('const n=42;record({nested:({value:n}=source)})'),/Cannot assign to "n"/)
})

test('loop closures and switch clauses retain their lexical environments',()=>{
  const out=bundle('for(const item of items){record(item);record(()=>item)}')
  const seen=[]
  Function('items','record',out)([1,2],x=>seen.push(x))
  assert.deepEqual([seen[0],seen[1](),seen[2],seen[3]()],[1,1,2,2])
  const branch=bundle('switch(which){case 1:const value=3;case 2:record({value:value})}')
  assert.throws(()=>Function('which','record',branch)(2,()=>{}),ReferenceError)
})

test('linked identifier minification retains exports, recursive reads, and direct eval',async()=>{
  const load=source=>import('data:text/javascript,'+encodeURIComponent(bundle(source,{
    minifySyntax:false,minifyIdentifiers:true,format:'esm'
  })))
  const mod=await load(`
    let count=0
    export {count,count as value}
    export default function step(remaining) {
      return remaining?step(remaining-1):{count,updated:++count}
    }
  `)
  assert.equal(mod.count,0)
  assert.deepEqual(mod.default(3),{count:0,updated:1})
  assert.equal(mod.value,1)
  const dynamic=await load('const before=7;export default function(){return arguments[0]+eval("before")}')
  assert.equal(dynamic.default(5),12)
})

test('synthetic file names do not affect imported default binding frequency',()=>{
  const emit=file=>buildSync({
    bundle:true,write:false,minifyIdentifiers:true,minifyWhitespace:true,format:'esm',
    entryPoints:['entry.js'],files:{
      'entry.js':'import input from "./'+file+'.js"; const value=input+1; record(value,"note")',
      [file+'.js']:'export default 11'
    }
  }).outputFiles[0].text
  const a=emit('R'.repeat(55))
  const b=emit('X'.repeat(55))
  assert.equal(a,b)
  const events=[]
  Function('record',a)((...args)=>events.push(args))
  assert.deepEqual(events,[[12,'note']])
})
