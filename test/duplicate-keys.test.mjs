import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('literal prototype setters are unique, ordinary __proto__ properties are independent',()=>{
  for(const src of ['({__proto__: 1, __proto__: 2})','({__proto__: 1, "__pr\\u006fto__": 2})']){
    assert.throws(()=>transformSync(src),e=>{
      const [d]=e.errors
      assert.equal(d.text,'Cannot specify the "__proto__" property more than once per object')
      assert.equal(d.notes[0].text,'The earlier "__proto__" property is here:')
      assert.deepEqual([d.location.column,d.notes[0].location.column],[16,2])
      return true
    })
  }
  for(const src of ['({__proto__:x,__proto__:y}=v)','({__proto__,__proto__:x})',
    '({__proto__:x,["__proto__"]:y})','({__proto__:x,get __proto__(){}})',
    '({__proto__:x,__proto__(){}})']){
    assert.deepEqual(transformSync(src,{minifySyntax:true}).warnings,[],src)
  }
})

test('object diagnostics compare decoded static names separately for each literal',()=>{
  const src='({x:1, "\\x78":2, nested:{x:1}, ...other, x:3})'
  const {warnings}=transformSync(src,{minify:true})
  assert.deepEqual(warnings.map(d=>[d.id,d.location.column,d.notes[0].location.column]),[
    ['duplicate-object-key',7,2],['duplicate-object-key',41,7]])
  assert.equal(warnings[0].text,'Duplicate key "x" in object literal')
  assert.equal(warnings[0].notes[0].text,'The original key "x" is here:')
  assert.deepEqual(transformSync('({x:a,x:b}=pair)').warnings,[])
  assert.deepEqual(transformSync('({x:1,[x]:2})').warnings,[])
  assert.equal(transformSync('({constructor(){},constructor(){}})').warnings.length,1)
  assert.equal(transformSync('({x:1,["x"]:2})').warnings.length,1)
  assert.equal(transformSync('({x, x})',{logOverride:{'duplicate-object-key':'silent'}}).warnings.length,0)
})

test('class static names and instance names have separate getter and setter pairs',()=>{
  const good='class A{ get x(){} set x(v){} static x; }'
  assert.deepEqual(transformSync(good).warnings,[])
  const src='class A{ static get x(){} static set x(v){} static get x(){} }'
  const {warnings:[d]}=transformSync(src)
  assert.equal(d.text,'Duplicate member "x" in class body')
  assert.equal(d.id,'duplicate-class-member')
  assert.equal(d.notes[0].text,'The original member "x" is here:')
  assert.throws(()=>transformSync(src,{logOverride:{'duplicate-class-member':'error'}}),/Duplicate member/)
  assert.deepEqual(transformSync('({get x(){},set x(v){}})').warnings,[])
  assert.equal(transformSync('({set x(v){},get x(){},set x(v){}})').warnings.length,1)
})

test('JSX checks duplicate attributes before automatic runtime key extraction',()=>{
  for(const jsx of ['transform','automatic','preserve']){
    const {warnings:[w]}=transformSync('<Tag a={1} {...p} a={2}/>',{loader:'jsx',jsx})
    assert.equal(w.text,'Duplicate "a" attribute in JSX element')
    assert.equal(w.id,'duplicate-object-key')
    assert.equal(w.notes[0].text,'The original "a" attribute is here:')
    assert.deepEqual([w.location.column,w.notes[0].location.column],[18,5])
    assert.equal(transformSync('<Tag a={<B a/>}/>',{loader:'jsx',jsx}).warnings.length,0)
  }
})

test('string property minification only shortens canonical safe keys',()=>{
  assert.equal(transformSync('x={"0":a,"123":b,"01":c,"-0":d,"2147483648":e}',{minifySyntax:true}).code,
    'x = { 0: a, 123: b, "01": c, "-0": d, "2147483648": e };\n')
})

test('identifier names can be property names without being shorthand references',()=>{
  for(const src of ['({if})','({`key`})','({get *x(){}})','({set x:1})','({get async x(){}})','({async\nx(){}})']){
    assert.throws(()=>transformSync(src),SyntaxError,src)
  }
  for(const src of ['({if:1})','({if(){}})','({get\nx(){}})','({set(v){}})','({async *x(){}})','({static,let})']){
    assert.doesNotThrow(()=>transformSync(src),src)
  }
})
