import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const code = (source,minifySyntax=true,minifyWhitespace=false) =>
  transformSync(source,{minifySyntax,minifyWhitespace}).code

function run(source,expected) {
  for (const syntax of [true,false]) for (const compact of [true,false]) {
    const output = code(source,syntax,compact)
    assert.deepEqual(Function(output)(),expected,output)
  }
}

test('unary plus folds decimal strings and empty intrinsic literals in both print modes',()=>{
  for (const syntax of [true,false]) {
    assert.equal(code("x=+'-42'",syntax),'x = -42;\n')
    assert.equal(code("x=+''",syntax),'x = 0;\n')
    assert.equal(code('x=+[]',syntax),'x = 0;\n')
    assert.equal(code('x=+{}',syntax),'x = NaN;\n')
    assert.equal(code('x=+/a/gi',syntax),'x = NaN;\n')
    assert.equal(code('x=+[42]',syntax),'x = +[42];\n')
  }
  run("return [(+'-2')**2, 5-+'-2']",[4,7])
  run("return [+'-0',+'1e-3',+[],+{},+/z/]",[-0,0.001,0,NaN,NaN])
})

test('unary conversion preserves hooks, throws, and the value of shadowed NaN',()=>{
  run('let n=0;return [+{valueOf(){n++;return 42}},n]',[42,1])
  run('function f(NaN){return [+{},+/x/,NaN]} return f(7)',[NaN,NaN,7])
  run('return delete (+{})',true)
  for (const syntax of [true,false]) {
    assert.throws(()=>Function(code('return +/(/',syntax)),SyntaxError)
    assert.throws(Function(code('return +1n',syntax)),TypeError)
    assert.throws(Function(code('return +Symbol()',syntax)),TypeError)
    assert.match(code('function f(){Array.prototype.valueOf=other;return +[]}',syntax),/\+\[\]/)
  }
})

test('comparison relaxation requires two string results and retains assignment effects',()=>{
  assert.equal(code("return 'number' === typeof x"),'return typeof x == "number";\n')
  assert.equal(code("return (a+'x') !== 'bx'"),'return a + "x" != "bx";\n')
  assert.equal(code("return (a+='x') === 'bx'"),'return (a += "x") == "bx";\n')
  run("let n='';let o={get a(){n+='r';return 'b'},set a(v){n+=v}};return [(o.a+='x')==='bx',n]",[true,'rbx'])
  run("function f(a){return [(a+1)==='2',(a+1)==='11']}return [f(1),f('1')]",[[false,false],[false,true]])
  assert.throws(Function(code("return (Symbol()+'x') === 'x'")),TypeError)
})

test('sequence relocation preserves coercion, short-circuiting, and BigInt type',()=>{
  assert.equal(code('return -(a,b)'),'return a, -b;\n')
  assert.equal(code('return void(a,b)'),'return a, void b;\n')
  assert.equal(code('(a,b) && c'),'a, b && c;\n')
  assert.equal(code('return (a,~1n)!==-1'),'return a, ~1n !== -1;\n')
  run('let n=0;let o={valueOf(){return ++n}};function f(a,b){return -(a,b)} return [f(++n,o),n]',[-2,2])
  run('let a=1,b=0,c=0;(a,b)&&++c;return c',0)
  run('function f(a,b,c){if(a)return +(b,c);return -1}return [f(false,1,2),f(true,1,2)]',[-1,2])
  run('let n=0;false && (++n,++n);return n',0)
  run('let a=0,b=1;return [(a,-1n)!==-1, -((a,b)+2), (a,b+1)*3]',[true,-3,6])
  assert.throws(Function(code('return +(missing,1n)')),ReferenceError)
  assert.throws(Function(code('return +(0,1n)')),TypeError)
})

test('typeof needs a value barrier for unresolved references and preserves TDZ',()=>{
  assert.equal(code('return typeof (true && local);var local'),'return typeof local;\nvar local;\n')
  assert.equal(code('return typeof (1, local);var local'),'return typeof local;\nvar local;\n')
  run('function f(){return typeof (0,x);var x} return f()','undefined')
  run('let x=1;return [delete(0,x),x]',[true,1])
  for (const syntax of [true,false]) {
    assert.throws(Function(code('return typeof (true && missing);function f(){var missing}',syntax)),ReferenceError)
    assert.throws(Function(code('return typeof (0,x);let x',syntax)),ReferenceError)
  }
})
