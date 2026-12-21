import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(src,options)=>transformSync(src,options).code
function reject(src,text,column){
  assert.throws(()=>print(src),error=>{
    assert.equal(error.errors[0].text,text,src)
    if(column!==undefined)assert.equal(error.errors[0].location.column,column,src)
    return true
  })
}

test('loop heads with in or of require exactly one uninitialized declaration',()=>{
  for(const op of ['in','of']){
    for(const kind of ['var','let','const']){
      reject('for ('+kind+' x,y '+op+' data);','for-'+op+' loops must have a single declaration')
      for(const binding of ['x','[x]','{x}']){
        const src='for ('+kind+' '+binding+' = v '+op+' data);'
        if(kind!=='var'||op!=='in'||binding!=='x'){
          assert.throws(()=>Function(src),SyntaxError)
          reject(src,'for-'+op+' loop variables cannot have an initializer',src.indexOf('='))
        }
        assert.doesNotThrow(()=>Function(print('for ('+kind+' '+binding+' '+op+' data);')))
      }
    }
    for(const value of ['([])','({})','x+y','x,y','f()','x?.y','x++']){
      reject('for ('+value+' '+op+' data);','Invalid assignment target')
    }
  }
  reject('for (; in; ) ;','Unexpected "in"',7)
  reject('for await (async of => {} of xs);','Invalid assignment target')
  reject('for await (let x=0 of xs);','for-of loop variables cannot have an initializer')
})

test('missing initializers are checked after classifying the loop head',()=>{
  for(const src of ['const count','for(const count;;);','const a=0,count;']){
    reject(src,'The constant "count" must be initialized',src.indexOf('count'))
  }
  for(const src of ['const []','const {}','for(const {x};;);'])reject(src,'This constant must be initialized')
  for(const src of ['var [x];','let {x};','for(let [x];;);'])assert.throws(()=>print(src),SyntaxError)
  const src='let a=[];for(const {v=4} of [{},{v:7}])a.push(()=>v);return a.map(f=>f())'
  assert.deepEqual(Function(print(src))(),[4,7])
})

test('assignment patterns validate rest and parenthesized targets only in binding positions',()=>{
  for(const src of ['[x,...y,]=z','({x:[...y,z]}=o)','[[...x,y]]=z','for([{...x,y}] of z);']){
    reject(src,'Unexpected "," after rest pattern')
  }
  for(const src of ['[([])]=v','({x:({})}=v)','[1]=xs','({f(){}}=o)','[x+y]=xs','[...a=0]=xs']){
    reject(src,'Invalid assignment target')
  }
  for(const src of ['({x=1})','[x={y=z}]=values','({a={b=c}}=data)'])reject(src,'Unexpected "="')
  for(const src of ['([...x,]=[])=>x','({...x,}={})=>x'])reject(src,'Invalid binding pattern')
  for(const src of [
    '[x=[...a,b]]=c','[{...a,b}.k]=c','({x:[...a,b].k}=c)',
    '[obj[fn(...xs,1)]]=values','([obj.value=1]=arr)','[...[a,b]]=values',
  ])assert.doesNotThrow(()=>Function(print(src)),src)
})

test('contextual let, async and escaped of have distinct loop grammar',()=>{
  reject('for(async of items);','For loop initializers cannot start with "async of"')
  reject('for(let.name of items);','"let" must be wrapped in parentheses to be used as an expression here:')
  reject('for(async o\\u0066 []);','Expected ";" but found "o\\\\u0066"')
  reject('for await(async o\\u0066 []);','Expected "of" but found "o\\\\u0066"')
  assert.equal(print('for(\\u0061sync of list);'),'for ((async) of list) ;\n')
  assert.equal(print('for((let.x) of list);'),'for ((let).x of list) ;\n')
  assert.doesNotThrow(()=>Function(print('for(let in obj);for(let.x in obj);for(let=0;let<3;let++);')))
  assert.doesNotThrow(()=>Function(print('async function f(){for await(async of list);for(async of=>{};;);}')))
})

test('sloppy for-in initializer evaluates once and precedes the enumerable expression',()=>{
  assert.equal(print('for(var item=f() in xs);'),'item = f();\nfor (var item in xs) ;\n')
  assert.equal(print('for(var value=()=>source in data);'),'value = () => source;\nfor (var value in data) ;\n')
  const src='const order=[];for(var x=order.push("init") in (order.push("rhs"),{a:1,b:1}))order.push(x);return order'
  assert.deepEqual(Function(print(src))(),['init','rhs','a','b'])
  reject('"use strict";for(var x=0 in obj);','Variable initializers inside for-in loops cannot be used in strict mode')
  const guarded='let n=0;if(false)for(var k=++n in obj);return n'
  assert.equal(Function(print(guarded))(),0)
  const labelled='let n=0;label:for(var k=++n in {x:1})continue label;return n'
  assert.equal(Function(print(labelled))(),1)
  for(const minify of [false,true]) {
    const src='let n=0;function f(){for(var k=++n in {}){}return k}return [f(),n]'
    assert.deepEqual(Function(print(src,{minify}))(),[1,1])
  }
})

test('constant writes resolve the lexical loop binding without crossing shadowing scopes',()=>{
  for(const src of ['for(const x of xs)x++','for(const x in obj)x=2','for(const x=0;;++x);','const x=1;(x)+=2']){
    const {warnings}=transformSync(src)
    assert.deepEqual(warnings.map(w=>[w.id,w.text,w.location.column,w.notes[0].text,w.notes[0].location.column]),[
      ['assign-to-constant','This assignment will throw because "x" is a constant',src.lastIndexOf('x'),
        'The symbol "x" was declared a constant here:',src.indexOf('x')],
    ],src)
  }
  for(const src of [
    'for(const x of xs){let x=0;x++}',
    'for(const x of xs){function f(x){x++}use(x=>x++)}',
    'for(const x of xs){x.v++;obj[x]=1}',
    'for(const x of xs);let x=0;x++',
    'const x=1;try{}catch(x){x++}',
    'const x=1;with(obj){x=1}',
  ])assert.deepEqual(transformSync(src).warnings,[],src)
})

test('property names are distinct from binding identifiers in object patterns',()=>{
  for(const [src,token] of [
    ['let {name: if}=obj','if'],['var {...(rest)}=obj','('],['({(name)}=obj)','('],
    ['for(let {x:return} of list);','return'],
  ]){
    assert.throws(()=>Function(src),SyntaxError)
    reject(src,'Expected identifier but found "'+token+'"')
  }
  assert.equal(Function(print('const {if: value}={if:42};return value'))(),42)
})

test('write diagnostics honor the assignment warning level and keep direct writes separate',()=>{
  const src='const π=1;π++'
  const [warning]=transformSync(src).warnings
  assert.equal(warning.location.column,11)
  assert.equal(warning.location.length,2)
  assert.deepEqual(transformSync(src,{logOverride:{'assign-to-constant':'silent'}}).warnings,[])
  assert.throws(()=>transformSync(src,{logOverride:{'assign-to-constant':'error'}}),
    e=>e.errors[0].id==='assign-to-constant')
})
