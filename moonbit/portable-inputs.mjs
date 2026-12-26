// Fingerprint the source and build settings that produce the portable linker.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'

export function inputs() {
  const root = new URL('./', import.meta.url)
  const names = readdirSync(root).filter(n => n.endsWith('.mbt') && !n.endsWith('_test.mbt') && !n.endsWith('_wbtest.mbt'))
  names.push('moon.mod', 'moon.pkg', 'package-lock.json', 'make-portable.mjs')
  const hashes = {}
  for (const name of names.sort()) {
    hashes[name] = createHash('sha256').update(readFileSync(new URL(name, root))).digest('hex')
  }
  return hashes
}
