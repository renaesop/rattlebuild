import {fork} from 'node:child_process'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {compileFunction,constants} from 'node:vm'
import {join,dirname} from 'node:path'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))

// Only change the final runner invocation in memory. Test functions, setup,
// assertions and expected output come directly from the verified archive.
export function loadGroups(dir, file, names, marker = 'main().catch(', isolated) {
  const filename = join(dir, 'scripts', file + '.js')
  const source = readFileSync(filename, 'utf8')
  const end = source.lastIndexOf('\n' + marker)
  assert.ok(end > 0, 'Missing upstream entry point')
  const load = createRequire(filename)
  const require = name => {
    if (name === './esbuild' || name === './esbuild.js') {
      const {removeRecursiveSync, writeFileAtomic} = load(name)
      return {removeRecursiveSync, writeFileAtomic, dirname:isolated ?? dirname(filename),
        buildBinary:() => join(root,'bin/rattlebuild.mjs')}
    }
    return load(name)
  }
  const init = compileFunction(source.slice(0,end) + '\nreturn {' + names.join(',') + '}', ['require','__dirname','__filename','console'],
    {filename,importModuleDynamically:constants.USE_MAIN_CONTEXT_DEFAULT_LOADER})
  return init(require, dirname(filename), filename, file === 'end-to-end-tests'
    ? {...console,error:() => {}} : console)
}

// The upstream CLI runner imports generated code. A rejected promise
// can outlive its test. Require a positive result AND a clean process
// exit so a late exception cannot abort the suite or count as a pass.
export function runIsolated(script,dir,index,timeout=125000) {
  return new Promise((resolve,reject)=>{
    const child = fork(script,[String(index)],{
      cwd:dir,execArgv:[],stdio:['ignore','ignore','ignore','ipc']
    })
    let received = 0, passed = false, timedOut = false
    const timer = setTimeout(()=>{
      timedOut = true
      child.kill('SIGKILL')
    },timeout)
    child.on('message',value=>{
      received++
      passed = value === true
    })
    child.once('error',error=>{
      clearTimeout(timer)
      reject(error)
    })
    child.once('close',(code,signal)=>{
      clearTimeout(timer)
      resolve(!timedOut && code === 0 && !signal && received === 1 && passed)
    })
  })
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.cwd()
  const index = Number(process.argv[2])
  assert.ok(Number.isSafeInteger(index) && index >= 0)
  const folder = join(dir,'scripts','.isolated-' + index)
  const {tests} = loadGroups(dir,'end-to-end-tests',['tests'],'main()',folder)
  process.send(await tests[index]() === true)
}
