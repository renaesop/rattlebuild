import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transform} from '../index.mjs'

const print = async (source,minifySyntax=true) => (await printParsed(source,{minifySyntax})).code
const evaluate = async (source,expected) => {
  for (const minifySyntax of [false,true]) for (const minifyWhitespace of [false,true]) {
    const out = await transform(source,{minifySyntax,minifyWhitespace})
    assert.deepEqual(Function(out.code)(),expected,out.code)
  }
}

test('string concatenation folds primitive conversions in both print modes',async()=>{
  for (const syntax of [false,true]) {
    assert.equal(await print("x='' + true",syntax),'x = "true";\n')
    assert.equal(await print("x='' + 12_345n",syntax),'x = "12345";\n')
    assert.equal(await print("return null+''",syntax),'return "null";\n')
    assert.equal(await print("return typeof missing + ''",syntax),'return typeof missing;\n')
    assert.equal(await print("return '' + typeof missing",syntax),'return typeof missing;\n')
  }
  await evaluate("function f(undefined){return undefined+''}return f(3)",'3')
  await evaluate("let n=0; const x={[Symbol.toPrimitive](hint){n++;return hint}};return [x+'',n]",['default',1])
  await evaluate("let n=0;return [typeof ++n+'',n]",['number',1])
  assert.throws(Function(await print("return Symbol('x')+''")),TypeError)
  assert.throws(Function(await print("return ''+typeof x;let x")),ReferenceError)
})

test('conditional simplification selects shared branches without repeating reads',async()=>{
  assert.equal(await print('a?b:c?b:d'),'a || c ? b : d;\n')
  assert.equal(await print('a?b?c:d:d'),'a && b ? c : d;\n')
  assert.equal(await print('a?b||c:c'),'a && b || c;\n')
  assert.equal(await print('a?c:b&&c'),'(a || b) && c;\n')
  assert.equal(await print('a?(b,c):c'),'a && b, c;\n')
  assert.equal(await print('a?c:(b,c)'),'a || b, c;\n')
  assert.equal(await print('f(test?0:0)'),'f((test, 0));\n')
  await evaluate('let a=0,b=1,c=2,d=3;return [a?b:c?b:d,a?b?c:d:d,a?b||c:c,a?c:b&&c]',[1,3,2,2])
  await evaluate('let n=0,t=1,o={get a(){return ++n}};return [o.a?o.a:t,n]',[2,2])
  await evaluate('let n=0,f=x=>x;return [f(n++?0:0),n]',[0,1])
  assert.throws(Function(await print('function f(x){}f(missing?0:0)')),ReferenceError)
})

test('truth-only contexts can discard redundant double negations',async()=>{
  assert.equal(await print('if(!!x || !!y)throw 1'),'if (x || y) throw 1;\n')
  assert.equal(await print('if(!!x && !!y)throw 1'),'if (x && y) throw 1;\n')
  assert.equal(await print('if(!!x ? !!y : !!z)throw 1'),'if (x ? y : z) throw 1;\n')
  assert.equal(await print('!!!x ? f() : g()'),'x ? g() : f();\n')
  await evaluate('let n=0; if(!!n++ || !!n++) n+=3;return [n,!!n || !!n++]',[5,true])
  await evaluate('let x=0; if(!!x===false)x++;return x',1)
})

test('inverted empty branches keep abrupt completion and dangling else behavior',async()=>{
  assert.equal(await print('if(a){}else throw b'),'if (!a)\n  throw b;\n')
  assert.equal(await print('if(!a){}else throw b'),'if (a)\n  throw b;\n')
  assert.equal(await print('a();if(b)throw c'),'if (a(), b) throw c;\n')
  await evaluate('let n=0;function f(t){if(t){}else return n++;return ++n}return [f(0),f(1),n]',[0,2,2])
  await evaluate('let x=0;if(false)if(true){}else throw 1;else x=2;return x',2)
  assert.throws(Function(await print('if(0){}else throw Error("marker")')),/marker/)
})

test('discarded comparisons retain primitive conversions and exceptions',async()=>{
  assert.equal(await print("a+''==b+''"),'a + "", b + "";\n')
  assert.equal(await print("a+''!=(b|c)"),'a + "", b | c;\n')
  await evaluate('let s="",a={valueOf(){s+="a";return 1}},b={valueOf(){s+="b";return 2}};a+""==b+"";return s','ab')
  await evaluate('let n=0,x={valueOf(){n++;return 1}};x==1;return n',1)
  assert.throws(Function(await print('Symbol()+""==2+""')),TypeError)
  assert.throws(Function(await print('typeof x=="x";let x')),ReferenceError)
})

test('pure annotations remove calls while preserving argument evaluation order',async()=>{
  assert.equal(await print('/* @__PURE__ */ console.log(1,foo(),bar())'),'foo(), bar();\n')
  assert.equal(await print('/* @__PURE__ */ new TestCase(1,foo(),bar())'),'foo(), bar();\n')
  assert.equal(await print('let x=(/* @__PURE__ */ foo(bar),2)'),'let x = (bar, 2);\n')
  await evaluate('let n=0;function pure(){} /* @__PURE__ */ pure(n++,++n);return n',2)
  await evaluate('let n=0;function pure(){} /* @__PURE__ */ pure(...[n++]);return n',1)
  assert.throws(Function(await print('function pure(){} /* @__PURE__ */ pure(missing)')),ReferenceError)
})

test('decorator printing keeps chained decorators and member names separate',async()=>{
  assert.equal(await print('@(true) class Foo {}',false),'@(true) class Foo {\n}\n')
  assert.equal(await print('@(null) class Foo {}',false),'@(null) class Foo {\n}\n')
  assert.equal(await print('export default @x class Foo {}',false),'@x export default class Foo {\n}\n')
  assert.equal(await print('@x @y class Foo {}',false),'@x @y class Foo {\n}\n')
  assert.equal(await print('@a()\n@(b)\nclass Foo {}',false),'@a()\n@b\nclass Foo {\n}\n')
  assert.equal(await print('class Foo { @x [name]() {} }',false),'class Foo {\n  @x [name]() {\n  }\n}\n')
})

test('only recent initialized lexical bindings can safely share conditional calls',async()=>{
  assert.equal(await print('let a,b;a?b(c):b(d)'),'let a, b;\nb(a ? c : d);\n')
  assert.equal(await print('let a,b;a?b(a):b(c)'),'let a, b;\nb(a || c);\n')
  assert.equal(await print('let a,b;a?b(...c):b(...a)'),'let a, b;\nb(...a && c);\n')
  assert.equal(await print('let a,b;a?b(c,0):b(d,0)'),'let a, b;\nb(a ? c : d, 0);\n')
  await evaluate('let out=0;function f(v){out=v}let a=1,b=f;a?b(a):b(missing);return out',1)
  await evaluate('let out=0;function f(v){out=v}let a=0,b=f;a?b(missing):b(a);return out',0)
  await evaluate('let n=0,o={get a(){return n++},get b(){n+=10;return ()=>{}}};o.a?o.b(1):o.b(2);return n',11)
  assert.throws(Function(await print('let a,b; a?b(0):b(missing)')),ReferenceError)
})

test('null checks on local primitives can become optional chains and coalescing',async()=>{
  assert.equal(await print('let a;return a!=null?a.b.c[d](e):undefined'),'let a;\nreturn a?.b.c[d](e);\n')
  assert.equal(await print('let a;return null==a?undefined:a[x]'),'let a;\nreturn a?.[x];\n')
  assert.equal(await print('let a;return a!=null?a(x):undefined'),'let a;\nreturn a?.(x);\n')
  assert.equal(await print('let a;x=a==null?b:a'),'let a;\nx = a ?? b;\n')
  await evaluate('let a;return a!=null?a(missing):undefined',undefined)
  await evaluate('let a="xyz";return a!=null?a["length"]:undefined',3)
  await evaluate('let a="ab";return a!=null?a.toUpperCase():undefined','AB')
  await evaluate('let a=0;return a==null?missing:a',0)
  await evaluate('function f(undefined){let a;return a==null?undefined:a.x}return f(7)',7)
  await evaluate('let n=0,o={get a(){return ++n===1?{}:{x:n}}}; return o.a!=null?o.a.x:undefined',2)
})

test('target-aware simplification introduces neither optional calls nor coalescing before ES2020', async()=>{
  for (const [source,legacy,modern] of [
    ['let a;return a!=null?a.b:undefined','let a;\nreturn a != null ? a.b : void 0;\n','let a;\nreturn a?.b;\n'],
    ['let a;return a!=null?a(x):undefined','let a;\nreturn a != null ? a(x) : void 0;\n','let a;\nreturn a?.(x);\n'],
    ['let a;return a==null?b:a','let a;\nreturn a == null ? b : a;\n','let a;\nreturn a ?? b;\n'],
  ]) {
    assert.equal((await printParsed(source,{minifySyntax:true,target:'es2019'})).code,legacy)
    assert.equal((await printParsed(source,{minifySyntax:true,target:'es2020'})).code,modern)
  }
})
