import {test} from 'node:test'
import assert from 'node:assert/strict'
import binaryen from 'binaryen'
import {compact} from '../scripts/wasm-codegen.mjs'

// Exercise the same final instruction stream as the build. Keep the first
// 128 function slots occupied so each fixture lands outside the hot set.
function fixture(source,expectedHelpers) {
  const module=binaryen.parseText(`(module
    (import "env" "abort" (func $abort (param i32)))
    (import "env" "failure" (func $failure (param i32 i64 i64)))
    (import "env" "bounds" (func $bounds (param i64 i64 i32)))
    (memory (export "memory") 1)
    (global $sp (export "sp") (mut i32) (i32.const 65552))
    ${'(func)'.repeat(125)}
    ${source})`)
  const before=module.emitBinary()
  const count=module.getNumFunctions()
  module.dispose()
  const after=compact(before,{abort:0,failure:1,bounds:2})
  const parsed=binaryen.readBinary(after)
  assert.equal(parsed.getNumFunctions()-count,expectedHelpers)
  parsed.dispose()
  return [before,after].map(bytes=>{
    const calls=[]
    const env=Object.fromEntries(['abort','failure','bounds'].map(name=>[name,(...args)=>calls.push([name,...args])]))
    return {bytes,calls,...new WebAssembly.Instance(new WebAssembly.Module(bytes),{env}).exports}
  })
}

test('stack prologues retain both pointers and abort before updating the stack',()=>{
  const reserve=(name,amount)=>`(func (export "${name}") (result i32) (local i32 i32)
    (if (i32.lt_u
      (local.tee 1 (i32.sub (local.tee 0 (global.get $sp)) (i32.const ${amount})))
      (i32.const 65536))
      (then (call $abort (i32.const 1)) (unreachable)))
    (global.set $sp (local.get 1))
    (local.get 0))`
  for(const {top,more,sp,calls} of fixture(reserve('top',16)+reserve('more',32),1)) {
    assert.equal(top(),65552)
    assert.equal(sp.value,65536)
    assert.throws(more,WebAssembly.RuntimeError)
    assert.deepEqual(calls,[['abort',1]])
    assert.equal(sp.value,65536)
  }
})

test('paired writes keep store order, trap on address overflow and never wrap to address zero',()=>{
  const pair=`(func (export "pair") (param i32 i64 i64)
    (i64.store offset=32 align=1 (local.get 0) (local.get 1))
    (i64.store offset=40 align=1 (local.get 0) (local.get 2)))`
  for(const {memory,pair:write} of fixture(pair,1)) {
    const read=i=>new DataView(memory.buffer).getBigUint64(i,true)
    write(3,42n,99n)
    assert.equal(read(35),42n)
    assert.equal(read(43),99n)
    assert.throws(()=>write(-32,11n,12n),WebAssembly.RuntimeError)
    assert.equal(read(0),0n)
    assert.throws(()=>write(65536-40,13n,14n),WebAssembly.RuntimeError)
    assert.equal(read(65536-8),13n)
  }
})

test('diagnostics round-trip line and column and still invoke the original checks',()=>{
  const position=(65535n<<32n)+255n
  const source=`(func (export "panic") (param i32 i64)
    (if (local.get 0)
      (then (call $failure (i32.const 2) (local.get 1) (i64.const ${position})) (unreachable))))
    (func (export "check") (param i32 i64 i64 i64)
      (i64.store offset=128 align=1 (local.get 0) (local.get 1))
      (i64.store offset=136 align=1 (local.get 0) (i64.const ${position}))
      (call $bounds (local.get 2) (local.get 3) (i32.add (local.get 0) (i32.const 128))))`
  for(const {panic,check,memory,calls} of fixture(source,2)) {
    panic(0,100n)
    assert.deepEqual(calls,[])
    assert.throws(()=>panic(1,101n),WebAssembly.RuntimeError)
    check(256,102n,1000n,2000n)
    assert.deepEqual(calls,[['failure',2,101n,position],['bounds',1000n,2000n,384]])
    const data=new DataView(memory.buffer)
    assert.equal(data.getBigUint64(384,true),102n)
    assert.equal(data.getBigUint64(392,true),position)
  }
})

test('packing string descriptors preserves signed and out-of-range operands',()=>{
  const descriptor=(name,value)=>`(func (export "${name}") (param i32)
    (i64.store align=1 (local.get 0) (i64.const 9437183))
    (i64.store offset=8 align=1 (local.get 0) (i64.const ${value})))`
  for(const {memory,small,large,negative} of fixture(
    descriptor('small',63)+descriptor('large',64)+descriptor('negative',-1),1)) {
    const data=new DataView(memory.buffer)
    for(const [write,len] of [[small,63n],[large,64n],[negative,-1n]]) {
      write(0)
      assert.equal(data.getBigInt64(0,true),9437183n)
      assert.equal(data.getBigInt64(8,true),len)
    }
  }
})

test('iterator exit conditions fold only where the result is a branch predicate',()=>{
  const condition='(i32.sub (i64.ne (local.get 0) (i64.const 0)) (i32.const 1))'
  const variants=fixture(`(func (export "exit") (param i64) (result i32)
    (block $done
      (br_if $done ${condition})
      (return (i32.const 1)))
    (i32.const 0))
    (func (export "value") (param i64) (result i32) ${condition})`,0)
  assert.ok(variants[1].bytes.length<variants[0].bytes.length)
  for(const {exit,value} of variants) {
    assert.equal(exit(0n),0)
    assert.equal(value(0n),-1)
    for(const x of [1n,-1n,1n<<32n]) {
      assert.equal(exit(x),1)
      assert.equal(value(x),0)
    }
  }
})

test('a different call after a descriptor write retains its own signature and return value',()=>{
  const source=`(func $other (param i64 i64 i32) (result i32) (local.get 2))
    (func (export "run") (param i32 i64 i64 i64) (result i32)
      (i64.store offset=8 align=1 (local.get 0) (local.get 1))
      (i64.store offset=16 align=1 (local.get 0) (i64.const 4294967297))
      (call $other (local.get 2) (local.get 3) (i32.add (local.get 0) (i32.const 8))))`
  for(const {run,calls} of fixture(source,1)) {
    assert.equal(run(1024,10n,11n,12n),1032)
    assert.deepEqual(calls,[])
  }
})

test('wide source coordinates and byte patterns inside constants are left intact',()=>{
  // The first seven f64 bytes encode an iterator predicate and a br_if.
  const literal=Buffer.from('42005241016b0d40','hex').readDoubleLE()
  const source=`(func (export "constant") (result f64) (f64.const ${literal}))
    (func (export "large") (param i32 i64)
      (if (local.get 0)
        (then (call $failure (i32.const 1) (local.get 1) (i64.const 4294967552)) (unreachable))))`
  const [before,after]=fixture(source,0)
  assert.equal(after.bytes,before.bytes)
  assert.equal(after.constant(),literal)
  assert.throws(()=>after.large(1,9n),WebAssembly.RuntimeError)
  assert.deepEqual(after.calls,[['failure',1,9n,4294967552n]])
})
