// The Unix half of internal/bundler_tests/bundler_test.go. Only inputs
// expressible with the virtual build API and empty expected logs enter
// this adapter. Unsupported fixtures remain covered by the parent inventory.
import assert from 'node:assert/strict'
import {posix} from 'node:path'

const loaders=Object.fromEntries([
  ['Base64','base64'],['Binary','binary'],['CSS','css'],['Copy','copy'],
  ['DataURL','dataurl'],['Empty','empty'],['File','file'],['GlobalCSS','global-css'],
  ['JS','js'],['JSON','json'],['JSX','jsx'],['LocalCSS','local-css'],
  ['TS','ts'],['TSX','tsx'],['Text','text'],
].map(([name,value])=>['config.Loader'+name,value]))
const formats={'config.FormatPreserve':undefined,'config.FormatESModule':'esm',
  'config.FormatCommonJS':'cjs','config.FormatIIFE':'iife'}
const platforms={'config.PlatformBrowser':'browser','config.PlatformNode':'node','config.PlatformNeutral':'neutral'}
function lookup(table,value) {
  assert.ok(Object.hasOwn(table,value),'Unknown bundler setting')
  return table[value]
}
function dictionary(value) {
  return value && typeof value==='object' && !Array.isArray(value)
}
function strings(values) {
  return Array.isArray(values) && values.every(x=>typeof x==='string')
}

// JSON cannot carry non-UTF8 Go strings losslessly. Only decode an
// explicit canonical base64 record. Ordinary strings are literal contents.
function bytes(value) {
  if(typeof value==='string') return value
  assert.ok(dictionary(value))
  assert.deepEqual(Object.keys(value),['Base64'])
  assert.equal(typeof value.Base64,'string')
  const data=Buffer.from(value.Base64,'base64')
  assert.equal(data.toString('base64'),value.Base64)
  return data
}

const jsFeatures=new Set((
  'arbitrary-module-namespace-names arrow async-await top-level-await async-generator '+
  'class-field class-static-field class-private-accessor class-private-brand-check '+
  'class-private-field class-private-method class-private-static-accessor '+
  'class-private-static-field class-private-static-method const-and-let decorators '+
  'dynamic-import for-await import-meta inline-script logical-assignment '+
  'object-extensions optional-chain template-literal using'
).split(' '))

function validateExternals(value) {
  assert.ok(dictionary(value))
  for(const [phase,rules] of Object.entries(value)) {
    assert.ok(['PreResolve','PostResolve'].includes(phase) && dictionary(rules))
    for(const [kind,items] of Object.entries(rules)){
      if(kind==='Exact') assert.ok(strings(items))
      else {
        assert.ok(kind==='Patterns' && Array.isArray(items))
        for(const pattern of items) {
          assert.ok(dictionary(pattern))
          for(const [key,text] of Object.entries(pattern))
            assert.ok(['Prefix','Suffix'].includes(key) && typeof text==='string')
        }
      }
    }
  }
}

export function snapshotOptions(row) {
  assert.ok(row.Helper==='expectBundled' || row.Helper==='expectBundledUnix')
  assert.equal(row.ExpectedScanLog,'')
  assert.equal(row.ExpectedCompileLog,'')
  bytes(row.Expected)
  assert.equal(typeof row.AbsWorkingDir,'string')
  assert.ok(dictionary(row.Files))
  const files=Object.fromEntries(Object.entries(row.Files).map(([path,data])=>[path,bytes(data)]))
  assert.ok(strings(row.EntryPaths) && row.EntryPaths.length>0)
  const o=row.Options
  assert.ok(dictionary(o))
  for(const [name,v] of Object.entries(o)) {
    if(['MinifySyntax','MinifyWhitespace','MinifyIdentifiers','TreeShaking','KeepNames','CodeSplitting','ExternalPackages'].includes(name)) assert.equal(typeof v,'boolean')
    else if(['AbsOutputDir','AbsOutputFile','AbsOutputBase','PublicPath','Mode','OutputFormat','Platform'].includes(name)) assert.equal(typeof v,'string')
    else if(['ExtensionOrder','MainFields','Conditions'].includes(name)) assert.ok(strings(v))
    else if(name==='InjectPaths') assert.ok(strings(v) && v.every(x=>posix.isAbsolute(x) && !x.includes('\0')))
    else if(name==='TSConfigPath') assert.ok(typeof v==='string' && posix.isAbsolute(v) && !v.includes('\0'))
    else if(name==='GlobalName') assert.ok(strings(v) && v.length && v.every(x=>/^[$_a-zA-Z][$_a-zA-Z0-9]*$/.test(x)))
    else if(name==='ExternalSettings') validateExternals(v)
    else if(name==='UnsupportedJSFeatures') assert.ok(typeof v==='string' ? /^es(5|201[5-9]|202[0-5])$/.test(v) :
      strings(v) && v.length && v.every(x=>jsFeatures.has(x)))
    else if(name==='ExtensionToLoader') assert.ok(dictionary(v) && strings(Object.values(v)))
    else assert.fail('Unmapped bundler option')
  }
  const mode=o.Mode??'config.ModePassThrough'
  assert.ok(['config.ModeBundle','config.ModeConvertFormat','config.ModePassThrough'].includes(mode))
  const bundle=mode==='config.ModeBundle'
  const format=lookup(formats,o.OutputFormat??'config.FormatPreserve') ?? (bundle?'esm':undefined)
  const cwd=row.AbsWorkingDir || '/'
  const options={
    files,entryPoints:row.EntryPaths,absWorkingDir:cwd,write:false,
    bundle,format,platform:lookup(platforms,o.Platform??'config.PlatformBrowser'),
    resolveExtensions:o.ExtensionOrder??['.tsx','.ts','.jsx','.js','.css','.json'],
    treeShaking:bundle || (mode==='config.ModeConvertFormat' && format==='iife') || !!o.TreeShaking,
    minifySyntax:!!o.MinifySyntax,minifyWhitespace:!!o.MinifyWhitespace,
  }
  if(o.MinifyIdentifiers) options.minifyIdentifiers=true
  if(o.MainFields) options.mainFields=o.MainFields
  if(o.Conditions) options.conditions=o.Conditions
  if(o.InjectPaths) options.inject=o.InjectPaths
  if(o.TSConfigPath) options.tsconfig=o.TSConfigPath
  if(o.GlobalName) options.globalName=o.GlobalName.join('.')
  if(o.ExternalPackages!==undefined) options.packages=o.ExternalPackages?'external':'bundle'
  if(o.KeepNames!==undefined) options.keepNames=o.KeepNames
  if(o.CodeSplitting!==undefined) options.splitting=o.CodeSplitting
  const features=o.UnsupportedJSFeatures
  if(typeof features==='string') options.target=features
  else if(features) options.supported=Object.fromEntries(features.map(name=>[name,false]))
  if(o.AbsOutputFile) options.outfile=o.AbsOutputFile
  else options.outdir=o.AbsOutputDir||cwd
  if(o.AbsOutputBase) options.outbase=o.AbsOutputBase
  if(o.PublicPath) options.publicPath=o.PublicPath
  if(o.ExtensionToLoader) {
    // The internal option replaces the default map. Public loader options
    // augment defaults, so every supplied file must have an explicit match.
    const keys=Object.keys(o.ExtensionToLoader)
    for(const file of Object.keys(files)) {
      assert.ok(keys.some(ext=>ext?file.endsWith(ext):!posix.extname(file)),'Incomplete custom loader map')
    }
    options.loader=Object.fromEntries(
      Object.entries(o.ExtensionToLoader).map(([ext,v])=>[ext,lookup(loaders,v)]))
  }
  return options
}

export function compareBundle(row,buildSync) {
  // Reject changes to the reader contract before invoking the compiler.
  const options=snapshotOptions(row)
  let result
  try { result=buildSync(options,row.Options.ExternalSettings) } catch {return 'Build failed'}
  if(result.errors?.length!==0 || result.warnings?.length!==0) return 'Diagnostic log differs'
  if(!Array.isArray(result.outputFiles)) return 'Missing output files'
  const chunks=[]
  for(const {path,contents} of result.outputFiles) {
    if(typeof path!=='string'||!(contents instanceof Uint8Array)) return 'Malformed output file'
    if(chunks.length) chunks.push(Buffer.from('\n'))
    chunks.push(Buffer.from('---------- '+path+' ----------\n'),contents)
  }
  if(!Buffer.concat(chunks).equals(Buffer.from(bytes(row.Expected)))) return 'Output differs'
}
