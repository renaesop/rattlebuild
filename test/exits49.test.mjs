
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const print=source=>transformSync(source,{minifySyntax:true}).code
const parse=async source=>(await printParsed(source,{minifySyntax:true})).code
const run=(source,...args)=>Function('input',print(source))(...args)

test('tail guards keep prefix evaluation and skip both actions on early return',()=>{
  assert.equal(print('function run(){first();if(skip)return;act()}'),
    'function run() {\n  first(), !skip && act();\n}\n')
  assert.equal(print('function run(){if(ok){if(skip)return;}}'),
    'function run() {\n  ok && skip;\n}\n')
  const source='const events=[];function f(flag){events.push(0);if(flag)return;else events.push(1);events.push(2)}return [f(input),events]'
  assert.deepEqual(run(source,true),[undefined,[0]])
  assert.deepEqual(run(source,false),[undefined,[0,1,2]])
  const nested='let n=0;function f(a){if(a){if(++n)return}}f(input);return n'
  assert.equal(run(nested,false),0)
  assert.equal(run(nested,true),1)
  assert.throws(()=>run('function f(){if(true){if(missing)return}}f()'),ReferenceError)
})

test('only an actual undefined return can fall through a function tail',()=>{
  assert.equal(print('function f(x){if(!x)return undefined;x()}'),'function f(x) {\n  x && x();\n}\n')
  assert.equal(print('function f(x){if(!x.ok)return undefined;return x}'),'function f(x) {\n  if (x.ok)\n    return x;\n}\n')
  const source='let n=0;function f(x){if(!x)return;return (++n,x*3)}return [f(input),n]'
  assert.deepEqual(run(source,2),[6,1])
  assert.deepEqual(run(source,0),[undefined,0])
  assert.equal(run('function f(undefined){if(input)return undefined;return 3}return f(7)',true),7)
  assert.equal(run('let n=0;function f(){if(input)return void n++;return 9}f();return n',true),1)
  assert.equal(run('function f(){if(input)return;return 3;let x}return f()',true),undefined)
  assert.equal(run('function f(){if(input){if(input)return;return 3}return 7}return f()',true),undefined)
  assert.match(print('async function* g(ok){if(!ok)return undefined;return 3}'),/void 0/)
  assert.throws(()=>run('function f(){if(input)return undefined;return 1;let undefined}return f()',true),ReferenceError)
})

test('guards retain the original throw value, branch order and short circuiting',async()=>{
  assert.equal(await parse('function f(){a=b;if(a)return a;if(b)c=b;return c}'),
    'function f() {\n  return a = b, a || (b && (c = b), c);\n}\n')
  assert.equal(await parse('function f(){a=b;if(a)throw a;if(b)c=b;throw c}'),
    'function f() {\n  throw a = b, a || (b && (c = b), c);\n}\n')
  const source='let log=[];function f(x){log.push(1);if(x)throw x;if(!x)log.push(2);throw 0}try{f(input)}catch(e){return [e,log]}'
  assert.deepEqual(run(source,'fail'),['fail',[1]])
  assert.deepEqual(run(source,false),[0,[1,2]])
})

test('a trailing var remains hoisted across early returns and continues',()=>{
  assert.equal(print('function f(){if(y)return;var y}'),'function f() {\n  if (!y)\n    var y;\n}\n')
  assert.equal(print('while(ok){if(skip)continue;var x}'),'for (; ok; )\n  if (!skip)\n    var x;\n')
  assert.throws(()=>run('function f(){if(x)return;let x}f()'),ReferenceError)
  assert.throws(()=>run('let n=0;while(n++<1){if(x)continue;let x}'),ReferenceError)
  const fn='let n=0;function f(){if(input)return;var y=++n}f();return n'
  assert.equal(run(fn,true),0)
  assert.equal(run(fn,false),1)
  assert.equal(run('let n=0;while(n++<2){if(n===1)continue;var y=n}return y'),2)
})

test('concise undefined arrows keep shadowing and effectful expressions intact',async()=>{
  assert.equal((await printParsed('const fn=()=>undefined')).code,'const fn = () => void 0;\n')
  for(const value of ['undefined','void 0']){
    assert.equal(print('const fn=()=>'+value),'const fn = () => {\n};\n')
    assert.equal(run('return (()=>'+value+')()'),undefined)
  }
  assert.equal(run('const f=undefined=>()=>undefined;return f(17)()'),17)
  assert.equal(run('let count=0;const f=()=>void count++;f();return count'),1)
  assert.deepEqual(run('return [(()=>void 0===undefined)(),(()=>void 0||7)()]'),[true,7])
  assert.throws(()=>run('return (()=>undefined)();let undefined'),ReferenceError)
})
