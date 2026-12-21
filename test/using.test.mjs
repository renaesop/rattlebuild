import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

test('using declarations accept only simple bindings and preserve lexical scope',()=>{
  for(const [input,expected] of [
    ['using x = a, y = b', 'using x = a, y = b;\n'],
    ['await using a=b', 'await using a = b;\n'],
    ['using\nx = y','using;\nx = y;\n'],
    ['using [x] = y', 'using[x] = y;\n'],
    ['function f(){ using file = open(); return file.read() }', 'function f() {\n  using file = open();\n  return file.read();\n}\n'],
    ['async function f(){await using file=open()}', 'async function f() {\n  await using file = open();\n}\n'],
    ['for (using x of xs) use(x)', 'for (using x of xs) use(x);\n'],
    ['for (using of xs) use(using)', 'for (using of xs) use(using);\n'],
  ]) assert.equal(transformSync(input).code,expected)
  assert.equal(transformSync('using x: Resource = open()', {loader:'ts',minify:true}).code,'using x=open();\n')
  assert.equal(transformSync('for await(await using r of files) read(r)',{minify:true}).code,'for await(await using r of files)read(r);\n')
  assert.throws(()=>buildSync({files:{'a.js':'await using f=open()'},entryPoints:['a.js']}),/Asynchronous modules/)
})

test('using declarations reject invalid binding lists, loop heads and await contexts',()=>{
  for(const [source,message] of [
    ['using x','The declaration "x" must be initialized'],
    ['using x=y, z','The declaration "z" must be initialized'],
    ['using x=y, [z]=w','Expected identifier but found "["'],
    ['export using x=y','Unexpected "using"'],
    ['for(using x in xs) {}','"using" declarations are not allowed here'],
    ['for(using x=y of xs) {}','for-of loop variables cannot have an initializer'],
    ['for(await using x in xs) {}','"await using" declarations are not allowed here'],
    ['for await(using\nx of y) {}','Expected "of" but found "x"'],
  ]) assert.throws(()=>transformSync(source),{name:'SyntaxError',message})
  for(const source of ['function f(){await using a=b}', 'if (ok) using x=open()', 'await\nusing x=open()',
    'function f(){for await (using x of xs) {}}','using a = b, a = c','const f=()=>{await using a=b}', 'for (using x, y of xs) {}']) {
    assert.throws(()=>transformSync(source),SyntaxError,source)
  }
})

test('nullish initializers can discard only synchronous disposal, keeping evaluation and precedence',()=>{
  const syntax={minifySyntax:true}
  assert.equal(transformSync('using x = (log(), null)',syntax).code,'const x = (log(), null);\n')
  assert.equal(transformSync('using x = undefined',syntax).code,'const x = void 0;\n')
  assert.equal(transformSync('await using x = null',syntax).code,'await using x = null;\n')
  assert.equal(transformSync('using x = undefined?.open()',syntax).code,'using x = (void 0)?.open();\n')
  assert.equal(transformSync('using x = undefined ** 2',syntax).code,'using x = (void 0) ** 2;\n')
  assert.match(transformSync('function f(undefined){using x=undefined}',syntax).code,/using x = undefined;/)
  assert.match(transformSync('using x = (get)(a, null)',syntax).code,/using x = /)
  assert.equal(transformSync('using x = undefined.foo').code,'using x = undefined.foo;\n')
})
