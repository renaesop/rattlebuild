// The Unix half of internal/bundler_tests/bundler_test.go. Preserve the
// phase boundary, ordered messages and output snapshot of each fixture.
// Unsupported fixtures remain covered by the parent inventory.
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
const legalModes={'config.LegalCommentsNone':'none','config.LegalCommentsInline':'inline',
  'config.LegalCommentsEndOfFile':'eof','config.LegalCommentsLinkedWithComment':'linked',
  'config.LegalCommentsExternalWithoutComment':'external'}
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

const cssFeatures=new Set((
  'color-functions gradient-double-position gradient-interpolation gradient-midpoints '+
  'hwb hex-rgba inline-style inset-property is-pseudo-class media-range modern-rgb-hsl nesting rebecca-purple'
).split(' '))

// Map only reviewed regexp.MustCompile literals to fixed matchers. Go's
// unflagged dot excludes LF alone. JS dot also excludes CR, LS and PS.
// Both languages anchor $ at the end of the input without multiline mode.
function propertyFilter(value) {
  switch(value) {
    case '_': return /_/
    case 'x': return /x/
    case '^_': return /^_/
    case '_$': return /_$/
    case '.': return /[^\n]/u
    case '^_.*_$': return /^_[^\n]*_$/u
    default: assert.fail('Unsupported Go property filter')
  }
}

// The reader distinguishes primitive constants from identifier paths.
// Only the latter may become unquoted define values. Never interpret
// arbitrary input as JavaScript or accept unreviewed internal flags.
const defineKeywords=new Set(('break case catch class const continue debugger default delete do else enum export '+
  'extends false finally for function if in instanceof new null return super switch throw true try typeof var void while with').split(' '))
function definePath(parts) {
  assert.ok(strings(parts) && parts.length && parts.length<=64 &&
    parts.every(p=>/^[$_a-zA-Z][$_a-zA-Z0-9]*$/.test(p)) &&
    !defineKeywords.has(parts[0]) && (parts[0]!=='import' || parts[1]==='meta'))
  return parts.join('.')
}

function applyDefines(items,options) {
  assert.ok(Array.isArray(items) && items.length)
  const seen=new Set(),values=[],pure=[]
  for(const item of items) {
    assert.ok(dictionary(item) && Object.keys(item).length===2 && Object.hasOwn(item,'KeyParts'))
    const name=definePath(item.KeyParts)
    assert.ok(!seen.has(name))
    seen.add(name)
    if(Object.hasOwn(item,'Pure')) {
      assert.equal(item.Pure,true)
      pure.push(name)
    } else if(Object.hasOwn(item,'Parts')) {
      assert.notEqual(name,'process.env.NODE_ENV')
      values.push([name,definePath(item.Parts)])
    } else {
      assert.ok(Object.hasOwn(item,'Constant'))
      const value=item.Constant
      assert.ok(value===null || typeof value==='string' ||
        Number.isInteger(value) && value>=0 && value<=0x7fffffff && !Object.is(value,-0))
      values.push([name,JSON.stringify(value)])
    }
  }
  if(values.length) options.define=Object.fromEntries(values)
  if(pure.length) options.pure=pure
}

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

function fatalLog(text,debug) {
  assert.equal(typeof text,'string')
  if(!text) return false
  assert.ok(text.endsWith('\n'))
  let fatal=false
  for(const [i,line] of text.slice(0,-1).split('\n').entries()) {
    const m=/^(?:.+?: )??(ERROR|WARNING|DEBUG|NOTE): .+$/.exec(line)
    assert.ok(m && (i || m[1]!=='NOTE') && (debug || m[1]!=='DEBUG'),'Unknown bundler diagnostic')
    if(m[1]==='ERROR') fatal=true
  }
  return fatal
}

// The internal form alternates literal bytes with one optional
// placeholder. Reject brackets in literals so conversion to the public
// template syntax never creates new placeholders across part boundaries.
function pathTemplate(parts,asset) {
  assert.ok(Array.isArray(parts))
  if(!parts.length) return
  const placeholders={'config.NoPlaceholder':'','config.NamePlaceholder':'[name]',
    'config.DirPlaceholder':'[dir]','config.HashPlaceholder':'[hash]','config.ExtPlaceholder':'[ext]'}
  let pattern=''
  for(const part of parts) {
    assert.ok(dictionary(part) && Object.keys(part).every(k=>k==='Data'||k==='Placeholder'))
    if(Object.hasOwn(part,'Data')) {
      assert.ok(typeof part.Data==='string' && !/[\[\]\\\0-\x1f<>:"|?*]/.test(part.Data))
      if(asset) assert.match(part.Data,/^[a-zA-Z0-9_=./-]*$/)
      pattern+=part.Data
    }
    if(Object.hasOwn(part,'Placeholder')) {
      assert.equal(typeof part.Placeholder,'string')
      pattern+=lookup(placeholders,part.Placeholder)
    }
  }
  assert.ok(pattern && !pattern.startsWith('/') && !pattern.split('/').includes('..'))
  return pattern
}

// The Unix helper appends advanced entries after ordinary paths. When
// InputPathInFileNamespace is explicit, verify the exact virtual file
// that makes the public resolver set the same flag.
function entryPoints(row,files) {
  assert.ok(strings(row.EntryPaths) && row.EntryPaths.every(p=>p && !p.includes('\0')))
  const entries=[...row.EntryPaths]
  if(Object.hasOwn(row,'EntryPathsAdvanced')) {
    assert.ok(Array.isArray(row.EntryPathsAdvanced))
    for(const item of row.EntryPathsAdvanced) {
      assert.ok(dictionary(item))
      for(const [key,value] of Object.entries(item)) {
        if(key==='InputPathInFileNamespace') assert.equal(typeof value,'boolean')
        else assert.ok((key==='InputPath' || key==='OutputPath') && typeof value==='string' && !/[\\\0]/.test(value))
      }
      assert.ok(Object.hasOwn(item,'InputPath') && item.InputPath)
      if(item.InputPathInFileNamespace) assert.ok(!item.InputPath.includes('*') &&
        Object.hasOwn(files,posix.resolve('/',row.AbsWorkingDir,item.InputPath)))
      entries.push(item.OutputPath?{in:item.InputPath,out:item.OutputPath}:item.InputPath)
    }
  }
  assert.ok(entries.length>0 || Object.hasOwn(row.Options,"Stdin"))
  return entries
}

export function snapshotOptions(row) {
  assert.ok(row.Helper==='expectBundled' || row.Helper==='expectBundledUnix')
  if(Object.hasOwn(row,'DebugLogs')) assert.equal(typeof row.DebugLogs,'boolean')
  const scan=fatalLog(row.ExpectedScanLog,row.DebugLogs),compile=fatalLog(row.ExpectedCompileLog,row.DebugLogs)
  assert.ok(!scan || !row.ExpectedCompileLog)
  if(scan || compile) assert.equal(row.Expected,null)
  else bytes(row.Expected)
  assert.equal(typeof row.AbsWorkingDir,'string')
  assert.ok(dictionary(row.Files))
  const files=Object.fromEntries(Object.entries(row.Files).map(([path,data])=>[path,bytes(data)]))
  const entries=entryPoints(row,files)
  const o=row.Options
  assert.ok(dictionary(o))
  const properties={}
  for(const [name,v] of Object.entries(o)) {
    if(['MinifySyntax','MinifyWhitespace','MinifyIdentifiers','TreeShaking','KeepNames','CodeSplitting','ExternalPackages','IgnoreDCEAnnotations','WriteToStdout','NeedsMetafile'].includes(name)) assert.equal(typeof v,'boolean')
    else if(['AbsOutputDir','AbsOutputFile','AbsOutputBase','PublicPath','Mode','OutputFormat','Platform'].includes(name)) assert.equal(typeof v,'string')
    else if(['ExtensionOrder','MainFields','Conditions'].includes(name)) assert.ok(strings(v))
    else if(name==='Plugins') {
      assert.ok(dictionary(v))
      assert.deepEqual(Object.keys(v).sort(),['prefix','replacement'])
      assert.match(v.prefix,/^(?:[a-zA-Z0-9_@-]+\/)+$/)
      assert.match(v.replacement,/^\/(?:[a-zA-Z0-9_@-]+\/)+$/)
    }
    else if(name==='Stdin') {
      assert.ok(dictionary(v) && Object.keys(v).length===2 && typeof v.Contents==='string' &&
        typeof v.AbsResolveDir==='string' && v.AbsResolveDir.startsWith('/') &&
        !/[\\\0]/.test(v.AbsResolveDir) && posix.resolve(v.AbsResolveDir)===v.AbsResolveDir)
      properties.stdin={contents:v.Contents,resolveDir:v.AbsResolveDir}
    }
    else if(name==='SourceMap') {
      assert.equal(typeof v,'string')
      properties.sourcemap=lookup({'config.SourceMapLinkedWithComment':'linked','config.SourceMapExternalWithoutComment':'external'},v)
    }
    else if(['AssetPathTemplate','EntryPathTemplate','ChunkPathTemplate'].includes(name)) {
      const pattern=pathTemplate(v,name==='AssetPathTemplate')
      if(pattern) properties[lookup({AssetPathTemplate:'assetNames',EntryPathTemplate:'entryNames',ChunkPathTemplate:'chunkNames'},name)]=pattern
    }
    else if(name==='PackageAliases') {
      assert.ok(dictionary(v))
      for(const [key,value] of Object.entries(v)) {
        assert.ok(key && !key.startsWith('.') && !/[\\:\0]/.test(key) && key.split('/').every(x=>x && x!=='.' && x!=='..'))
        assert.ok(typeof value==='string' && value && !value.includes('\0'))
      }
      properties.alias=Object.fromEntries(Object.entries(v))
    }
    else if(name==='LegalComments') {
      assert.equal(typeof v,'string')
      properties.legalComments=lookup(legalModes,v)
    }
    else if(name==='LineLimit') {
      assert.ok(Number.isInteger(v) && v>=0 && v<=0x7fffffff)
      properties.lineLimit=v
    }
    else if(name==='DropLabels') {
      assert.ok(strings(v) && v.every(name=>!name.includes(',') && !name.includes('\0')))
      properties.dropLabels=v.slice()
    }
    else if(name==='Defines') applyDefines(v,properties)
    else if(name==='MangleProps') properties.mangleProps=propertyFilter(v)
    else if(name==='ReserveProps') properties.reserveProps=propertyFilter(v)
    else if(name==='MangleQuoted') {
      assert.equal(typeof v,'boolean')
      properties.mangleQuoted=v
    }
    else if(name==='JSX') {
      assert.ok(dictionary(v) && !(v.Preserve && v.AutomaticRuntime))
      for(const [k,value] of Object.entries(v)) {
        if(k==='Parse') assert.ok(value===true && v.Preserve===true)
        else if(k==='Fragment' && dictionary(value)) {
          const c=value.Constant
          assert.ok(Object.keys(value).length===1 && Object.hasOwn(value,'Constant') &&
            (typeof c==='string' || c===null || Number.isInteger(c) && c>=0 && c<=0x7fffffff && !Object.is(c,-0)) &&
            JSON.stringify(c).length<=256)
        } else if(k==='Factory' || k==='Fragment') assert.ok(strings(value) && value.length &&
          value.every(part=>/^[$_a-zA-Z][$_a-zA-Z0-9]*$/.test(part)) && value.join('.').length<=256)
        else assert.ok(['Development','SideEffects','AutomaticRuntime','Preserve'].includes(k) && typeof value==='boolean')
      }
    } else if(name==='TS') {
      assert.ok(dictionary(v) && Object.keys(v).length===1 && typeof v.UseDefineForClassFields==='boolean')
      assert.ok(!o.TSConfigPath && !Object.keys(files).some(f=>/\/(?:ts|js)config\.json$/.test(f)))
    }
    else if(name==='JSBanner') assert.equal(typeof v,'string')
    else if(name==='OutputExtensionJS') assert.ok(typeof v==='string' && /^\.[a-zA-Z0-9_.-]+$/.test(v))
    else if(name==='InjectPaths' || name==='AbsNodePaths') assert.ok(strings(v) && v.every(x=>posix.isAbsolute(x) && !x.includes('\0')))
    else if(name==='TSConfigPath') assert.ok(typeof v==='string' && posix.isAbsolute(v) && !v.includes('\0'))
    else if(name==='GlobalName') assert.ok(strings(v) && v.length && v.every(x=>/^[$_a-zA-Z][$_a-zA-Z0-9]*$/.test(x)))
    else if(name==='ExternalSettings') validateExternals(v)
    else if(name==='UnsupportedJSFeatures') assert.ok(typeof v==='string' ? /^es(5|201[5-9]|202[0-5])$/.test(v) :
      strings(v) && v.length && v.every(x=>jsFeatures.has(x)))
    else if(name==='UnsupportedCSSFeatures') assert.ok(strings(v) && v.length && v.every(x=>cssFeatures.has(x)))
    else if(name==='OriginalTargetEnv') {
      assert.ok(typeof v==='string' && !/[\r\n\0]/.test(v))
      const bundle=o.Mode==='config.ModeBundle',mask=o.UnsupportedJSFeatures
      if(o.UnsupportedCSSFeatures) assert.ok(bundle && mask===undefined)
      else if(mask!==undefined) assert.ok(bundle && v.toLowerCase()===mask)
      else assert.ok((bundle || o.Mode==='config.ModePassThrough') && v.toLowerCase()==='esnext')
    }
    else if(name==='ExtensionToLoader') assert.ok(dictionary(v) && strings(Object.values(v)))
    else assert.fail('Unmapped bundler option')
  }
  const mode=o.Mode??'config.ModePassThrough'
  assert.ok(['config.ModeBundle','config.ModeConvertFormat','config.ModePassThrough'].includes(mode))
  const bundle=mode==='config.ModeBundle'
  const format=lookup(formats,o.OutputFormat??'config.FormatPreserve') ?? (bundle?'esm':undefined)
  const cwd=row.AbsWorkingDir || '/'
  const options={
    ...properties,
    files,entryPoints:entries,absWorkingDir:cwd,write:false,
    bundle,format,platform:lookup(platforms,o.Platform??'config.PlatformBrowser'),
    resolveExtensions:o.ExtensionOrder??['.tsx','.ts','.jsx','.js','.css','.json'],
    treeShaking:bundle || (mode==='config.ModeConvertFormat' && format==='iife') || !!o.TreeShaking,
    minifySyntax:!!o.MinifySyntax,minifyWhitespace:!!o.MinifyWhitespace,
  }
  if(row.DebugLogs) options.logLevel='debug'
  if(o.MinifyIdentifiers) options.minifyIdentifiers=true
  if(o.JSX) {
    const j=o.JSX
    if(j.Factory) options.jsxFactory=j.Factory.join('.')
    if(j.Fragment) options.jsxFragment=Array.isArray(j.Fragment)?j.Fragment.join('.'):JSON.stringify(j.Fragment.Constant)
    if(j.Development!==undefined) options.jsxDev=j.Development
    if(j.SideEffects!==undefined) options.jsxSideEffects=j.SideEffects
    if(j.Preserve || j.AutomaticRuntime) options.jsx=j.Preserve?'preserve':'automatic'
  }
  if(o.TS) options.tsconfigRaw={compilerOptions:{useDefineForClassFields:o.TS.UseDefineForClassFields}}
  if(o.JSBanner!==undefined) options.banner={js:o.JSBanner}
  if(o.IgnoreDCEAnnotations!==undefined) options.ignoreAnnotations=o.IgnoreDCEAnnotations
  if(o.AbsNodePaths) options.nodePaths=o.AbsNodePaths
  if(o.OutputExtensionJS) options.outExtension={'.js':o.OutputExtensionJS}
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
  const mask=[...(Array.isArray(features)?features:[]),...(o.UnsupportedCSSFeatures??[])]
  if(mask.length) options.supported=Object.fromEntries(mask.map(name=>[name,false]))
  if(o.NeedsMetafile!==undefined) options.metafile=o.NeedsMetafile
  if(o.WriteToStdout) assert.ok(o.AbsOutputFile===undefined && o.AbsOutputDir===undefined)
  else if(o.AbsOutputFile) options.outfile=o.AbsOutputFile
  else options.outdir=o.AbsOutputDir||cwd
  if(o.AbsOutputBase) options.outbase=o.AbsOutputBase
  if(o.PublicPath) options.publicPath=o.PublicPath
  if(o.ExtensionToLoader) {
    // The internal option replaces the default map. Public loader options
    // augment defaults, so an unmatched file is only equivalent when
    // its extension has no implicit loader in the public API either.
    const keys=Object.keys(o.ExtensionToLoader)
    for(const file of Object.keys(files)) {
      const implicit=/\.(?:[cm]?[jt]s|[jt]sx|css|json|txt)$/.test(file) || !posix.extname(file)
      assert.ok(!implicit || keys.some(ext=>ext?file.endsWith(ext):!posix.extname(file)),'Incomplete custom loader map')
    }
    options.loader=Object.fromEntries(
      Object.entries(o.ExtensionToLoader).map(([ext,v])=>[ext,lookup(loaders,v)]))
  }
  return options
}

// Match logger.NewDeferLog and Msg.String with IncludeSource=false.
// Go compares UTF-8 bytes, with a missing location before any file.
// Keep a message's notes together, even if a note points to another file.
function logText(errors,warnings,cwd,debug) {
  const items=[]
  function line(message,kind) {
    return (message.location?message.location.file+': ':'')+kind+': '+message.text+'\n'
  }
  const valid=m=>m && typeof m.text==='string' && (m.location===null ||
    m.location && typeof m.location.file==='string' && Number.isInteger(m.location.line) &&
    Number.isInteger(m.location.column))
  const rank={ERROR:0,WARNING:1,DEBUG:4}
  for(const [kind,list] of [['ERROR',errors],['WARNING',warnings],['DEBUG',debug]]) for(const m of list) {
    if(!valid(m) || !Array.isArray(m.notes) || !m.notes.every(valid)) return
    items.push({kind,loc:m.location,path:m.location && Buffer.from(posix.resolve(cwd,m.location.file)),
      value:Buffer.from(m.text),text:line(m,kind)+m.notes.map(n=>line(n,'NOTE')).join('')})
  }
  items.sort((a,b)=>{
    if(!a.loc || !b.loc) return +!!a.loc - +!!b.loc
    return Buffer.compare(a.path,b.path) || Buffer.compare(Buffer.from(a.loc.file),Buffer.from(b.loc.file)) ||
      a.loc.line-b.loc.line || a.loc.column-b.loc.column ||
      rank[a.kind]-rank[b.kind] || Buffer.compare(a.value,b.value)
  })
  return items.map(x=>x.text).join('')
}

export function compareBundle(row,buildSync) {
  const options=snapshotOptions(row)
  let result,threw=false
  // The internal conversion mode can preserve import syntax without
  // appending a new ESM export clause. The public API has no such format.
  const convert=row.Options.Mode==='config.ModeConvertFormat' && options.format===undefined
  try { result=buildSync(options,row.Options.ExternalSettings,row.Options.OriginalTargetEnv,convert,row.Options.Plugins) } catch(error) {
    if(!error?.errors?.length) return 'Build failed'
    result=error
    threw=true
  }
  if(!Array.isArray(result?.errors) || !Array.isArray(result?.warnings)) return 'Diagnostic log differs'
  const {errors,warnings,scanWarningCount:count}=result
  const debug=row.DebugLogs?result.debugMessages:[]
  if(!Array.isArray(debug) || !row.DebugLogs && result.debugMessages?.length) return 'Diagnostic log differs'
  if(row.DebugLogs || row.ExpectedScanLog || row.ExpectedCompileLog) {
    // A null boundary means scanning stopped early. Never infer a phase
    // from what the fixture expects, or accept an unrelated exception.
    const failedScan=count===null
    if(failedScan?!threw:!Number.isInteger(count) || count<0 || count>warnings.length)
      return 'Missing diagnostic phase'
    const split=failedScan?warnings.length:count
    const debugCount=row.DebugLogs?result.scanDebugCount:0
    if(row.DebugLogs && (failedScan?debugCount!==null:!Number.isInteger(debugCount) ||
        debugCount<0 || debugCount>debug.length)) return 'Missing diagnostic phase'
    const at=failedScan?debug.length:debugCount
    const scan=logText(failedScan?errors:[],warnings.slice(0,split),options.absWorkingDir,debug.slice(0,at))
    if(scan!==row.ExpectedScanLog) return 'Scan log differs'
    if(!failedScan && logText(errors,warnings.slice(split),options.absWorkingDir,debug.slice(at))!==row.ExpectedCompileLog)
      return 'Compile log differs'
    if(row.Expected===null)
      return threw && errors.length && !result.outputFiles?.length ? undefined : 'Expected build failure'
    if(threw || errors.length) return 'Build failed'
  } else if(threw) return 'Build failed'
  else if(errors.length || warnings.length) return 'Diagnostic log differs'
  if(!Array.isArray(result.outputFiles)) return 'Missing output files'
  const chunks=[]
  for(const {path,contents} of result.outputFiles) {
    if(typeof path!=='string'||!(contents instanceof Uint8Array)) return 'Malformed output file'
    if(chunks.length) chunks.push(Buffer.from('\n'))
    chunks.push(Buffer.from('---------- '+path+' ----------\n'),contents)
  }
  // The pinned Go harness appends the metafile immediately after the
  // final output (no blank separator) and compares the entire JSON text.
  if(options.metafile) {
    if(!dictionary(result.metafile)) return 'Missing metafile'
    chunks.push(Buffer.from('---------- metafile.json ----------\n'+JSON.stringify(result.metafile,null,2)+'\n'))
  } else if(result.metafile!==undefined) return 'Unexpected metafile'
  if(!Buffer.concat(chunks).equals(Buffer.from(bytes(row.Expected)))) return 'Output differs'
}
