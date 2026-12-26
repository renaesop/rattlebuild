// Count compiler work in a private copy of the named, pre-Binaryen module.
// No timing claims here. The shipped binary has no counters or name section.
import binaryen from 'binaryen'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { fixture, options } from './workload.mjs'
import { frontend, frontendOptions } from './frontend.mjs'

const root = resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)))
const raw = readFileSync(process.argv[3] || join(root, '.tools/raw.wasm'))
const functions = {
  allocate: 'heap::alloc::impl-Heaps::allocate',
  reallocate: 'heap::alloc::impl-Heaps::reallocate',
  tokenize: 'rattlebuild::lexer::walk',
  tokens: 'rattlebuild::lexer::token',
  parseProgram: 'rattlebuild::parser::program',
  // On these two graphs parse() is the generated-JS entry point and
  // calls parse_with_warnings(). Subtract it to count source passes.
  parseWithWarnings: 'rattlebuild::parser::parse_with_warnings',
  parseGenerated: 'rattlebuild::parser::parse',
  linkScope: 'rattlebuild::parser::link_markup',
  blockFunctions: 'rattlebuild::block_functions::lower',
  lower: 'rattlebuild::lower::apply',
  print: 'rattlebuild::print::emit_lowered',
  stringEquality: 'core::str::traits::impl-PartialEq-for-str::eq',
  substringSearch: 'core::str::search::impl-RefStr-a::contains',
  stringSlice: 'core::str::index::impl-SliceIndex-a-str-for-Range-usize::get',
}
function instrument() {
  const m = binaryen.readBinary(raw)
  try {
    for (const [label, name] of Object.entries(functions)) {
      const fn = m.getFunction(name)
      if (!fn) throw new Error('Missing counter target ' + name)
      const counter = 'count_' + label
      m.addGlobal(counter, binaryen.i32, true, m.i32.const(0))
      m.addGlobalExport(counter, counter)
      const increment = m.global.set(counter, m.i32.add(m.global.get(counter, binaryen.i32), m.i32.const(1)))
      const body = binaryen.Function.getBody(fn)
      binaryen.Function.setBody(fn, m.block(null, [increment, body], binaryen.Function.getResults(fn)))
    }
    return new WebAssembly.Module(m.emitBinary())
  } finally {
    m.dispose()
  }
}
const module = instrument()
const api = await import(pathToFileURL(join(root, 'index.mjs')))
const Instance = WebAssembly.Instance
let instances
WebAssembly.Instance = new Proxy(Instance, {
  construct(_, [, imports]) {
    const instance = new Instance(module, imports)
    instances.push(instance)
    return instance
  },
})
function count(edit, generate, config) {
  instances = []
  const {files, expected} = generate(edit)
  const code = api.buildSync({...options, ...config, files}).outputFiles[0].text
  // Only execute our generated, local benchmark input.
  delete globalThis.bundleResult
  Function(code)()
  if (globalThis.bundleResult !== expected) throw new Error('Invalid bundle')
  delete globalThis.bundleResult
  const counts = { instances: instances.length }
  for (const label of Object.keys(functions)) {
    counts[label] = instances.reduce((n, i) => n + i.exports['count_' + label].value, 0)
  }
  return counts
}
function graph(generate, config) {
  const run = edit => count(edit, generate, config)
  return { first: run(0), warm: run(0), oneEdit: run(1), allEdited: run(2) }
}
try {
  const js = graph(fixture, {})
  await api.stop()
  const tsx = graph(frontend, frontendOptions)
  console.log(JSON.stringify({
    rawSHA256: createHash('sha256').update(raw).digest('hex'),
    js, tsx,
  }, null, 2))
} finally {
  WebAssembly.Instance = Instance
  await api.stop()
}
