// Independent diagnostic run. Both V8 hosts load the same unminified package
// entry and the same Wasm bytes. Only the generated fixture is executed.
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { fixture, options, memoryPlugin } from './workload.mjs'

const root = resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'rattlebuild-probe-'))
const assets = new Map([
  ['/', '<!doctype html>'],
  ['/index.mjs', readFileSync(join(root, 'index.mjs'))],
  ['/dist/rattlebuild.wasm', readFileSync(join(root, 'dist/rattlebuild.wasm'))],
  ['/workload.mjs', readFileSync(new URL('workload.mjs', import.meta.url))],
])
const server = createServer((req, res) => {
  if (!assets.has(req.url)) return res.writeHead(404).end()
  const mime = req.url === '/' ? 'text/html' : req.url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' }).end(assets.get(req.url))
})

// Serialized as a local module for Chromium so the timing hooks are
// identical. Do not use these instrumented times as the headline benchmark.
async function probe(api, workingDirectory) {
  const { files, expected } = fixture()
  const edited = fixture(2)
  const inputs = workingDirectory ? { absWorkingDir: workingDirectory } : { plugins: [memoryPlugin(files)] }
  const Native = WebAssembly.Instance
  let counters
  WebAssembly.Instance = new Proxy(Native, {
    construct(target, args) {
      const start = performance.now()
      const { exports } = new target(...args)
      counters.instances++
      counters.initMs += performance.now() - start
      const initial = exports.memory.buffer.byteLength
      counters.initialBytes += initial
      return { exports: { ...exports, _start() {
        const t = performance.now()
        const status = exports._start()
        counters.nativeMs += performance.now() - t
        counters.calls++
        counters.peakBytes = Math.max(counters.peakBytes, exports.memory.buffer.byteLength)
        return status
      } } }
    },
  })
  const samples = []
  try {
    for (let i = 0; i < 6; i++) {
      // Change every input outside the timer, after the warm samples.
      if (i === 5) {
        if (workingDirectory) {
          for (const [name, text] of Object.entries(edited.files)) writeFileSync(join(workingDirectory, name), text)
        } else Object.assign(files, edited.files)
      }
      counters = { instances: 0, calls: 0, initMs: 0, nativeMs: 0, initialBytes: 0, peakBytes: 0 }
      const start = performance.now()
      const code = (await api.build({ ...options, ...inputs })).outputFiles[0].text
      counters.totalMs = performance.now() - start
      Function(code)()
      if (globalThis.bundleResult !== (i === 5 ? edited.expected : expected)) throw new Error('Invalid output')
      delete globalThis.bundleResult
      samples.push(counters)
    }
    return samples
  } finally {
    WebAssembly.Instance = Native
    await api.stop()
  }
}

try {
  const { files } = fixture()
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  const api = await import(pathToFileURL(join(root, 'index.mjs')))
  const disk = await probe(api, dir)
  const memory = await probe(api)
  assets.set('/probe.mjs', "import {fixture,options,memoryPlugin} from './workload.mjs'\nexport " + probe.toString())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/chromium' })
  try {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + server.address().port)
    const chromiumMemory = await page.evaluate(async () => {
      const { probe } = await import('/probe.mjs')
      return probe(await import('/index.mjs'))
    })
    const report = { node: process.version, chromium: browser.version(), disk, memory, chromiumMemory }
    console.log(JSON.stringify(report, (_, v) => typeof v === 'number' ? +v.toFixed(2) : v, 2))
  } finally {
    await browser.close()
  }
} finally {
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
