import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

test('logical not as the whole left operand of a relational expression',()=>{
  const source='let a = !name in dict;\nlet b = !fn(x) /* OK */ instanceof Type'
  const {warnings,code}=transformSync(source)
  assert.equal(code,'let a = !name in dict;\nlet b = !fn(x) instanceof Type;\n')
  assert.deepEqual(warnings.map(w=>[w.id,w.location.line,w.location.column,w.location.length,w.location.suggestion]),[
    ['suspicious-boolean-not',1,8,5,'(!name)'],
    ['suspicious-boolean-not',2,8,15,'(!fn(x) /* OK */)'],
  ])
  assert.equal(warnings[0].text,'Suspicious use of the "!" operator inside the "in" operator')
  assert.equal(warnings[1].notes[0].text,'The code "!x instanceof y" is parsed as "(!x) instanceof y". You need to insert parentheses to get "!(x instanceof y)" instead.')
  assert.equal(transformSync('!(name in dict); !x + y in o; a < !b instanceof C; typeof !a in b').warnings.length,0)
  assert.equal(transformSync('(!x) in dict').warnings[0].location.suggestion,'(!x))')
  assert.equal(transformSync('!a in b',{logOverride:{'suspicious-boolean-not':'silent'}}).warnings.length,0)
})

test('unusual comparisons in dependencies honor explicit overrides and preserve syntax errors',()=>{
  const inner='switch(x){case 2:case 2:}x === NaN;!a in b;return\n3'
  const files={'main.js':'import "./local.js"; import "./node_modules/lib/code.js"','local.js':inner,'node_modules/lib/code.js':inner}
  const run=(options={})=>buildSync({entryPoints:['main.js'],files,bundle:true,format:'esm',write:false,...options})
  assert.deepEqual(run().warnings.map(w=>[w.id,w.location.file]).sort(),[
    ['duplicate-case','local.js'],['equals-nan','local.js'],['semicolon-after-return','local.js'],['suspicious-boolean-not','local.js'],
  ])
  const extra=run({logOverride:{'equals-nan':'warning','suspicious-boolean-not':'warning','duplicate-case':'warning','semicolon-after-return':'warning'}})
  assert.deepEqual(extra.warnings.filter(w=>w.location.file==='node_modules/lib/code.js').map(w=>w.id).sort(),['duplicate-case','equals-nan','suspicious-boolean-not'])
  assert.throws(()=>run({files:{...files,'node_modules/lib/code.js':'if ('}}),e=>e.errors.some(x=>x.location.file==='node_modules/lib/code.js'))
})
