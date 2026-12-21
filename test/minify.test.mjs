import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { build, transform, transformSync } from '../index.mjs'

const syntax = {minifySyntax:true}
const cli = (...args) => execFileSync(process.execPath,['bin/rattlebuild.mjs',...args],{input:'const value = true',encoding:'utf8'})
test('syntax and whitespace options are independent for API and CLI', async () => {
  const source = 'const value = true'
  assert.equal((await transform(source,syntax)).code, 'const value = !0;\n')
  assert.equal(transformSync(source,{minify:true}).code,'const value=!0;\n')
  assert.equal(transformSync(source,{minify:true,minifySyntax:false}).code,'const value=true;\n')
  assert.equal(transformSync(source,{minify:true,minifyWhitespace:false}).code,'const value = !0;\n')
  assert.equal(cli('--minify-syntax'),'const value = !0;\n')
  assert.equal(cli('--minify-whitespace'),'const value=true;\n')
  assert.equal(cli('--minify','--minify-syntax=false'),'const value=true;\n')
  assert.equal(cli('--minify'),'const value=!0;\n')
  for (const key of ['minify','minifySyntax','minifyWhitespace']) {
    for (const v of [null, 1, 'true']) {
      await assert.rejects(transform(source,{[key]:v}),/boolean/)
      await assert.rejects(build({files:{'a.js':source},entryPoints:['a.js'],[key]:v}),/boolean/)
    }
  }
})

test('syntax respects property names, precedence, binding positions and JSX options',async () => {
  const src = 'const o={true: false, false:true, undefined: 5}; return [o.true,o.false,o.undefined,true ** 2,false.toString(),true["toString"]()]'
  const {code} = await transform(src,syntax)
  assert.match(code, /true: !1/)
  assert.match(code, /\(!0\) \*\* 2/)
  assert.deepEqual(new Function(code)(), [false,true,5,1,'false','true'])
  const jsx = await transform('const view: any = <A enabled />',{...syntax,loader:'tsx',jsxFactory:'h'})
  assert.match(jsx.code,/h\(A, \{ enabled: !0 \}\)/)
  const ts = 'const x: boolean = true;\n'
  assert.equal((await transform(ts,{loader:'ts',...syntax,preserveFormatting:true})).code,'const x = true;\n')
  const map = await transform(ts,{loader:'ts',...syntax,sourcemap:true})
  assert.equal(map.code,'const x = !0;\n')
  assert.deepEqual(JSON.parse(map.map).sourcesContent,[ts])
})

test('both phases of a bundle and stdin use the requested minification options',async () => {
  const files = {'entry.js':'import {ok} from "./dep"; export const value=ok;', 'dep.js':'export const ok=true;'}
  for (const treeShaking of [true,false]) {
    const {outputFiles} = await build({files,entryPoints:['entry.js'],...syntax,treeShaking})
    assert.match(outputFiles[0].text,/ok = !0;/)
    assert.equal((await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))).value,true)
  }
  const {outputFiles} = await build({stdin:{contents:'var ok=false'},minifyWhitespace:true,...syntax})
  assert.equal(outputFiles[0].text,'var ok=!1;')
})

test('eliminating unused values preserves references, eval, abrupt completions and directives',async () => {
  for (const [source, expected] of [
    ['let x = (2, y.z)()', 'let x = (0, y.z)();\n'],
    ['let x = (true && y.z)()', 'let x = (0, y.z)();\n'],
    ['let x = (1 ? y : z)()', 'let x = y();\n'],
    ['let x = (3, 6)', 'let x = 6;\n'],
    ['delete (2, x?.[y])', 'delete (0, x?.[y]);\n'],
    ['delete (x.y)', 'delete x.y;\n'],
    ["0; 'abc'", ''],
    ['foo, 123, bar', 'foo, bar;\n'],
    ['!x', 'x;\n'],
    ['void f()', 'f();\n'],
  ]) assert.equal((await transform(source,syntax)).code,expected,source)
  for (const minifyWhitespace of [true,false]) {
    const compile = input => transform(input,{...syntax,minifyWhitespace}).then(r=>new Function(r.code))
    const f = await compile('"use strict"; const o={m(){return this},x:7};delete (0||o.x);return [o.x,(true&&o.m)(),(0?1:o.m)(),((1,o.m))(),(1,o.m)?.()]')
    assert.deepEqual(f(),[7,undefined,undefined,undefined,undefined])
    assert.equal((await compile('const localSentinel=1;return (true&&eval)("typeof localSentinel")'))(),'undefined')
    assert.equal((await compile('0;"use strict";return this'))(),globalThis)
    assert.equal((await compile('"use strict";return this'))(),undefined)
    assert.throws(await compile('return typeof (1,missingName)'),ReferenceError)
    assert.throws(await compile('typeof x; let x=0'),ReferenceError)
    assert.throws(await compile('const a=null;return (1,a?.b).c'),TypeError)
    assert.equal((await compile('let n=0; !++n; void ++n; !++n&&++n; return n'))(),3)
  }
})

test('computed object keys retain prototype and evaluation semantics',async () => {
  const {code} = await transform('const o={["value"]: 3, ["__proto__"]: 4, get ["name"](){return "ok"}};return [o.value,o.__proto__,o.name,Object.getPrototypeOf(o)===Object.prototype]',syntax)
  assert.match(code,/value: 3/)
  assert.match(code,/\["__proto__"\]/)
  assert.deepEqual(new Function(code)(),[3,4,'ok',true])
})

test('short circuits and group simplification preserve syntactic module markers',async () => {
  for(const source of ['const x = false && await missing()', 'const x = true || import.meta.url',
    'const x = (true ? y : import.meta)', '(() => import.meta.url)']) {
    assert.match((await transform(source,syntax)).code, /await missing\(\)|import\.meta/)
  }
})

test('folding a non-finite number under delete cannot create an identifier reference',async () => {
  const values = 'return [delete (0 / 0), delete (+NaN), delete (1 && NaN), delete ((0 || NaN)), delete (false || undefined), delete (1 / 0)]'
  for (const options of [{},syntax,{minify:true}]) {
    for (const strict of ['', '"use strict";']) {
      const {code} = await transform(strict+values,options)
      assert.deepEqual(new Function(code)(), [true,true,true,true,true,true],code)
    }
  }
})
