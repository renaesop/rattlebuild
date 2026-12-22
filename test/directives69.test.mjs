import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('use asm is removed only from directive prologues and never disables use strict',()=>{
  assert.equal(transformSync('"use asm";"use strict";f()').code,'"use strict";\nf();\n')
  const src='function f(){"first"; "use asm"\n"use strict"; return this}'
  assert.equal(transformSync(src).code,'function f() {\n  "first";\n  "use strict";\n  return this;\n}\n')
  for(const minify of [false,true]){
    const {code}=transformSync(src+';return f()',{minify})
    assert.doesNotMatch(code,/use asm/)
    assert.equal(Function(code)(),undefined)
  }
  assert.throws(()=>transformSync('function f(a=0){"use asm";"use strict"}'),/non-simple parameter/)
})

test('literal continuations and strings after the prologue retain their runtime meaning',()=>{
  const {code}=transformSync('const o={f(){"use asm";return "use asm"\n.length}};return [o.f(), (()=>{"use asm"; return "use asm"+1})()]')
  assert.deepEqual(Function(code)(),[7,'use asm1'])
  assert.equal(code.match(/use asm/g)?.length,2)
  assert.equal(transformSync('f(); "use asm"; x()').code,'f();\n"use asm";\nx();\n')
  assert.equal(transformSync(String.raw`function f(){"use\x20asm";x()}`).code,'function f() {\n  x();\n}\n')
})
