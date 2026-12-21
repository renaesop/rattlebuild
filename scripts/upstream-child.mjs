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

// The pinned JS runner's main() normally installs its own watchdog. Calls
// that can keep a watcher, a nested process or an independent promise alive
// need an external deadline. Selection changes only where a test runs.
export function needsIsolation(fn) {
  return /\.context\s*\(|\bnew\s+Promise\b|\bchild_process\b/.test(Function.prototype.toString.call(fn))
}

export function runJSIsolated(dir,file,group,name,timeout=file==='plugin-tests'?300000:180000) {
  return runChild(fileURLToPath(import.meta.url),dir,['--js',file,group,name],timeout,true)
}

// A rejected promise can outlive its test. Require a positive result AND
// a clean process exit so a late exception cannot count as a pass.
export function runIsolated(script,dir,index,timeout=125000) {
  return runChild(script,dir,[String(index)],timeout,false)
}

function runChild(script,dir,args,timeout,js) {
  return new Promise((resolve,reject)=>{
    // A watch test can launch another Node process. On POSIX give the test
    // its own process group so a timed-out grandchild is not left running.
    const grouped = js && process.platform !== 'win32'
    const child = fork(script,args,{
      cwd:dir,execArgv:[],stdio:['ignore','ignore','ignore','ipc'],detached:grouped
    })
    let received = 0, result, timedOut = false
    function stop() {
      if (grouped && child.pid) {
        try { process.kill(-child.pid,'SIGKILL'); return }
        catch (error) { if (error.code !== 'ESRCH') reject(error) }
      }
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    const timer = setTimeout(()=>{
      timedOut = true
      stop()
    },timeout)
    child.on('message',value=>{
      received++
      result = value
    })
    child.once('error',error=>{
      clearTimeout(timer)
      reject(error)
    })
    child.once('close',(code,signal)=>{
      clearTimeout(timer)
      // The deadline already signalled the whole group. A second kill
      // after close can race with process-group teardown or PID reuse.
      if (grouped && !timedOut) stop()
      const clean = !timedOut && code === 0 && !signal && received === 1
      if (!js) return resolve(clean && result === true)
      if (clean && result === 'complete') return resolve()
      if (timedOut || result === 'timeout') reject(new Error('Upstream JS test timed out'))
      else if (received !== 1) reject(new Error(received ? 'Duplicate upstream JS result' : 'Upstream JS test exited without a result'))
      else if (result === 'assertion') reject(new Error('Upstream JS assertion failed'))
      else if (result === 'exception') reject(new Error('Upstream JS test threw or rejected'))
      else reject(new Error('Upstream JS test exited abnormally'))
    })
  })
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.cwd()
  if (process.argv[2] === '--js') {
    const [file,group,name] = process.argv.slice(3)
    assert.ok(file === 'js-api-tests' || file === 'plugin-tests')
    assert.match(group,/^[a-zA-Z_$][\w$]*$/)
    assert.match(name,/^[a-zA-Z_$][\w$]*$/)
    const tests = loadGroups(dir,file,[group])[group]
    assert.ok(Object.hasOwn(tests,name))
    const api = {...await import('../index.mjs'),ESBUILD_PACKAGE_PATH:join(root,'index.mjs')}
    const testDir = join(dir,'scripts','.'+file,name)
    const fn = tests[name]
    try {
      await fn({esbuild:api,testDir})
      process.send('complete')
    } catch (error) {
      // Do not send local paths, source text or object details to the parent.
      // A failed test may leave an active server behind. Exit after IPC flush.
      const category = error?.code === 'ERR_ASSERTION' ? 'assertion'
        : /^Timeout after /.test(error?.message) ? 'timeout' : 'exception'
      process.send(category,()=>process.exit(1))
    }
  } else {
    const index = Number(process.argv[2])
    assert.ok(Number.isSafeInteger(index) && index >= 0)
    const folder = join(dir,'scripts','.isolated-' + index)
    const {tests} = loadGroups(dir,'end-to-end-tests',['tests'],'main()',folder)
    process.send(await tests[index]() === true)
  }
}
