import assert from 'node:assert/strict'
import test from 'node:test'
import {transformSync} from '../index.mjs'

const keys = {field_:'f', count_:'c', read_:'r', get_:'g'}
function execute(source, legacy, define, minifyWhitespace) {
  const {code} = transformSync(source, {
    loader:'ts', target:'es2015', mangleProps:/_$/, mangleCache:keys, minifyWhitespace,
    tsconfigRaw:{compilerOptions:{experimentalDecorators:legacy, useDefineForClassFields:define}},
  })
  let result
  Function('send', code)((...args) => { result = args })
  return result
}

for (const define of [false,true]) for (const compact of [false,true]) {
  test('legacy decorators receive actual descriptor keys in instance and static order, define='+define+' compact='+compact, () => {
    const result = execute(`
      const names = []
      function dec(target, key, descriptor) {
        names.push(key)
        if (descriptor) {
          const original = descriptor.value
          descriptor.value = function() {return 10 + original.call(this)}
        }
      }
      class Box {
        @dec field_ = 1
        @dec static count_ = 2
        @dec read_(){return this.field_}
        @dec static get_(){return this.count_}
      }
      const box = new Box()
      send(names, box.read_(), Box.get_(), Object.keys(box), Object.keys(Box))
    `, true, define, compact)
    assert.deepEqual(result, [['f','r','c','g'],11,12,['f'],['c']])
  })

  test('standard decorators use the same key for descriptors, context.name and access, define='+define+' compact='+compact, () => {
    const result = execute(`
      const names = []
      function dec(value, ctx) {
        names.push(ctx.name)
        if (ctx.kind === "field") {
          ctx.addInitializer(function() {
            ctx.access.set(this, 10 + ctx.access.get(this))
          })
        } else {
          return function() {return 20 + value.call(this)}
        }
      }
      class Box {
        @dec field_ = 1
        @dec static count_ = 2
        @dec read_(){return this.field_}
        @dec static get_(){return this.count_}
      }
      const box = new Box()
      send(names, box.read_(), Box.get_(), Object.keys(box), Object.keys(Box))
    `, false, define, compact)
    assert.deepEqual(result, [['g','r','c','f'],31,32,['f'],['c']])
  })
}

for (const legacy of [false,true]) {
  test('computed symbols convert once, ordinary quoted keys and class names survive, legacy='+legacy, () => {
    const result = execute(`
      const id = Symbol(), names = []
      let calls = 0
      const key = {[Symbol.toPrimitive](){calls++;return id}}
      function dec(_, info){const name = ${legacy?'info':'info.name'}; names.push(name===id?'symbol':name)}
      class Box_ {
        @dec read_(){return 1}
        @dec [key](){return 2}
        @dec ["plain_"](){return 3}
      }
      const box = new Box_()
      send(names, calls, box.read_(), box[id](), box["plain_"](), Box_.name)
    `, legacy, true, false)
    assert.deepEqual(result, [['r','symbol','plain_'],1,1,2,3,'Box_'])
  })
}
