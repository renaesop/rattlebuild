import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(src,options={})=>transformSync(src,{minifySyntax:true,...options}).code
function check(src,expected) {
  for(const minifyWhitespace of [false,true]) {
    const code=print(src,{minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('unused catch parameters depend on the target and surviving handler reads',()=>{
  assert.equal(print('try{run()}catch(reason){fallback()}'),'try {\n  run();\n} catch {\n  fallback();\n}\n')
  assert.equal(print('try{throw 1}catch(problem){0&&write(problem)}'),'try {\n  throw 1;\n} catch {\n}\n')
  assert.equal(print('try{run()}catch(e){}',{target:'es2018'}),'try {\n  run();\n} catch (e) {\n}\n')
  assert.match(print('try{run()}catch(e){}',{supported:{'optional-catch-binding':false}}),/catch \(e\)/)
  assert.doesNotMatch(print('if(ok)try{run()}catch(e){}else eval("e")'),/catch \(/)
  assert.throws(()=>print('try{run()}catch(x){let x}'),SyntaxError)
})

test('catch environments preserve patterns, closures, dynamic reads and writes',()=>{
  check('let n=0;try{throw {get value(){return ++n}}}catch({value}){}return n',1)
  check('let read;try{throw 42}catch(e){read=()=>e}return read()',42)
  check('try{throw 42}catch(e){return eval("e")}',42)
  check('var reason=7;try{throw 1}catch(reason){var reason=2}return reason',7)
  check('try{throw 42}catch(e){return \\u0065}',42)
  check('try{throw 7}catch(e){try{throw 8}catch(f){return [e,f]}}',[7,8])
})

test('a loop or label cannot take an else belonging to its parent',()=>{
  for(const [source,head] of [['while(1)','for (; ; )'],['for(;;)','for (; ; )'],['for(k in obj)','for (k in obj)'],
    ['for(k of obj)','for (k of obj)'],['with(obj)','with (obj)']]) {
    assert.equal(print('if(a)'+source+'{if(b)return c}else return d'),
      'if (a) {\n  '+head+'\n    if (b) return c;\n} else return d;\n')
  }
  assert.equal(print('if(a)out:{if(b)break out}else return d'),
    'if (a) {\n  out:\n    if (b) break out;\n} else return d;\n')
  for(const body of ['for(let i=0;i<1;i++)','while(n++<1)','for(let k in {a:1})','for(let k of [1])','with({})']){
    check('function f(a,b){let n=0;if(a)'+body+'{if(b)return 1}else return 2;return 3}return [f(0,0),f(1,0),f(1,1)]',[2,3,1])
  }
  check('function f(a,b){if(a)out:{if(b)break out}else return 2;return 3}return [f(0,0),f(1,0),f(1,1)]',[2,3,3])
})

test('only dead labels disappear and a required empty statement survives',()=>{
  assert.equal(print('out:break out'),'')
  assert.equal(print('top:while(next()) inner:{break inner;bad()}'),'for (; next(); ) ;\n')
  assert.equal(print('top:while(next()) inner:{break top;bad()}'),'top: for (; next(); ) break top;\n')
  assert.equal(print('a:{b:{c:{run();break a}}}'),'a: {\n  run();\n  break a;\n}\n')
  assert.equal(print('outer:{inner:{try{while(1){break outer}}catch{break inner}}}'),
    'outer:\n  inner:\n    try {\n      for (; ; )\n        break outer;\n    } catch {\n      break inner;\n    }\n')
  check('let n=0;top:while(n++<4)inner:{break top;fail()}return n',1)
  check('let n=0;while(n++<4)inner:{break inner;fail()}return n',5)
  check('let n=0;outer:{try{n++;break outer}finally{n*=5}n++}return n',5)
  check('let n=1;dead:{let n=2;n++}return n',1)
  assert.throws(()=>print('label:{continue label}'),/Cannot continue/)
})

test('simple loop bodies can shed braces without losing scope, ASI or dynamic lookup',()=>{
  assert.equal(print('while(1){var n}'),'for (; ; )\n  var n;\n')
  assert.equal(print('while(1){while(1){}}'),'for (; ; )\n  for (; ; )\n    ;\n')
  assert.equal(print('do{}while(a)'),'do\n  ;\nwhile (a);\n')
  assert.equal(print('with(obj)while(i)y(undefined);z(undefined)'),'with (obj) for (; i; ) y(undefined);\nz(void 0);\n')
  check('let i=0,v=2;while(i++<2){let v=1}return v',2)
  check('let i=0;while(i++<1){var n=41}(function(){n++})();return n',42)
  check('let n=0;do{}while(++n<2);return n',2)
  check('let values=[];with({undefined:42,i:1})while(i--)values.push(undefined);return values',[42])
})

test('a for initializer runs once before testing, and never absorbs lexical declarations',()=>{
  assert.equal(print('var n;while(1);'),'for (var n; ; ) ;\n')
  assert.equal(print('var n;for(var i;;);'),'for (var n, i; ; ) ;\n')
  assert.equal(print('start();while(1);'),'for (start(); ; ) ;\n')
  assert.equal(print('start();for(open();;);'),'for (start(), open(); ; ) ;\n')
  assert.equal(print('let n;while(1);'),'let n;\nfor (; ; ) ;\n')
  check('let out=[];out.push(1);for(out.push(2);out.length<3;)out.push(3);return out',[1,2,3])
  check('let i=4,log=[];log.push(i);for(let i=0;i<1;i++)log.push(i);return log',[4,0])
  check('let r="";("k" in {k:1})&&(r+="y");while(false);return r','y')
  check('let n=0;var x=++n;for(var y=++n;n<3;n++);return [x,y,n]',[1,2,3])
})

test('an alternate break moves its test while preserving the body effects',()=>{
  assert.equal(print('for(;ok;){if(x)y();else break;z()}'),'for (; ok && x; ) {\n  y();\n  z();\n}\n')
  check('let n=0,log=[];for(;n++<4;){if(n<3)log.push(n);else break;log.push(10*n)}return [n,log]',[3,[1,10,2,20]])
})

test('constant switches retain labelled exits, fall-through and finally order',()=>{
  assert.equal(print('top:for(x of xs)switch(0){case 0:record();break top;default:miss();break top}'),
    'top: for (x of xs) switch (0) {\n  case 0:\n    record();\n    break top;\n}\n')
  assert.equal(print('for(x of xs)out:switch(1){case 0:miss();break out;default:record();break out}'),
    'for (x of xs) out: switch (1) {\n  default:\n    record();\n    break out;\n}\n')
  check('let log=[];out:for(let x of [1,2])try{switch(2){case 0:log.push(0);default:log.push(x);case 4:log.push(4);break out;case 5:log.push(5)}}finally{log.push(8)}return log',[1,4,8])
  check('let log=[];for(let x of [1,2])out:switch(0){case 0:log.push(x);break out;default:log.push(5)}return log',[1,2])
  check('let x=2;try{switch(1){case 1:return x;case 2:let x=3}}catch(e){return e.name}','ReferenceError')
})

test('switch simplification preserves selector side effects, strict equality and hoisted names',()=>{
  assert.equal(print('switch(x){case 0:a();break;case 1:case 2:default:b()}'),'x === 0 ? a() : b();\n')
  assert.equal(print('switch(2){case 0:var x=run();case 1:return x}'),'if (0)\n  var x;\n')
  assert.equal(print('before();switch(value){case key:return found}'),'if (before(), value === key)\n  return found;\n')
  check('let x="1",y=1;switch(x){case y:return 2}return 3',3)
  check('let n=0;switch(n){case 1:fail();break;case ++n:default:n++}return n',2)
  check('let n=0;switch(3){case 1:var x=++n;case 2:var {a:y}=missing}return [n,x,y]',[0,undefined,undefined])
  check('function f(t,value,key){let n=0;if(t){n++;switch(value){case key:return 40+n}}return n}return [f(0,1,1),f(1,0,1),f(1,1,1)]',[0,1,41])
})

test('unwrapping a compound statement preserves ASI after a thrown function or class',()=>{
  for(const expr of ['function(){}','class {}','()=>{}']) {
    check('let n=0;try{for(const flag of [true]){if(flag)throw '+expr+'}(function(){n++})()}catch(e){return [typeof e,n]}',['function',0])
    check('let n=0;try{for(const flag of [false]){if(flag)throw '+expr+'}(function(){n++})()}catch(e){return "fail"}return n',1)
  }
  check('let xs=[];for(let n of [1]){if(n)var f=function(){return n}}(function(){xs.push(f())})();return xs',[1])
})

test('an enclosing condition gates both the switch prefix and its comparison',()=>{
  assert.equal(print('if(t){before();switch(x){case y:return found}}'),'if (t && (before(), x === y))\n  return found;\n')
  assert.equal(print('if(t)try{throw 1}catch(e){}else eval("e")'),'if (t) try {\n  throw 1;\n} catch {\n}\nelse eval("e");\n')
  check('function f(t,x,y){if(t){x++;switch(x){case y:return 42}}return x}return [f(0,1,2),f(1,1,2),f(1,1,3)]',[1,42,2])
})
