import { build } from 'vite'
import { cpSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const site = '../_site/'
const read = (path) => readFileSync(path, 'utf8')
await build({
  root: '..',
  base: './',
  configFile: false,
  publicDir: false,
  build: {
    outDir: '_site',
    emptyOutDir: true,
    target: 'es2022',
    rolldownOptions: {
      onwarn(warning, warn) {
        // This is a client-only app. Radix also labels its React Server Component boundary.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client')) return
        warn(warning)
      },
      output: {
        codeSplitting: { groups: [{ name: 'editor', test: /node_modules\/(@codemirror|@lezer)\// }] },
      },
    },
  },
})
// The UI is bundled ahead of time. Only the checked local Rattlebuild
// distribution compiles programs entered in the playground.
for (const file of ['index.mjs', 'dist/rattlebuild.wasm', 'licenses', 'LICENSE', 'NOTICE'])
  cpSync('../dist/browser/' + file, site + file, { recursive: true })
cpSync('compiler.js', site + 'compiler.js')
const runtime = ['react', 'react-dom'].map((name) =>
  read('node_modules/' + name + '/umd/' + name + '.production.min.js')
)
writeFileSync(site + 'runtime.js', [...runtime, read('runtime.js')].join('\n;\n'))
const notices = []
for (const path of Object.keys(JSON.parse(read('package-lock.json')).packages)) {
  if (!path || !existsSync(path + '/package.json')) continue
  for (const file of [
    'LICENSE',
    'LICENSE.md',
    'LICENSE.txt',
    'LICENSE-MIT',
    'LICENSE-MIT.txt',
    'LICENSE-MIT.md',
  ]) {
    if (!existsSync(path + '/' + file)) continue
    notices.push(JSON.parse(read(path + '/package.json')).name + '\n' + read(path + '/' + file))
    break
  }
}
writeFileSync(site + 'third-party.txt', notices.join('\n\n'))
