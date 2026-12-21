import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const print=async source=>(await printParsed(source,{minifySyntax:true})).code
const compile=(source,minifyWhitespace=false)=>Function(transformSync(source,{minifySyntax:true,minifyWhitespace}).code)

test('debugger is a statement boundary, including before a conditional jump',async()=>{
  assert.equal(await print('function run() { debugger; if (stop) return; work(); }'),
    'function run() {\n  debugger;\n  stop || work();\n}\n')
  for (const compact of [false,true]) {
    assert.equal(compile('let n=0; n++; debugger; n++; return n',compact)(),2)
  }
})

test('adjacent jumps share a test only for the same destination',async()=>{
  assert.equal(await print('while (more) { if (done) break; if (failed) break; }'),
    'for (; more && !(done || failed); )\n  ;\n')
  assert.equal(await print('while (more) { if (skip) continue; if (done) continue; }'),
    'for (; more; )\n  skip || done;\n')
  assert.equal(await print('while (more) { debugger; if (done) break; if (failed) break; }'),
    'for (; more; ) {\n  debugger;\n  if (done || failed) break;\n}\n')
  assert.equal(await print('outer: while (ok) inner: while (pending) { if (a) break outer; if (b) break outer; }'),
    'outer: for (; ok; ) for (; pending; )\n  if (a || b) break outer;\n')
  const source=`
    let i=0, log=[]
    outer: while (++i<5) {
      while (true) {
        if (i===1) continue outer
        if (i===2) break
        if (i===3) break outer
        if (i===4) break outer
      }
      log.push(i)
    }
    return [i,log]
  `
  for (const compact of [false,true]) assert.deepEqual(compile(source,compact)(),[3,[2]])
})

test('implicit continue preserves condition and tail order, including mixed logical operators',async()=>{
  assert.equal(await print('while (more()) { if (skip()) continue; else write(); close(); }'),
    'for (; more(); )\n  skip() || (write(), close());\n')
  const source=`
    let i=0, log=[]
    while (i++<4) {
      log.push(i)
      if ((i===1 || i===3) && log.push("skip")) continue
      else log.push("emit")
      log.push("end")
    }
    return log
  `
  for(const compact of [true,false]) {
    assert.deepEqual(compile(source,compact)(),[1,"skip",2,"emit","end",3,"skip",4,"emit","end"])
    assert.equal(compile('let i=0;while(i++<2){if (true) continue; fail()} return i',compact)(),3)
    assert.throws(compile('let i=0;while(i++<1){if (skip) continue; let skip=true}'),ReferenceError)
  }
})

test('constant branches and abrupt exits retain lexical blocks and dangling else association',async()=>{
  assert.equal(await print('if (true) { if (bad) throw err; if (lost) throw gone }'),
    'if (bad) throw err;\nif (lost) throw gone;\n')
  assert.equal(await print('if (active) { if (bad) throw err; else { let t = read(); if (t) throw t } }'),
    'if (active) {\n  if (bad) throw err;\n  {\n    let t = read();\n    if (t) throw t;\n  }\n}\n')
  for(const compact of [false,true]) {
    assert.equal(compile('let i=0;while(i++<1){if(i>1) throw {}} return i',compact)(),2)
    assert.equal(compile('let i=0;while(i++<1){if(i>1) throw function(){}} return i',compact)(),2)
    assert.equal(compile('let n=1;if(false)while(n--){if(n) break;}else n=7;return n',compact)(),7)
    assert.throws(compile('let n=1;if(true){if(n)throw n;let n=3}',compact),ReferenceError)
  }
})
