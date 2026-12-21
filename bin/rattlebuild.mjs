#!/usr/bin/env node
import { build, transform, version } from '../index.mjs'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

function writeAtomic(path, data) {
  mkdirSync(dirname(path), {recursive:true})
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, data, {flag:'wx'})
    renameSync(tmp, path)
  } finally { rmSync(tmp, {force:true}) }
}

function outside(path) {
  return path === '..' || path.startsWith('..' + sep) || isAbsolute(path)
}

async function main(args) {
  let entry, outfile, metafile, loader, bundle = false, format, globalName
  const opts = {}
  for (const arg of args) {
    if (arg === '--version') return console.log(version)
    if (arg === '--help') return console.log('rattlebuild [entry] [--bundle] [--target=es2015] [--keep-names] [--supported:feature=true|false] [--minify] [--minify-syntax] [--minify-whitespace] [--loader=ts] [--tsconfig-raw=json] [--jsx=transform|preserve|automatic] [--format=esm|iife|cjs] [--outfile=path]')
    const minify = /^--minify(?:-(syntax|whitespace))?(?:=(true|false))?$/.exec(arg)
    if (minify) {
      const key = minify[1] === 'syntax' ? 'minifySyntax' : minify[1] === 'whitespace' ? 'minifyWhitespace' : 'minify'
      opts[key] = minify[2] !== 'false'
    } else if (arg === '--bundle') bundle = true
    else if (arg === '--tree-shaking=true' || arg === '--tree-shaking=false') opts.treeShaking = arg.endsWith('true')
    else if (arg.startsWith('--outfile=')) outfile = resolve(arg.slice(10))
    else if (arg.startsWith('--metafile=')) metafile = resolve(arg.slice(11))
    else if (arg === '--keep-names' || arg === '--keep-names=true') opts.keepNames = true
    else if (arg === '--keep-names=false') opts.keepNames = false
    else if (arg.startsWith('--tsconfig-raw=')) opts.tsconfigRaw = arg.slice(15)
    else if (arg.startsWith('--target=')) opts.target = arg.slice(9).split(',')
    else if (arg.startsWith('--supported:')) {
      const match = /^--supported:([\w-]+)=(true|false)$/.exec(arg)
      if (!match) throw new Error('Expected --supported:feature=true|false')
      opts.supported ??= Object.create(null)
      opts.supported[match[1]] = match[2] === 'true'
    }
    else if (arg.startsWith('--jsx=')) opts.jsx = arg.slice(6)
    else if (arg === '--jsx-dev' || arg === '--jsx-dev=true') opts.jsxDev = true
    else if (arg === '--jsx-dev=false') opts.jsxDev = false
    else if (arg.startsWith('--jsx-import-source=')) opts.jsxImportSource = arg.slice(20)
    else if (arg.startsWith('--jsx-factory=')) opts.jsxFactory = arg.slice(14)
    else if (arg.startsWith('--jsx-fragment=')) opts.jsxFragment = arg.slice(15)
    else if (arg === '--jsx-side-effects' || arg === '--jsx-side-effects=true') opts.jsxSideEffects = true
    else if (arg === '--jsx-side-effects=false') opts.jsxSideEffects = false
    else if (arg.startsWith('--loader=')) loader = arg.slice(9)
    else if (arg.startsWith('--format=')) format = arg.slice(9)
    else if (arg.startsWith('--global-name=')) globalName = arg.slice(14)
    else if (/^--log-level=(warning|silent|error|info)$/.test(arg)) continue
    else if (arg.startsWith('-')) throw new Error('Unsupported option ' + arg)
    else if (entry) throw new Error('The CLI accepts one entry point')
    else entry = arg
  }
  const root = realpathSync(process.cwd())
  const inputs = new Set()
  const metadata = {inputs:Object.create(null),outputs:Object.create(null)}
  function readFile(name) {
    const path = resolve(root,name)
    if (outside(relative(root,path))) throw new Error('Input escapes working directory')
    const stat = statSync(path,{throwIfNoEntry:false})
    if (!stat || stat.isDirectory()) return
    if (!stat.isFile() || outside(relative(root,realpathSync(path)))) throw new Error('Invalid input path')
    const fd = openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd)
      if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error('Input changed during open')
      if (opened.size > 262144) throw new Error('Input exceeds 256 KiB')
      const key = relative(root,path)
      inputs.add(realpathSync(path))
      metadata.inputs[key] = {bytes:opened.size}
      return readFileSync(fd,'utf8')
    } finally { closeSync(fd) }
  }

  const ext = entry && extname(entry).slice(1)
  loader ??= (ext === 'txt' ? 'text' : ext === 'mts' ? 'ts' : ext === 'mjs' ? 'js' : ext) || 'js'
  const source = entry ? readFile(entry) : readFileSync(0,'utf8')
  if (source === undefined) throw new Error('Missing file ' + entry)
  const name = entry ? relative(root,resolve(entry)).split(sep).join('/') : '<stdin>'
  if (!entry) metadata.inputs[name] = {bytes:Buffer.byteLength(source)}
  const outputs = []
  if (bundle) {
    const virtual = (entry ? name.slice(0,name.length - extname(name).length) : 'stdin') + '.' + (loader === 'text' ? 'txt' : loader)
    const result = await build({...opts, entryPoints:[virtual], files:{[virtual]:source},
      readFile:bundle ? readFile : undefined, format:format ?? 'iife', globalName})
    for (const file of result.outputFiles) {
      const path = file.path.endsWith('.css') && result.outputFiles.length > 1 && outfile
        ? outfile.replace(/(\.[^./]*)?$/,'.css') : outfile
      outputs.push({path,text:file.text})
    }
  } else {
    const {code} = await transform(source,{...opts,loader,sourcefile:name,format,globalName})
    outputs.push({path:outfile,text:code})
  }
  if (!outfile && outputs.length > 1) throw new Error('Multiple outputs require --outfile')
  const seen = new Set()
  for (const {path} of [...outputs,{path:metafile}]) {
    if (!path) continue
    if (inputs.has(path) || (statSync(path,{throwIfNoEntry:false}) && inputs.has(realpathSync(path)))) {
      throw new Error('Refusing to overwrite an input file')
    }
    if (seen.has(path)) throw new Error('Conflicting output files')
    seen.add(path)
  }
  for (const {path,text} of outputs) {
    const data = text && !text.endsWith('\n') ? text + '\n' : text
    metadata.outputs[path ? relative(root,path) : '<stdout>'] = {entryPoint:name,bytes:Buffer.byteLength(data)}
    if (path) writeAtomic(path,data)
    else process.stdout.write(data)
  }
  if (metafile) writeAtomic(metafile,JSON.stringify(metadata,null,2)+'\n')
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
