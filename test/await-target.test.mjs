import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from '../index.mjs'

const downgrade = source => transformSync(source, {supported:{'top-level-await':false}}).code
const unsupported = {name:'SyntaxError',message:'Top-level await is not available in the configured target environment'}
const forms = [
  ['await read();', 'if (false) read();\n'],
  ['for await (entry of items);', 'if (false) for (entry of items) ;\n'],
  ['{await using file = open()}', 'if (false) {\n  using file = open();\n}\n'],
  ['for (await using file of files);', 'if (false) for (using file of files) ;\n'],
]

test('only unreachable module-level await keywords are removed for unsupported targets', () => {
  for (const [statement, expected] of forms) {
    assert.equal(downgrade('if (false) '+statement), expected)
    for (const prefix of ['', 'if (true) ', 'if (enabled) ']) {
      assert.throws(() => downgrade(prefix+statement), unsupported)
    }
  }
  assert.equal(transformSync('if(false) await read()').code,'if (false) await read();\n')
})

test('module strictness is checked before removing an unreachable await', () => {
  for (const [statement] of forms) {
    const source = 'with (obj) read(); if (false) '+statement
    assert.throws(() => downgrade(source), error => {
      assert.equal(error.message, 'With statements cannot be used in an ECMAScript module')
      const note = error.errors[0].notes[0]
      assert.equal(note.text,'This file is considered to be an ECMAScript module because of the top-level "await" keyword here:')
      assert.equal(note.location.column,source.indexOf('await'))
      return true
    })
  }
})

test('unreachable intervals stop at the matching else and never erase function-local await', () => {
  assert.equal(downgrade('if(true) if(false) await read(); else write(); else await close()'),
    'if (true) if (false) read();\nelse write();\nelse close();\n')
  for (const source of [
    'if (false) await read(); await write()',
    'if (false) await read(); else await write()',
    'if (await test()) await read()',
    'if (flag) if (false) await read(); else await write()',
    'if (undefined) await read(); let undefined = true',
  ]) assert.throws(() => downgrade(source), unsupported)
  const out = downgrade('if(false){await read();async function f(){await step()}} async function g(){await run()}')
  assert.match(out,/await step\(\)/)
  assert.match(out,/await run\(\)/)
  assert.doesNotMatch(out,/await read/)
})

test('short-circuited expressions and nested conditional arms preserve their live effects', () => {
  const out = downgrade(`
    let log=[]
    if (!1) await skip()
    false && await skip()
    true || await skip()
    const n=0 ?? await skip()
    log.push(true ? (false ? await skip() : 3) : await skip())
    return [n,log]
  `)
  assert.doesNotMatch(out,/\bawait\b/)
  assert.deepEqual(Function(out)(),[0,[3]])
  for (const source of ['0 || await go()', 'null ?? await go()', '1 && await go()', 'false ? skip() : await go()']) {
    assert.throws(() => downgrade(source), unsupported)
  }
})

test('resource lowering sees synchronous declarations after stripping dead awaits', () => {
  const out = transformSync('if(false){await using item = open()} return 7',{target:'es2020'}).code
  assert.doesNotMatch(out,/\bawait\b|\busing item\b/)
  assert.equal(Function(out)(),7)
  assert.throws(() => transformSync('await using item = open()',{target:'es2020'}),unsupported)
})

test('unreachable operands remain valid in strict code and condition effects still run', () => {
  const out=downgrade(`
    let count = 0
    if ((count++, false)) delete ((await target))
    if (count++, 0) await { method() {} }
    if (false) for await (async of items);
    return count
  `)
  assert.doesNotMatch(out,/\bawait\b/)
  assert.equal(Function('"use strict";'+out)(),2)
  assert.throws(() => downgrade('if (test(false, 0)) await read()'),unsupported)
  assert.throws(() => downgrade('if ((await read(), false)) await skip()'),unsupported)
})
