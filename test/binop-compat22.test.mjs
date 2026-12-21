import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

test('binary operator groups disappear only on the associative side of the grammar',async()=>{
  for(const [input,expected] of [
    ['(a - b) - c','a - b - c;\n'],
    ['a - (b - c)','a - (b - c);\n'],
    ['a ** (b ** c)','a ** b ** c;\n'],
    ['(a ** b) ** c','(a ** b) ** c;\n'],
    ['a ??= (b ??= c)','a ??= b ??= c;\n'],
    ['(a instanceof b) instanceof c','a instanceof b instanceof c;\n'],
    ['a instanceof (b instanceof c)','a instanceof (b instanceof c);\n'],
    ['obj.instanceof(x)','obj.instanceof(x);\n'],
    ['a * (b + c)','a * (b + c);\n'],
    ['(a ?? b) && c','(a ?? b) && c;\n'],
    ['a ?? (b || c)','a ?? (b || c);\n'],
  ])assert.equal((await printParsed(input)).code,expected)
})

test('printing respects coercion, assignment order, unary powers and short-circuit effects',()=>{
  for(const minify of [false,true])for(const [src,expected] of [
    ['var a=5,b=3,c=2;return [(a-b)-c,a-(b-c)]',[0,4]],
    ['var a=2,b=3,c=2;return [(a**b)**c,a**(b**c),(-a)**(b**c)]',[64,512,-512]],
    ['var n=0,a=1,b=2; a ||= (b ||= ++n);return [n,a,b]',[0,1,2]],
    ['var i=0,x=[1,2];x[i++] += (x[i++] += 3);return [i,x[0],x[1]]',[2,6,5]],
    ['var x="", a={valueOf(){x+="a";return 1}}; var b=(a+2)+(x+="b",3);return [x,b]',['ab',6]],
    ['var a,b,c="x",d={x:1};for(a=(b=c in d);;)break;return [a,b]',[true,true]],
    ['var a=0,b=2,c=3;return [(a??b)&&c,(a||b)??c]',[0,2]],
  ])assert.deepEqual(Function(transformSync(src,{minify}).code)(),expected)
  assert.throws(()=>transformSync('-a ** (b ** c)'),SyntaxError)
  assert.throws(()=>transformSync('(a = b) = c'),SyntaxError)
})
