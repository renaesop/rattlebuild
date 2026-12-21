// Regenerate with a Node build using Unicode 17.0. The digest covers one
// flag byte for each non-ASCII code point, in ascending order. It was
// independently computed from the ID_Start and ID_Continue ranges in
// https://www.unicode.org/Public/17.0.0/ucd/DerivedCoreProperties.txt
// (SHA-256 24c7fed1195c482faaefd5c1e7eb821c5ee1fb6de07ecdbaa64b56a99da22c08).
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync, writeFileSync} from 'node:fs'

assert.equal(process.versions.unicode,'17.0')
const flags = new Uint8Array(0x110000 - 128)
const bytes = []
let previous = 0
for (let n=128; n<=0x10ffff; n++) {
  const c = String.fromCodePoint(n)
  const mask = (/\p{ID_Start}/u.test(c) ? 2 : 0) | (/\p{ID_Continue}/u.test(c) ? 1 : 0)
  flags[n-128] = mask
  if (mask !== previous) {
    const value = (n << 2) | mask
    bytes.push(value >>> 16, value >>> 8 & 255, value & 255)
    previous = mask
  }
}
assert.equal(createHash('sha256').update(flags).digest('hex'),
  '08ee8751536b7aa9051f9213366c1bc6257423861b59ea563867381ff620b5d9')
const file = new URL('../src/unicode.rt',import.meta.url)
const source = readFileSync(file,'utf8')
const data = bytes.map(n=>'\\x'+n.toString(16).padStart(2,'0')).join('')
const line = /^    let ranges = b".*";$/m
assert.match(source,line)
writeFileSync(file,source.replace(line,()=>'    let ranges = b"'+data+'";'))
