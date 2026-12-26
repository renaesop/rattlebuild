import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frontend, frontendOptions } from '../benchmark/frontend.mjs'
import { context } from './portable.mjs'
import { build } from './build.mjs'

test('portable linker matches fresh source builds across TSX edits and recovery', async () => {
  const hot = context()
  for (const edit of [0, 0, 1, 2, 0]) {
    const { files } = frontend(edit)
    const input = { entry: 'entry.js', files, ...frontendOptions }
    assert.deepEqual(await hot(input), await build(input))
    await assert.rejects(hot({ ...input, entry: 'missing.js' }))
  }
})
