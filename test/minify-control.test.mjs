import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const syntax = {minifySyntax:true}
const load = source => import('data:text/javascript,' + encodeURIComponent(source))

test('if statements use short circuits and conditionals with a single test evaluation', async () => {
  for (const [source, expected] of [
    ['if (a) b(); else c()', 'a ? b() : c();\n'],
    ['if (!a) b(); else c()', 'a ? c() : b();\n'],
    ['if (!!!a) b()', 'a || b();\n'],
    ['if (!!a) {} else b()', 'a || b();\n'],
    ['if (!a) {} else b()', 'a && b();\n'],
    ['if (a) if (b) if (c) d()', 'a && b && c && d();\n'],
    ['if (a || b) c()', '(a || b) && c();\n'],
    ['if (a) b = c', 'a && (b = c);\n'],
    ['if (a ?? b) c()', '(a ?? b) && c();\n'],
    ['if (a) b();', 'a && b();\n']
  ]) assert.equal((await transform(source,syntax)).code,expected,source)
  assert.equal((await transform('if (a) b()')).code,'if (a) b();\n')
})

test('constant branches can drop dead lexical blocks and must keep hoisted declarations',async () => {
  assert.equal((await transform('if (1) a(); else { let b = c }',syntax)).code,'a();\n')
  assert.equal((await transform('if (0) a(); else b()',syntax)).code,'b();\n')
  assert.equal((await transform('if (0) a()',syntax)).code,'')
  assert.equal((await transform('if (true) { let a = b; if (c) throw d }',syntax)).code,
    '{\n  let a = b;\n  if (c) throw d;\n}\n')
  const src = 'export function read(){ if (false) {var hidden = fail()} return hidden }'
  const mod = await load((await transform(src,syntax)).code)
  assert.equal(mod.read(),undefined)
})

test('paired return and throw statements become conditional expressions',async () => {
  for (const [source, expected] of [
    ['if (a) return b(); else return c()', 'return a ? b() : c();\n'],
    ['if (!a) return b(); return c()', 'return a ? c() : b();\n'],
    ['if (true) return b(); return c()', 'return b();\n'],
    ['if (0) throw b(); throw c()', 'throw c();\n'],
    ['if (!!a) throw b(); throw c()', 'throw a ? b() : c();\n'],
    ['if (!!!a) throw b(); else throw c()', 'throw a ? c() : b();\n'],
    ['function choose(){ if (!a) return b; return c; }', 'function choose() {\n  return a ? c : b;\n}\n'],
  ]) assert.equal((await transform(source,syntax)).code,expected,source)
})

test('control-flow rewrites preserve side effects and receiver binding',async () => {
  const src = [
    'export function check(flag){',
    '  const calls=[]; const log=x=>{calls.push(x);return x};',
    '  const obj={value:42,read(){return this.value}};',
    '  if (log(0), !log(flag)) log(1); else log(obj.read());',
    '  if (log(flag) && !log(2)) log(3);',
    '  if (flag) return log(4), calls;',
    '  return log(5), calls;',
    '}',
    'export function fail(flag){ if (!flag) throw "no"; throw "yes" }',
  ].join('\n')
  for (const minifyWhitespace of [false,true]) {
    const {code}=await transform(src,{...syntax,minifyWhitespace})
    const mod=await load(code)
    assert.deepEqual(mod.check(true),[0,true,42,true,2,4])
    assert.deepEqual(mod.check(false),[0,false,1,false,5])
    assert.throws(()=>mod.fail(false), value=>value==='no')
    assert.throws(()=>mod.fail(true), value=>value==='yes')
  }
})

test('nested branches preserve else association, lexical scope, ASI and empty loop bodies',async () => {
  const src = [
    'export function pick(a,b){',
    '  let value=3;',
    '  if (a) { if (b) return 1 } else return 2;',
    '  if (true) { let value=10; value++ }',
    '  return value;',
    '}',
    'export function early(x){if(x) return\n 42; return 7}',
    'export function loop(){let i=0;while(i++ < 2) if(false) fail();return i}',
  ].join('\n')
  for (const minifyWhitespace of [true,false]) {
    const mod=await load((await transform(src,{...syntax,minifyWhitespace})).code)
    assert.equal(mod.pick(true,true),1)
    assert.equal(mod.pick(false,true),2)
    assert.equal(mod.pick(true,false),3)
    assert.equal(mod.early(true),undefined)
    assert.equal(mod.early(false),7)
    assert.equal(mod.loop(),3)
  }
  await assert.rejects(transform('if (yes) throw\nerr',syntax),SyntaxError)
  await assert.rejects(transform('if (x) a(); else',syntax),SyntaxError)
})

test('adjacent statements combine only in the same statement list',async () => {
  for (const [source, expected] of [
    ['function run(){ x(); return; }', 'function run() {\n  x();\n}\n'],
    ['function run(){ x(); return y; }', 'function run() {\n  return x(), y;\n}\n'],
    ['function run(){ x(); throw y; }', 'function run() {\n  throw x(), y;\n}\n'],
    ['if (a) if (b) throw c', 'if (a && b) throw c;\n'],
    ['if (a) return c; if (b) return c;', 'if (a || b) return c;\n'],
    ['if (a) throw c; if (b) throw c;', 'if (a || b) throw c;\n'],
    ['if (a) return; if (b) return;', 'if (a || b) return;\n'],
    ['if (a) return x; if (b) return y;', 'if (a) return x;\nif (b) return y;\n'],
    ['function run(){if (y) return; z()}', 'function run() {\n  y || z();\n}\n'],
    ['function run(){if (y) return; else z(); w()}', 'function run() {\n  y || (z(), w());\n}\n'],
  ]) assert.equal((await transform(source,syntax)).code,expected,source)
})

test('function tails stay distinct from blocks, try/finally, nested bodies and directive prologues',async () => {
  const src = [
    'export const events=[];',
    'export function f(flag){try { if(flag)return; events.push(1) } finally { events.push(2) } events.push(3)}',
    'export function g(flag){if(flag){events.push(4);return;} events.push(5)}',
    'export function h(x){if(x) if(false) events.push(6); return 7}',
    'export function k(x){if(x) throw "stop"; events.push(8);return 9}',
  ].join('\n')
  for (const minifyWhitespace of [false,true]) {
    const opts={...syntax,minifyWhitespace}
    const mod=await load((await transform(src,opts)).code)
    mod.f(true)
    mod.f(false)
    mod.g(true)
    mod.g(false)
    assert.equal(mod.h(true),7)
    assert.equal(mod.h(false),7)
    assert.throws(()=>mod.k(true),value=>value==='stop')
    assert.equal(mod.k(false),9)
    assert.deepEqual(mod.events,[2,1,2,3,4,5,8])
    const strict=await transform('function f(){"use strict"; x(); return this} function x(){} return f()',opts)
    assert.equal(new Function(strict.code)(),undefined)
    const sloppy=await transform('function f(){if(false) x(); "use strict"; return this} return f()',opts)
    assert.equal(new Function(sloppy.code)(),globalThis)
  }
})

test('module boundaries, direct eval and with preserve evaluation context',async () => {
  const mod = await transform('a(); import "dep"; b(); export { named }; function named(){}',syntax)
  assert.match(mod.code,/a\(\);\nimport "dep";\nb\(\);\nexport \{ named \};/)
  const direct=await transform('function f(){let n=40; eval("n += 2"); return n}return f()',syntax)
  assert.equal(new Function(direct.code)(),42)
  const dynamic=await transform('function f(o){with(o){if(ok)return value;return fallback}} return f({ok:1,value:42})',syntax)
  assert.equal(new Function(dynamic.code)(),42)
})

test('discarded branches cannot erase the only module marker or top-level await',async () => {
  const awaited=await transform('if (false) await missing(); export const n=42',syntax)
  assert.match(awaited.code,/await missing\(\)/)
  assert.equal((await load(awaited.code)).n,42)
  const meta=await transform('if (false) import.meta.url;',syntax)
  assert.match(meta.code,/import\.meta\.url/)
})

test('a run of expression statements preserves call order when the separators are combined',async () => {
  const src='export const calls=[];calls.push(1);calls.push(2);calls.push(3);calls.push(4);'
  const result=await transform(src,syntax)
  assert.equal(result.code,'export const calls = [];\ncalls.push(1), calls.push(2), calls.push(3), calls.push(4);\n')
  assert.deepEqual((await load(result.code)).calls,[1,2,3,4])
})
