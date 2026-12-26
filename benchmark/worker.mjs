import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Volume, createFsFromVolume } from 'memfs'
import { fixture, measure, options } from './workload.mjs'

const [, , engine, dir] = process.argv

async function webpackSetup() {
  const { default: webpack } = await import('webpack')
  const output = { path: join(dir, 'out'), filename: 'bundle.js' }
  return () => new Promise((resolve, reject) => {
    const compiler = webpack({
      context: dir, entry: './entry.js', mode: 'none', target: ['web', 'es2022'],
      output, devtool: false, cache: false, optimization: { minimize: false },
    })
    const fs = createFsFromVolume(new Volume())
    compiler.outputFileSystem = fs
    compiler.run((error, stats) => compiler.close(closeError => {
      if (error || closeError) return reject(error || closeError)
      if (stats.hasErrors()) return reject(new Error(stats.toString('errors-only')))
      resolve(fs.readFileSync(join(output.path, output.filename), 'utf8'))
    }))
  })
}

async function setup() {
  if (engine === 'webpack') return webpackSetup()
  const api = await import(engine === 'rattlebuild' ? '../index.mjs' : engine)
  return async () => (await api.build({ ...options, absWorkingDir: dir })).outputFiles[0].text
}

function replace(files) {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
}
const { files, expected } = fixture()
try {
  process.stdout.write(JSON.stringify(await measure(setup, expected, replace)))
} finally {
  replace(files)
}
