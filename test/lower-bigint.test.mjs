import test from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const old = {target:'es2019'}

test('static BigInt property names use exact decimal strings without a runtime dependency', () => {
  const {code,warnings} = transformSync('x = {0b00_101n: 1, 0O12n: 2, 0x1_0000_0000_0000_0001n: 3, 9007199254740993n: 4}',old)
  assert.equal(code,'x = { "5": 1, "10": 2, "18446744073709551617": 3, "9007199254740993": 4 };\n')
  assert.deepEqual(warnings,[])
  assert.equal(transformSync('x = {0x5f5e101n: 1}',old).code,'x = { "100000001": 1 };\n')
  assert.equal(transformSync('({0Xffn: value} = record)',old).code,'({ "255": value } = record);\n')
})

test('minifySyntax shortens only equivalent int32 property names', async () => {
  const {code} = await printParsed('x = {0X00n: a, 0x7fff_ffffn: b, 2147483648n: c, 9007199254740993n: d}',{...old,minifySyntax:true})
  assert.equal(code,'x = { 0: a, 2147483647: b, "2147483648": c, "9007199254740993": d };\n')
})

test('BigInt method, field and binding keys also work with a shadowed constructor', () => {
  const {code,warnings} = transformSync(`
    const BigInt = null
    const {0x100n: n} = {256: 3}
    class Example { 0o10n = n; 0b10n() { return this[8] } }
    return new Example()[2]()
  `,old)
  assert.equal(Function(code)(),3)
  assert.deepEqual(warnings,[])
})

test('the first runtime BigInt expression retains its diagnostic and precision', () => {
  const {code,warnings} = transformSync('return {1n: 0x20n, [2n]: 3}',old)
  assert.deepEqual(Function(code)(),{1:32n,2:3})
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].id,'bigint')
  assert.equal(warnings[0].location.column,12)
  assert.equal(warnings[0].location.length,5)
  assert.throws(()=>transformSync('x = {0xff_n: 1}',old),SyntaxError)
  assert.throws(()=>transformSync('const BigInt = null; return 4n',old),/BigInt/)
  assert.equal(transformSync('x = {0xffn: 1}',{target:'es2020'}).code,'x = { 0xffn: 1 };\n')
})

test('erased TypeScript literal types and normalized identifiers do not move BigInt warnings', () => {
  const options = {...old,loader:'ts'}
  assert.deepEqual(transformSync('type N = 22n; const n = {2n:3}',options).warnings,[])
  const {warnings} = transformSync('const \\u0061={0x10n:0};return 44n',options)
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].location.column,30)
})

test('minifying runtime calls keeps shorter radix arguments and never rounds unsafe integers', () => {
  const options = {...old,minifySyntax:true}
  const {code} = transformSync('x = [0b11n, 0o17n, 0xB0BA_CAFE_F00Dn]',options)
  assert.equal(code,'x = [/* @__PURE__ */ BigInt(3), /* @__PURE__ */ BigInt(15), /* @__PURE__ */ BigInt(0xB0BACAFEF00D)];\n')
  const result = transformSync('return [9007199254740991n, 9007199254740993n, 0x20000000000001n, 0xFFFFFFFFFFFFFFFFFFFFFFFFn]',options)
  assert.deepEqual(Function(result.code)(),[9007199254740991n,9007199254740993n,9007199254740993n,79228162514264337593543950335n])
  const local = transformSync('function BigInt(x){return typeof x} return BigInt("0b11")',options)
  assert.equal(Function(local.code)(),'string')
})
