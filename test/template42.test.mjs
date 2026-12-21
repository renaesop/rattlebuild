import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync,buildSync} from '../index.mjs'

test('script end tags in tagged fragments are safe to inline without changing raw strings',()=>{
  const source='var prev;var o={tag:function(a,n){var same=prev===a;prev=a;return [this===o,same,a[0],a.raw[0],n,a[1],a.raw[1],a!==a.raw,Object.isFrozen(a),Object.isFrozen(a.raw)]}};'+
    'function read(n){return o.tag\x60a\\n\x24{n}</sCrIpT>\x60}read(1);return read(2)'
  for(const target of ['esnext','es2016','es5']) for(const minify of [false,true]){
    const {code}=transformSync(source,{target,minify})
    assert.doesNotMatch(code,/<\/script/i)
    assert.deepEqual(Function(code)(),[true,true,'a\n','a\\n',2,'</sCrIpT>','</sCrIpT>',true,true,true])
  }
  const tagged='return String.raw\x60</SCRIPT>\x60'
  assert.match(transformSync(tagged,{platform:'node'}).code,/String\.raw\x60<\/SCRIPT>/)
  assert.match(transformSync(tagged,{supported:{'inline-script':false}}).code,/String\.raw\x60<\/SCRIPT>/)
  assert.doesNotMatch(transformSync(tagged,{platform:'node',supported:{'inline-script':true}}).code,/<\/script/i)
  const result=buildSync({bundle:true,format:'esm',entryPoints:['a.js'],files:{'a.js':'export const text=String.raw\x60</script>\x60'},write:false})
  assert.doesNotMatch(result.outputFiles[0].text,/<\/script/i)
})

test('one helper caches distinct sites and does not capture local Object, helper or cache names',()=>{
  const source='"use strict";var _a=4,__template=12;function read(Object){function tag(s){return s}return [tag\x60a\x60,tag\x60a\x60,tag\x60\\u\x60]}'+
    'var a=read(null),b=read(3);return [a[0]===b[0],a[0]!==a[1],a[1]!==a[1].raw,a[2][0],a[2].raw[0],_a,__template,Object.keys(a[0]),this===undefined]'
  for(const minify of [false,true]){
    const {code}=transformSync(source,{target:'es5',minify})
    assert.deepEqual(Function(code)(),[true,true,true,undefined,'\\u',4,12,['0'],true])
  }
})

test('tag arguments preserve nested evaluation, abrupt completion and constructor binding',()=>{
  const source='var log=[];function inner(s,n){log.push(s.raw[0]);return n}'+
    'var obj={get t(){log.push(1);return function(s,v){log.push(this===obj,s[0],v);return function C(){this.v=v}}}};'+
    'var x=new obj.t\x60</script>\x24{inner\x60</SCRIPT>\x24{2}\x60}\x60;return [log,x.v]'
  for(const target of ['esnext','es5']) {
    const {code}=transformSync(source,{target})
    assert.doesNotMatch(code,/<\/script/i)
    assert.deepEqual(Function(code)(),[[1,'</SCRIPT>',true,'</script>',2],2])
  }
  const abrupt='var n=0;function stop(){throw 7}function tag(){n++}try{tag\x60</script>\x24{stop()}\x24{++n}\x60}catch(e){return [e,n]}'
  assert.deepEqual(Function(transformSync(abrupt).code)(),[7,0])
  assert.throws(()=>transformSync('tag\x60</script>\x24{,1}\x60'),SyntaxError)
})

test('native printer distinguishes omitted, imported and linked runtime code',async()=>{
  assert.equal((await printParsed('tag\x60a\x24{x}b\x60',{target:'es5'})).code,
    'var _a;\ntag(_a || (_a = __template(["a", "b"])), x);\n')
  assert.equal((await printParsed('tag\x60\\u\x24{x}\x60',{target:'es5'})).code,
    'var _a;\ntag(_a || (_a = __template([void 0, ""], ["\\\\u", ""])), x);\n')
  assert.equal((await printParsed('tag\x60</ScRiPt>\x60',{},{runtimeImports:true})).code,
    'import { __template } from "<runtime>";\nvar _a;\ntag(_a || (_a = __template(["<\\/ScRiPt>"])));\n')
  assert.doesNotMatch(transformSync('tag\x60a\x60',{target:'es5'}).code,/<runtime>/)
})

test('closing JSX elements do not trigger lowering of unrelated templates',async()=>{
  const options={loader:'jsx',jsx:'preserve'}
  const source='<a b={\x60"\x60}></a>'
  assert.equal((await printParsed(source,options,{runtimeImports:true})).code,'<a b={\x60"\x60} />;\n')
  assert.equal(transformSync(source,options).code,'<a b={\x60"\x60} />;\n')
})
