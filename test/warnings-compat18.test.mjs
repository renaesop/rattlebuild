import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync, transformSync } from '../index.mjs'

const warnings=(source,options)=>transformSync(source,options).warnings
const ids=(source,options)=>warnings(source,options).map(w=>w.id)

test('NaN comparisons underline the operator and keep the operand effects',()=>{
  const source='π() !== (NaN);\r\nNaN == value'
  const list=warnings(source,{sourcefile:'sample.js'})
  assert.deepEqual(list.map(w=>[w.id,w.location.file,w.location.line,w.location.column,w.location.length,w.text]),[
    ['equals-nan','sample.js',1,5,3,'Comparison with NaN using the "!==" operator here is always true'],
    ['equals-nan','sample.js',2,4,2,'Comparison with NaN using the "==" operator here is always false'],
  ])
  assert.deepEqual(list[0].notes,[{location:null,text:'Floating-point equality is defined such that NaN is never equal to anything, so "x === NaN" always returns false. You need to use "Number.isNaN(x)" instead to test for NaN.'}])
  const {code}=transformSync('var n=0;var r=++n===NaN;return [n,r]',{minify:true})
  assert.deepEqual(Function(code)(),[1,false])
  assert.deepEqual(ids('var x={valueOf(){throw 42}}; x == NaN'),['equals-nan'])
})

test('NaN uses the nearest binding including parameter defaults and declarations later in the block',()=>{
  const input=`
    x === NaN;
    function same(NaN){return x !== NaN}
    {x == NaN; let NaN}
    function local(x = y == NaN){var NaN;return x === NaN}
    function unpack({NaN}){return NaN !== x}
    var test = NaN => NaN == x;
    var expr = function NaN(){return x != NaN}
    with(env){x === NaN}
    x != NaN;
  `
  assert.deepEqual(warnings(input).map(w=>w.location.line),[2,5,10])
  assert.deepEqual(ids('import {NaN} from "mod"; test(x === NaN)'),[])
  assert.deepEqual(ids('function f(){eval("var NaN = 1");return NaN === x}'),[])
  assert.deepEqual(ids('x === env.NaN; y === NaN + z; (NaN, value) === q'),[])
  assert.deepEqual(ids('function f(N\\u0061N){return x===NaN} x===N\\u0061N'),['equals-nan'])
  assert.deepEqual(ids('NaN === NaN; 0 == -0; -0 === -0'),[])
})

test('negative zero highlights its sign and numeric source, excluding BigInt and larger operands',()=>{
  const source='x == -0.0; (-0x0) !== y; x === -0n; -0 + y == z; switch (x){case -0:}'
  const list=warnings(source)
  assert.deepEqual(list.map(w=>[w.id,w.location.column,w.location.length,w.text]),[
    ['equals-negative-zero',5,4,'Comparison with -0 using the "==" operator will also match 0'],
    ['equals-negative-zero',12,4,'Comparison with -0 using the "!==" operator will also match 0'],
    ['equals-negative-zero',65,2,'Comparison with -0 using a case clause will also match 0'],
  ])
  assert.deepEqual(list[0].notes,[{location:null,text:'Floating-point equality is defined such that 0 and -0 are equal, so "x === -0" returns true for both 0 and -0. You need to use "Object.is(x, -0)" instead to test for -0.'}])
})

test('switch duplicate warnings compare typed values and use the earliest case within each switch',()=>{
  const source='switch(x){case 0xF: case 15: case 15n: case "a": case `a`: case 15: switch(y){case 15:}}'
  const list=warnings(source)
  assert.deepEqual(list.map(w=>[w.id,w.location.column,w.location.length,w.notes[0].location.column,w.notes[0].location.length]),[
    ['duplicate-case',20,4,10,4],['duplicate-case',54,3,44,3],['duplicate-case',59,4,10,4]
  ])
  assert.equal(list[0].text,'This case clause will never be evaluated because it duplicates an earlier case clause')
  assert.equal(list[0].notes[0].text,'The earlier case clause is here:')
  assert.deepEqual(ids('switch(x){case 1_2n:case 12n:case "\\u{20000}":case "𠀀":case `b`:case "c":}'),['duplicate-case','duplicate-case'])
  assert.deepEqual(ids('switch(x){case NaN:case NaN:}'),['equals-nan','equals-nan'])
  assert.deepEqual(ids('switch (NaN){case x:}switch(-0){case y:}'),[])
})

test('getter-backed case values may change and calls are never treated as duplicates',()=>{
  const source='var n=0,o={get x(){return ++n}};switch(2){case o?.x:return 0;case o?.x:return n}'
  const {code,warnings:list}=transformSync(source)
  assert.equal(list.length,1)
  assert.equal(list[0].text,'This case clause may never be evaluated because it likely duplicates an earlier case clause')
  assert.equal(Function(code)(),2)
  assert.deepEqual(ids('switch(x){case obj.x:case obj?.x:case obj[x]:case obj?.[x]:case obj[run()]:case obj[run()]:case f():case f():}'),[])
  assert.deepEqual(ids('switch(x){case y:case y++:case y:}'),[])
})

test('only complete fresh object operands and direct super property deletions warn',()=>{
  assert.deepEqual(ids('x === []; x !== ({}); x === /abc/; x === (()=>1); switch(x){case []:}'),
    ['equals-new-object','equals-new-object','equals-new-object','equals-new-object','equals-new-object'])
  assert.deepEqual(ids('x == []; x != {}; x === [a][0]; x === (function(){})()'),[])
  const source='class A extends B { f(){delete (super.x);delete super[x].y} }'
  const [warning]=warnings(source)
  assert.deepEqual([warning.id,warning.location.column,warning.location.length],['delete-super-property',32,5])
})

test('suspicious arrow expressions point to the operator and suggest the intended comparison',()=>{
  const [item]=warnings('x(a => 0 && a <= 1)')
  assert.deepEqual([item.id,item.text,item.location.column,item.notes[0].location.column,item.notes[0].location.suggestion],
    ['suspicious-logical-operator','The "&&" operator here will always return the left operand',9,4,'>='])
  assert.deepEqual(ids('x(a => (0 && a <= 1)); x(a => value && a <= 1); x((a,b) => 1 || a <= 1)'),[])
})

test('logOverride filters and promotes only the new diagnostic IDs, including in builds',()=>{
  assert.deepEqual(ids('x==NaN; y===-0',{logOverride:{'equals-nan':'silent'}}),['equals-negative-zero'])
  assert.throws(()=>transformSync('x==NaN; y===-0',{logOverride:{'equals-negative-zero':'error'}}),e=>{
    assert.deepEqual(e.errors.map(d=>d.id),['equals-negative-zero'])
    assert.deepEqual(e.warnings.map(d=>d.id),['equals-nan'])
    return true
  })
  assert.throws(()=>buildSync({write:false,stdin:{contents:'switch(x){case 1: case 1:}'},logOverride:{'duplicate-case':'error'}}),
    e=>e.errors[0].id==='duplicate-case' && e.errors[0].notes[0].location.column===10)
})

test('a grouped direct eval can add a local NaN, while an indirect call cannot',()=>{
  const source=`
    function direct(){((eval))("var NaN = 1"); return x === NaN}
    function indirect(){(0,eval)("var NaN = 1"); return x === NaN}
    function member(){obj.eval("var NaN = 1"); return x === NaN}
    function optional(){eval?.("var NaN = 1"); return x === NaN}
    x === NaN
  `
  for(const minifySyntax of [false,true]){
    assert.deepEqual(warnings(source,{minifySyntax}).map(item=>item.location.line),[3,4,5,6])
  }
})
