import assert from 'node:assert/strict'

// Decimal kilobytes. The two files are transferred independently.
export const limit = 200_000
export function checkBudget({wasmGzip, withJSGzip}) {
  assert.ok(wasmGzip < limit, 'Gzipped Wasm must be below 200,000 bytes')
  assert.ok(withJSGzip < limit, 'Gzipped Wasm + JS must be below 200,000 bytes')
}
