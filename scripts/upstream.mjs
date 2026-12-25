// Run the pinned upstream assertions against the local module. The upstream
// installForTests/buildBinary entry points would otherwise build esbuild.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { loadGroups,needsIsolation,runJSIsolated,runIsolated } from './upstream-child.mjs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import {compareBundle} from './bundle-snapshots.mjs'
import * as compiler from '../index.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const archive = join(root, 'test/upstream/esbuild-0.28.2.tar.gz')
const sha256 = 'fa870f3d0b8428579f410bdc8f6e61037383c45eaeee718d1e934c9b3a4d2e34'
const commit = '609683d892977362a0f99026cb74b96263d728a9'
const reportPath = join(root, '.tools/upstream.json')
const dir = mkdtempSync(join(tmpdir(), 'rattlebuild-tests-'))
const api = {...compiler, ESBUILD_PACKAGE_PATH:join(root,'index.mjs')}
const passed = []
const failed = []
const pending = []
const groups = {}
const details = {}
const only = process.argv[2]
if (only && !['--go-literals','--bundle-snapshots','--js','--cli'].includes(only)) throw new Error('Unknown compatibility test selection')

function record(group, id, reason) {
  const stats = groups[group] ??= {passed:0,failed:0}
  if (reason === undefined) {
    passed.push(id)
    stats.passed++
  } else {
    failed.push(id)
    stats.failed++
    // Diagnostics are local only. Keep CI summaries free of paths and input.
    details[id] = String(reason).split('\n')[0].slice(0,180)
  }
}

async function runJS() {
  const suites = [
    ['js-api-tests', ['buildTests','watchTests','serveTests','transformTests','formatTests','analyzeTests','apiSyncTests','childProcessTests','serialTests']],
    ['plugin-tests', ['pluginTests','syncTests']],
  ]
  for (const [file,names] of suites) {
    const tests = loadGroups(dir, file,names)
    for (const [group, table] of Object.entries(tests)) {
      assert.ok(Object.keys(table).length, 'No tests found in ' + group)
      for (const [name, fn] of Object.entries(table)) {
        const id = file + '/' + group + '/' + name
        const testDir = join(dir, 'scripts', '.' + file, name)
        mkdirSync(testDir, {recursive:true})
        try {
          if (needsIsolation(fn)) await runJSIsolated(dir,file,group,name)
          else await fn({esbuild:api, testDir})
          record(group,id)
        } catch (error) {
          record(group,id,String(error))
        } finally {
          rmSync(testDir, {recursive:true,force:true})
        }
      }
      console.log(group,groups[group])
    }
  }
}

async function runGo() {
  const options = {encoding:'utf8',maxBuffer:64*1024*1024}
  const output = process.env.RATTLEBUILD_TEST_READER
    ? execFileSync(process.env.RATTLEBUILD_TEST_READER,[dir],options)
    : execFileSync('go',['run',join(root,'scripts/upstream-cases.go'),dir],{...options,cwd:root})
  const {Files, Tests, Checks, UnmappedCalls} = JSON.parse(output)
  assert.equal(Files,34)
  assert.equal(Tests.length,1400)
  assert.equal(Checks.length,12907)
  assert.equal(new Set(Checks.map(item=>item.ID)).size,Checks.length)
  assert.equal(UnmappedCalls.length,0)
  pending.push(...Tests.map(test => 'go-function/' + test))
  pending.push(...UnmappedCalls.map(id => 'go-helper/' + id))
  // Mirror ^compat.CSSFeature(0) from the pinned helpers, including inline-style.
  const lowerAll=Object.fromEntries(('color-functions gradient-double-position gradient-interpolation gradient-midpoints ' +
    'hwb hex-rgba inline-style inset-property is-pseudo-class media-range modern-rgb-hsl nesting rebecca-purple')
    .split(' ').map(name=>[name,false]))
  // The prefix helper targets all seven browsers at version zero
  // independently of grammar lowering. It leaves the latter disabled.
  const prefixes={target:['chrome0','edge0','firefox0','ie0','ios0','opera0','safari0'],
    supported:Object.fromEntries(Object.keys(lowerAll).map(name=>[name,true]))}
  for (const {ID,Helper,Input,Expected,Log,JSX,Surrogate,Target,CSS,Unsupported,Path} of Checks) {
    if (Path) {
      const relative = Path.Kind === 'relative'
      assert.ok(relative || Path.Kind === 'strip')
      assert.equal(typeof Path.OK,'boolean')
      const group = relative ? 'fs-relative' : 'api-strip-prefix'
      try {
        const actual = relative
          ? compiler.relativePath(Path.Base,Input,Path.Windows,Path.Cwd)
          : compiler.stripDirPrefix(Input,Path.Base,Path.Slashes)
        // A successful empty string is distinct from an unsuccessful
        // lookup. Throwing does not count as the expected false flag.
        record(group,ID,actual === (Path.OK ? Expected : undefined) ? undefined : 'Path or success flag differs')
      } catch (error) { record(group,ID,String(error)) }
      continue
    }
    const first = ID.startsWith('internal/js_lexer/')
    const diagnostic = Helper === 'expectLexerError' || Helper === 'expectLexerErrorString' || Helper.startsWith('expectParseError')
    const jsx = Helper.startsWith('expectPrintedJSX')
    const effects = Helper === 'expectPrintedJSXSideEffects'
    const preserve = jsx && !JSX && !effects && !ID.endsWith(':transform')
    const noAmbiguousLessThan = Helper.endsWith('TSNoAmbiguousLessThan')
    const loader = noAmbiguousLessThan || Helper.endsWith('TS') ? 'ts' : Helper.endsWith('TSX') ? 'tsx' : JSX || jsx || Helper.endsWith('JSX') ? 'jsx'
      : ID.startsWith('internal/css_') ? 'css' : 'js'
    const mangle = Helper.includes('Mangle')
    const minify = Helper.endsWith('Minify') || Helper.endsWith('MinifyASCII')
    const cssQuote = Helper === 'expectPrintedString'
    const ascii = Helper.endsWith('ASCII')
    const parser = ID.startsWith('internal/css_parser/')
    const assign = Helper.endsWith('AssignSemanticsTS') || Helper === 'expectPrintedAssignSemanticsTargetTS'
    const decorators = Helper.endsWith('ExperimentalDecoratorTS')
    const json = Helper.endsWith('JSON') || Helper === 'expectPrintedJSONWithWarning'
    const group = json ? 'json-parser' : Helper === 'expectPrintedLocal' ? 'css-local' : CSS ? 'css-lower' : Unsupported ? loader+'-features' : decorators ? 'ts-decorators' : assign ? 'ts-assign' : Target ? loader + '-target' : mangle ? loader + '-syntax' : ID.endsWith(':normal') ? 'js-normal' : first ? 'js-lexer' : JSX ? 'jsx-automatic' : jsx ? preserve ? 'jsx-preserve' : 'jsx-transform'
      : diagnostic ? loader + '-diagnostic' : cssQuote ? 'css-quote' : ascii ? loader + '-ascii' : parser ? 'css-parser'
      : loader + (minify ? '-compact' : '-print')
    try {
      const options = ascii ? {loader,charset:'ascii',minifyWhitespace:minify} : {loader,minifyWhitespace:minify}
      if (CSS === 'prefixes') Object.assign(options,prefixes)
      else if (CSS) options.supported = CSS === 'all' ? lowerAll : {[CSS]:false}
      if (decorators) options.tsconfigRaw = {compilerOptions:{experimentalDecorators:true}}
      if (assign) options.tsconfigRaw = {compilerOptions:{useDefineForClassFields:false}}
      if (Target) options.target = 'es' + Target
      if (Unsupported) options.supported = Object.fromEntries(Unsupported.map(name=>[name,false]))
      if (mangle) options.minifySyntax = true
      if (JSX) Object.assign(options,{jsx:'automatic',jsxDev:JSX.Development,jsxSideEffects:JSX.SideEffects,
        jsxImportSource:JSX.ImportSource || undefined,jsxRuntimeImports:!JSX.OmitJSXRuntimeForTests})
      if (preserve) options.jsx = 'preserve'
      if (effects) options.jsxSideEffects = true
      let result
      try {
        result = Helper === 'expectPrintedLocal' ? await compiler.printLocalCSS(Input)
          : json ? await compiler.printJSON(Input) : first ? await compiler.scanFirst(Input) : cssQuote ? {code:await compiler.quoteCSSString(Input),warnings:[]}
          // Both CSS helpers compare css_printer.Print(...).CSS directly.
          : loader === 'css' ? await compiler.printParsed(Input,options)
          // expectPrintedCommon in the pinned js_parser package sets
          // OmitRuntimeForTests for every parse, even without MinifySyntax.
          : noAmbiguousLessThan ? await compiler.printParsed(Input,options,{noAmbiguousLessThan:true})
          // expectParseErrorCommon also invokes the Go parser directly.
          // Its loader notes depend on logger.API, as do build diagnostics.
          : ID.startsWith('internal/js_parser/') ? await compiler.printParsed(Input,options)
          // js_printer passes the parsed tree directly to Print with
          // runtime imports and the configured printer minification.
          : !diagnostic && ID.startsWith('internal/js_printer/') ? await compiler.printParsed(Input,options,{runtimeImports:true})
          : await compiler.transform(Input,options)
      } catch (error) {
        // expectParseErrorCommon compares the entire diagnostic stream.
        // A thrown error alone cannot satisfy a negative test.
        if (!(error instanceof SyntaxError) || (!diagnostic && !parser)) throw error
        if (error.diagnostics) result = {code:error.partialCode, messages:error.diagnostics,errors:error.errors}
        else if (diagnostic) {
          record(group,ID,'<stdin>: ERROR: ' + error.message + '\n' === Expected ? undefined : 'Diagnostic log differs')
          continue
        } else throw error
      }
      const log = (result.messages ?? result.warnings).map(message => {
        const prefix = location => location ? location.file + ': ' : ''
        const level = result.errors?.includes(message) ? 'ERROR: ' : 'WARNING: '
        return prefix(message.location) + level + message.text + '\n' +
          message.notes.map(note => prefix(note.location) + 'NOTE: ' + note.text + '\n').join('')
      }).join('')
      if (first && !diagnostic) {
        const numeric = Helper === 'expectNumber'
        const kind = {expectString:'string',expectIdentifier:'identifier',expectHashbang:'hashbang',expectBigInteger:'bigint'}[Helper]
        const matches = numeric ? result.kind === 'number' && Object.is(result.value,Number(Expected))
          : Surrogate !== undefined ? result.kind === 'string' && result.value.length === 1 && result.value.charCodeAt(0) === Surrogate
          : result.kind === kind && result.value === Expected
        record(group,ID,matches && !log ? undefined : 'First token or diagnostic differs')
      } else if (diagnostic) record(group,ID,log === Expected ? undefined : 'Diagnostic log differs')
      else if ((parser || json) && log !== Log) record(group,ID,'Diagnostic log differs')
      else if (result.code !== Expected) record(group,ID,'Output differs')
      else record(group,ID)
    } catch (error) { record(group,ID,String(error)) }
  }
  console.log('Upstream Go literal comparisons', groups)
}

function runBundles() {
  const stdout=execFileSync('go',['run',join(root,'scripts/upstream-bundles.go'),dir],
    {encoding:'utf8',maxBuffer:64*1024*1024,cwd:root})
  const {Snapshots,Checks,Pending}=JSON.parse(stdout)
  const ids=[...Checks,...Pending].map(x=>x.ID)
  assert.equal(Snapshots,955)
  assert.equal(Checks.length,1068)
  assert.equal(Checks.filter(x=>x.DebugLogs).length,11)
  assert.equal(Checks.filter(x=>x.Options.DropLabels!==undefined).length,2)
  assert.equal(Checks.filter(x=>x.Options.LegalComments!==undefined).length,16)
  assert.equal(Checks.filter(x=>x.Expected===null).length,115)
  assert.equal(Checks.filter(x=>x.ExpectedScanLog || x.ExpectedCompileLog).length,178)
  assert.equal(Checks.filter(x=>x.Options.LineLimit!==undefined).length,2)
  assert.equal(Checks.filter(x=>x.Options.Stdin!==undefined).length,1)
  assert.equal(Checks.filter(x=>x.Options.Plugins!==undefined).length,1)
  assert.equal(Pending.length,2)
  assert.ok(Pending.every(x=>x.Reason==='no supported Unix helper' && x.ID.includes('Windows')))
  assert.equal(new Set(ids).size,ids.length,'Duplicate bundler fixture')
  // The literal reader already inventories the parent Go functions. An
  // individual Unix result cannot stand in for other OSes or subtests.
  if(!only) assert.deepEqual(ids.map(id=>'go-function/'+id).sort(),
    pending.filter(id=>id.startsWith('go-function/internal/bundler_tests/') &&
      id!=='go-function/internal/bundler_tests/bundler_test.go/TestMain').sort())
  for(const row of Checks) {
    // __expectBundledImpl sets OmitRuntimeForTests before scanning.
    // Compare the complete output bytes, including every helper call.
    record('bundle-unix','bundle-unix/'+row.ID,compareBundle(row,compiler.printBundle))
  }
  console.log('Unix bundler checks',groups['bundle-unix'],'unmapped parents',Pending.length)
}

async function runCLI(e2e,wasm) {
  const cli = join(root,'bin/rattlebuild.mjs')
  const native = process.env.ESBUILD_NATIVE_REFERENCE
  // Exactly two unmodified tests compute their expected text by invoking
  // the native executable. It is never used by the compiler or the CLI.
  if (native) assert.equal(execFileSync(native,['--version'],{encoding:'utf8'}).trim(),'0.28.2')
  for (const [name,fn] of Object.entries(wasm)) {
    const id = 'wasm-tests/' + name
    if (!native && ['stdoutLargeTest','outfileLargeTest'].includes(name)) {
      pending.push(id)
      continue
    }
    const testDir = join(dir,'scripts','.wasm-tests',name)
    mkdirSync(testDir,{recursive:true})
    try {
      await fn({testDir,esbuildPathNative:native,esbuildPathWASM:cli})
      record('wasm-cli',id)
    } catch (e) {
      record('wasm-cli',id,String(e))
    } finally { rmSync(testDir,{recursive:true,force:true}) }
  }
  console.log('Wasm CLI',groups['wasm-cli'])
  let next = 0
  async function worker() {
    while (next < e2e.length) {
      const index = next++
      const id = 'end-to-end-tests/' + index
      try {
        const passed = await runIsolated(join(root,'scripts/upstream-child.mjs'),dir,index)
        record('end-to-end',id,passed === true ? undefined : 'Upstream runner reported failure')
      } catch (e) { record('end-to-end',id,String(e)) }
    }
  }
  await Promise.all(Array.from({length:6},worker))
  console.log('End-to-end',groups['end-to-end'])
}

const originalDir = process.cwd()
try {
  const bytes = readFileSync(archive)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256)
  execFileSync('tar',['-xzf','-','-C',dir],{input:bytes})
  assert.equal(readFileSync(join(dir,'version.txt'),'utf8').trim(),'0.28.2')
  process.chdir(dir)
  if (!only || only === '--go-literals') await runGo()
  if (!only || only === '--bundle-snapshots') runBundles()
  if (!only || only === '--js') await runJS()
  // Index other runners without executing the official compiler or counting
  // unadapted cases as successful.
  const {tests:e2e} = loadGroups(dir, 'end-to-end-tests',['tests'],'main()')
  const {tests:wasm} = loadGroups(dir, 'wasm-tests',['tests'])
  if (!only || only === '--cli') await runCLI(e2e,wasm)
  else {
    pending.push(...e2e.map((_,index) => 'end-to-end-tests/' + index))
    pending.push(...Object.keys(wasm).map(name => 'wasm-tests/' + name))
  }
  const make = readFileSync(join(dir,'Makefile'),'utf8')
  for (const [,name] of make.matchAll(/^([\w-]+):(?: |$)/gm)) {
    if (/test|verify|typecheck/.test(name) && !['js-api-tests','plugin-tests'].includes(name)) pending.push('make/' + name)
  }
  mkdirSync(dirname(reportPath),{recursive:true})
  const report = {commit,sha256,selection:only ?? 'all',groups,passed,failed,pending,details}
  writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n')
  console.log('Direct checks', {passed:passed.length,failed:failed.length})
  console.log('Pending entries include functions, call sites, CLI cases and suite names. Their counts overlap.')
  console.log('CLI cases indexed',e2e.length,'Wasm CLI cases indexed',Object.keys(wasm).length)
  if (failed.length || (!only && pending.length)) process.exitCode=1
} finally {
  process.chdir(originalDir)
  rmSync(dir,{recursive:true,force:true})
}
