import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import { fixture } from './workload.mjs'

const read = path => readFileSync(new URL(path, import.meta.url))
const assets = new Map([
  ['/', Buffer.from('<!doctype html><title>Bundle benchmark</title>')],
  ['/workload.mjs', read('workload.mjs')],
  ['/rattlebuild.mjs', read('../dist/browser/index.mjs')],
  ['/rattlebuild.wasm', read('../dist/browser/dist/rattlebuild.wasm')],
  ['/esbuild-wasm.mjs', read('node_modules/esbuild-wasm/esm/browser.min.js')],
  ['/esbuild-wasm.wasm', read('node_modules/esbuild-wasm/esbuild.wasm')],
])
if (!assets.get('/rattlebuild.wasm').equals(read('../dist/rattlebuild.wasm'))) throw new Error('Rebuild dist/browser first')
const server = createServer((req, res) => {
  const body = assets.get(req.url)
  if (!body) return res.writeHead(404).end()
  res.writeHead(200, {
    'Content-Type': req.url === '/' ? 'text/html' : req.url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
    'Cache-Control': 'no-store',
  }).end(body)
})

const smoke = process.argv.includes('--smoke')
const dir = mkdtempSync(join(tmpdir(), 'bundle-bench-'))
const { files, expected } = fixture()
const environment = {
  cpu: cpus()[0].model, os: process.platform, arch: process.arch, node: process.version,
}
try { environment.cpuMax = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim() } catch {}
const versions = Object.fromEntries(['webpack', 'esbuild', 'esbuild-wasm', 'rattlebuild'].map(name =>
  [name, JSON.parse(read(name === 'rattlebuild' ? '../package.json' : 'node_modules/' + name + '/package.json')).version]))
const input = { files: Object.keys(files).length, bytes: Buffer.byteLength(Object.values(files).join('')), expected }
const engines = ['node/esbuild', 'node/rattlebuild', 'node/esbuild-wasm', 'node/webpack',
  'browser/esbuild-wasm', 'browser/rattlebuild']
const samples = Object.fromEntries(engines.map(name => [name, []]))

async function browserRun(engine) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/chromium' })
  try {
    environment.chromium = browser.version()
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + server.address().port)
    return await page.evaluate(async name => (await import('/workload.mjs')).inBrowser(name), engine)
  } finally {
    await browser.close()
  }
}

function nodeRun(engine) {
  return JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('worker.mjs', import.meta.url)), engine, dir],
    { timeout: 120000, maxBuffer: 1 << 22 }))
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return +sorted[sorted.length >> 1].toFixed(2)
}

try {
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, name), contents)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  for (let round = 0; round < (smoke ? 1 : 5); round++) {
    // Rotate the starting engine each round. Never run two builds in parallel.
    for (const key of [...engines.slice(round), ...engines.slice(0, round)]) {
      const [host, engine] = key.split('/')
      const { code, cold, warm, oneEdit, allEdited } = host === 'node' ? nodeRun(engine) : await browserRun(engine)
      const bytes = Buffer.byteLength(code), gzip = gzipSync(code, { level: 9 }).length
      samples[key].push({ cold, warm, oneEdit, allEdited, bytes, gzip })
      console.log(round + 1, key, cold.toFixed(2), median(warm), bytes)
    }
  }
} finally {
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
const summary = {}
for (const [key, rows] of Object.entries(samples)) {
  summary[key] = {
    cold: median(rows.map(r => r.cold)), warm: median(rows.flatMap(r => r.warm)),
    oneEdit: median(rows.map(r => r.oneEdit)), allEdited: median(rows.map(r => r.allEdited)),
    bytes: median(rows.map(r => r.bytes)), gzip: median(rows.map(r => r.gzip)),
  }
}
console.table(summary)
if (!smoke) {
  const transfer = {}
  for (const [name, asset] of assets) {
    if (name === '/' || name === '/workload.mjs') continue
    transfer[name] = { bytes: asset.length, gzip: gzipSync(asset, { level: 9 }).length, br: brotliCompressSync(asset).length }
  }
  const sources = Object.fromEntries(['../index.mjs', '../dist/rattlebuild.wasm', '../dist/browser/index.mjs'].map(name =>
    [name.slice(3), createHash('sha256').update(read(name)).digest('hex')]))
  const report = { environment, versions, sources, input, summary, transfer, samples }
  writeFileSync(new URL('results.json', import.meta.url), JSON.stringify(report, null, 2) + '\n')
}
