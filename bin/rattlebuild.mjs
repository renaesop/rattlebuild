#!/usr/bin/env node
import { analyzeMetafileSync, build, formatMessagesSync, version } from '../index.mjs'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync, lstatSync, mkdtempSync, unlinkSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { basename, delimiter, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'

// Stage all files in their destination directories before replacing any.
// Resolve symlinks on inputs only. An output must not follow a symlink
// or overwrite any input, including a loaded package manifest.
function writeOutputs(outputs,inputs,inputIDs) {
  const targets=outputs.filter(x=>x.path)
  const seen=new Set()
  function check(path) {
    for(let dir=dirname(path);dir!==dirname(dir);dir=dirname(dir)) {
      const info=lstatSync(dir,{throwIfNoEntry:false})
      if(info?.isSymbolicLink()) throw new Error('Output directory is a symlink')
      if(info && !info.isDirectory()) throw new Error('Invalid output directory')
    }
    const info=lstatSync(path,{throwIfNoEntry:false,bigint:true})
    if(info && !info.isFile()) throw new Error('Invalid output file')
    // On case-insensitive volumes two realpath spellings can still
    // refer to the same input. Check the file identity at every stage.
    if(inputs.has(path) || info && (inputs.has(realpathSync(path)) || inputIDs.has(info.dev+':'+info.ino)))
      throw new Error('Refusing to overwrite an input file')
    return info
  }
  for(const t of targets) {
    check(t.path)
    if(seen.has(t.path)) throw new Error('Conflicting output files')
    seen.add(t.path)
  }
  let committed=false
  try {
    for(const t of targets) {
      mkdirSync(dirname(t.path),{recursive:true})
      check(t.path)
      t.parent=realpathSync(dirname(t.path))
      t.temp=mkdtempSync(resolve(t.parent,'.rattlebuild-'))
      writeFileSync(resolve(t.temp,'new'),t.data,{flag:'wx',mode:Object.hasOwn(t,'executable') && t.executable?0o777:0o666})
    }
    for(const t of targets) {
      if(realpathSync(dirname(t.path))!==t.parent) throw new Error('Output directory changed')
      const prior=check(t.path)
      if(Object.hasOwn(t,'validate')) t.validate()
      if(prior) {
        renameSync(t.path,resolve(t.temp,'old'))
        t.saved=true
      }
      renameSync(resolve(t.temp,'new'),t.path)
      t.installed=true
    }
    committed=true
  } catch(error) {
    for(const t of targets.reverse()) {
      if(!t.saved && !t.installed) continue
      if(realpathSync(dirname(t.path))!==t.parent) continue
      if(t.saved) {
        renameSync(resolve(t.temp,'old'),t.path)
        t.saved=false
      } else if(t.installed) unlinkSync(t.path)
    }
    throw error
  } finally {
    for(const t of targets) if(t.temp && (!t.saved || committed)) rmSync(t.temp,{recursive:true,force:true})
  }
  for(const {path,data} of outputs) if(!path) process.stdout.write(data)
}

function outside(path) {
  return path === '..' || path.startsWith('..' + sep) || isAbsolute(path)
}

function reportError(error) {
  if(args.filter(arg=>arg.startsWith('--log-level=')).at(-1)==='--log-level=silent') return
  const messages=error.errors?.length ? error.errors : [{text:error.message}]
  // The build API describes a JavaScript loader map. Show the equivalent
  // command-line flag in diagnostics printed to the terminal.
  for(const message of messages) if(message.text==='The JSX syntax extension is not currently enabled') {
    for(const note of message.notes??[])
      note.text=note.text.replace("loader: { '.js': 'jsx' }","--loader:.js=jsx")
  }
  for(const formatted of formatMessagesSync(messages,{kind:'error',color})) process.stderr.write(formatted)
}

async function main(args, opts) {
  if(args.some(arg=>/^--(?:serve(?:$|=)|servedir=|serve-fallback=)/.test(arg)))
    throw new Error('The "serve" API is not supported when using WebAssembly')
  const entries=[]
  const building=args.some(arg=>!arg.startsWith('-') || arg==='--bundle')
  let watch,delay=0,mangleCache
  let outfile,outdir,metafile,analyze,loader,sourcefile,bundle=false,format,globalName
  for (const arg of args) {
    if (arg === '--version') return console.log(version)
    if (arg === '--help') return console.log('rattlebuild [entry ...] [--bundle] [--watch[=forever]] [--watch-delay=ms] [--color] [--analyze[=verbose]] [--preserve-symlinks] [--splitting] [--entry-names=path] [--chunk-names=path] [--abs-paths=code,log,metafile] [--platform=browser|node|neutral] [--external:package] [--inject:path] [--alias:name=path] [--conditions=list] [--define:key=value] [--drop:debugger|console] [--drop-labels=list] [--sourcemap] [--outdir=path] [--target=es2015] [--keep-names] [--supported:feature=true|false] [--legal-comments=none|inline|eof|linked|external] [--line-limit=n] [--minify] [--minify-syntax] [--minify-whitespace] [--minify-identifiers] [--mangle-props=pattern] [--reserve-props=pattern] [--mangle-quoted] [--mangle-cache=path] [--loader=ts] [--log-level=warning] [--log-override:id=level] [--tsconfig=path] [--tsconfig-raw=json] [--jsx=transform|preserve|automatic] [--format=esm|iife|cjs] [--outfile=path]')
    const minify = /^--minify(?:-(syntax|whitespace|identifiers))?(?:=(true|false))?$/.exec(arg)
    if (minify) {
      const key = minify[1] === 'syntax' ? 'minifySyntax' : minify[1] === 'whitespace' ? 'minifyWhitespace' : minify[1]==='identifiers'?'minifyIdentifiers':'minify'
      opts[key] = minify[2] !== 'false'
    } else if(/^--color(?:=(?:true|false))?$/.test(arg)) color=!arg.endsWith('=false')
    else if(building && /^--watch(?:=(?:true|false|forever))?$/.test(arg)) {
      watch=arg==='--watch=forever'?'forever':!arg.endsWith('=false')
    }
    else if(building && arg.startsWith('--watch-delay=')) {
      delay=Number(arg.slice(14))
      if(!/^\d+$/.test(arg.slice(14)) || delay>2147483647) throw new Error('Invalid watch delay')
    }
    else if(building && arg.startsWith('--mangle-cache=')) mangleCache=resolve(arg.slice(15))
    else if(arg.startsWith('--mangle-props=')) opts.mangleProps=new RegExp(arg.slice(15))
    else if(arg.startsWith('--reserve-props=')) opts.reserveProps=new RegExp(arg.slice(16))
    else if(/^--mangle-quoted(?:=(?:true|false))?$/.test(arg)) opts.mangleQuoted=!arg.endsWith('=false')
    else if (arg==='--bundle'||arg==='--bundle=true') bundle=true
    else if (arg==='--bundle=false') bundle=false
    else if (/^--preserve-symlinks(?:=(?:true|false))?$/.test(arg)) opts.preserveSymlinks=!arg.endsWith('=false')
    else if (arg==='--splitting'||arg==='--splitting=true') opts.splitting=true
    else if (arg==='--splitting=false') opts.splitting=false
    else if (arg.startsWith('--chunk-names=')) opts.chunkNames=arg.slice(14)
    else if (arg.startsWith('--entry-names=')) opts.entryNames=arg.slice(14)
    else if (arg.startsWith('--outdir=')) outdir=resolve(arg.slice(9))
    else if (arg.startsWith('--platform=')) opts.platform=arg.slice(11)
    else if (arg.startsWith('--inject:')) (opts.inject??=[]).push(arg.slice(9))
    else if (arg.startsWith('--external:')) (opts.external??=[]).push(arg.slice(11))
    else if (arg.startsWith('--packages=')) opts.packages=arg.slice(11)
    else if (arg.startsWith('--line-limit=')) {
      const value=arg.slice(13)
      if(!/^\+?\d+$/.test(value) || Number(value)>0x7fffffff)
        throw new Error('Invalid value '+JSON.stringify(value)+' in '+JSON.stringify(arg)+'. The line limit must be a non-negative integer.')
      opts.lineLimit=Number(value)
    }
    else if (arg.startsWith('--charset=')) opts.charset=arg.slice(10)
    else if (arg.startsWith('--main-fields=')) opts.mainFields=arg.slice(14).split(',').filter(Boolean)
    else if (arg.startsWith('--conditions=')) opts.conditions=arg.slice(13).split(',').filter(Boolean)
    else if (arg.startsWith('--resolve-extensions=')) opts.resolveExtensions=arg.slice(21).split(',')
    else if (arg.startsWith('--outbase=')) opts.outbase=arg.slice(10)
    else if (arg.startsWith('--public-path=')) opts.publicPath=arg.slice(14)
    else if (arg.startsWith('--asset-names=')) opts.assetNames=arg.slice(14)
    else if (arg.startsWith('--sourcefile=')) sourcefile=arg.slice(13)
    else if (arg.startsWith('--source-root=')) opts.sourceRoot=arg.slice(14)
    else if (/^--sources-content=(?:true|false)$/.test(arg)) opts.sourcesContent=arg.endsWith('true')
    else if (arg==='--sourcemap') opts.sourcemap=true
    else if (arg.startsWith('--sourcemap=')) opts.sourcemap=arg.slice(12)
    else if (arg.startsWith('--pure:')) (opts.pure??=[]).push(arg.slice(7))
    else if (arg==='--ignore-annotations' || arg==='--ignore-annotations=true') opts.ignoreAnnotations=true
    else if (arg==='--ignore-annotations=false') opts.ignoreAnnotations=false
    else if (arg.startsWith('--drop-labels=')) opts.dropLabels=arg.length===14?[]:arg.slice(14).split(',')
    else if (arg.startsWith('--drop:')) (opts.drop??=[]).push(arg.slice(7))
    else if (/^--(?:define|loader|alias|banner|footer|out-extension):/.test(arg)) {
      const parts=/^--([\w-]+):([^=]*)=([\s\S]*)$/.exec(arg)
      if(!parts) throw new Error('Expected --option:key=value')
      const [,key,name,value]=parts
      const group=key==='out-extension'?'outExtension':key
      ;(opts[group]??=Object.create(null))[name]=value
    }
    else if (arg.startsWith('--legal-comments=')) opts.legalComments = arg.slice(17)
    else if (arg === '--tree-shaking=true' || arg === '--tree-shaking=false') opts.treeShaking = arg.endsWith('true')
    else if (arg.startsWith('--outfile=')) outfile = resolve(arg.slice(10))
    else if (arg.startsWith('--abs-paths=')) opts.absPaths=arg.length===12?[]:arg.slice(12).split(',')
    else if (arg.startsWith('--metafile=')) metafile = resolve(arg.slice(11))
    else if (arg === '--keep-names' || arg === '--keep-names=true') opts.keepNames = true
    else if (arg === '--keep-names=false') opts.keepNames = false
    else if (arg.startsWith('--tsconfig=')) opts.tsconfig = arg.slice(11)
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
    else if (/^--log-level=(warning|silent|error|info|debug|verbose)$/.test(arg)) opts.logLevel=arg.slice(12)
    else if (arg.startsWith('--log-override:')) {
      const match=/^--log-override:([a-z0-9@.-]+)=(silent|verbose|debug|info|warning|error)$/.exec(arg)
      if(!match) throw new Error('Expected --log-override:id=level')
      ;(opts.logOverride??=Object.create(null))[match[1]]=match[2]
    }
    else if (building && (arg==='--analyze' || arg==='--analyze=verbose')) analyze={verbose:arg==='--analyze=verbose'}
    else if (arg.startsWith("'--")) {
      const text='Unexpected single quote character before flag: '+arg
      const note="This typically happens when attempting to use single quotes to quote arguments with a shell that doesn't recognize single quotes. Try using double quote characters to quote arguments instead."
      throw Object.assign(new Error(text),{errors:[{text,notes:[{text:note}]}]})
    }
    else if (arg.startsWith('-')) throw new Error('Invalid '+(building?'build':'transform')+' flag: '+JSON.stringify(arg))
    else entries.push(arg)
  }
  const root = realpathSync(process.cwd())
  const inputs = new Set(),inputIDs = new Set(),spellings = new Map()
  const paths = new Map(),firstNames = new Map()
  const directories = new Set()
  // NODE_PATH supplements local packages without expanding the CLI read root.
  if(process.env.NODE_PATH) opts.nodePaths=process.env.NODE_PATH.split(delimiter)
    .filter(name=>name && !outside(relative(root,resolve(root,name))))
  // Watch the same lookups as the confined input provider, including failed
  // resolution probes. Re-check the target on every poll to catch link swaps.
  const watched=new Map()
  const poll=60
  let emptyUntil
  function stamp(path,dir=false) {
    try {
      const actual=realpathSync(path)
      if(outside(relative(root,actual))) return 'outside'
      if(dir) return JSON.stringify(readDir(path).map(item=>[item.name,item.isDirectory()]).sort())
      const s=statSync(actual,{bigint:true})
      if(s.isDirectory()) return 'directory:'+actual
      return [actual,s.dev,s.ino,s.mtimeNs,s.ctimeNs,s.size].join(':')
    } catch {return null}
  }
  function observe(path,dir=false) {
    if(watch && (!watched.has(path) || dir)) watched.set(path,{dir,start:stamp(path,dir)})
  }
  function changed() {
    for(const [path,{dir,start}] of watched) if(start!==stamp(path,dir)) return path
  }
  // Bound the read itself, even for pipes and files that grow after fstat.
  // One extra byte distinguishes an exact-size input from an oversized one.
  const inputLimit=256*1024
  const buffer=Buffer.allocUnsafe(inputLimit+1)
  function readInput(fd) {
    let size=0
    while(size<=inputLimit) {
      const count=readSync(fd,buffer,size,buffer.length-size,null)
      if(!count) return Buffer.from(buffer.subarray(0,size))
      size+=count
    }
    throw new Error('Input exceeds 256 KiB')
  }
  function readFile(name,cache=false) {
    const path = resolve(root,name)
    if (outside(relative(root,path))) throw new Error('Input escapes working directory')
    observe(path)
    let stat
    try { stat=statSync(path,{throwIfNoEntry:false,bigint:true}) }
    catch(error) {
      if (error.code==='ENOTDIR') return
      throw error
    }
    directories.delete(name)
    if (!stat) return
    if (stat.isDirectory()) {directories.add(name);return}
    const actual=realpathSync(path)
    if (!stat.isFile() || outside(relative(root,actual))) throw new Error('Invalid input path')
    const fd = openSync(actual,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = fstatSync(fd,{bigint:true})
      if (opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error('Input changed during open')
      if (opened.size > inputLimit) throw new Error('Input exceeds 256 KiB')
      if(realpathSync(path)!==actual || realpathSync(actual)!==actual) throw new Error('Input changed during open')
      const checked=statSync(actual,{bigint:true})
      if(checked.dev!==opened.dev || checked.ino!==opened.ino) throw new Error('Input changed during open')
      const bytes=readInput(fd)
      if(!cache) {
        inputs.add(actual)
        const id=opened.dev+':'+opened.ino
        inputIDs.add(id)
        let target=opts.preserveSymlinks?path:actual
        // The native lookup can recover stored case, but never authorizes
        // a read. Match only opened files with the same directory entry.
        // Hard links can share an inode without sharing a module identity.
        try {
          const physical=realpathSync.native(actual)
          if(!outside(relative(root,physical)) && physical.toLowerCase()===actual.toLowerCase()) {
            const entry=lstatSync(path,{bigint:true})
            const plain=entry.isFile() && entry.dev===opened.dev && entry.ino===opened.ino
            const leaf=basename(physical)
            if(plain && leaf!==basename(path) && leaf.toLowerCase()===basename(path).toLowerCase())
              spellings.set(name,leaf)
            if(!opts.preserveSymlinks || plain) {
              // Preserve logical directory links while folding case for
              // ordinary files. Keep the first spelling for printed paths.
              const dir=opts.preserveSymlinks && actual!==path?dirname(path):null
              const key=JSON.stringify([id,physical,dir])
              if(!firstNames.has(key)) firstNames.set(key,target)
              target=firstNames.get(key)
            }
          }
        } catch {} // A missing spelling cannot invalidate a successful read.
        paths.set(name,relative(root,target))
      }
      // Editors may briefly truncate a watched file before writing it.
      // Wait up to four polls before publishing an intentional empty input.
      if(watch && !cache && !bytes.length) {
        emptyUntil=Math.max(emptyUntil,Math.min(Date.now(),Number(opened.ctimeMs))+4*poll)
      }
      return bytes
    } finally { closeSync(fd) }
  }

  // Report only the target associated with the bytes already read.
  if(opts.preserveSymlinks) readFile.caseIdentity=name=>paths.get(name)
  else readFile.realpath=name=>paths.get(name)
  readFile.actualName=name=>spellings.get(name)
  // Only report the kind observed by the preceding lookup. This must
  // not perform a second, unchecked filesystem probe.
  readFile.isDirectory=name=>directories.has(name)
  function readDir(dir) {
    if(outside(relative(root,dir))) throw new Error('Input escapes working directory')
    const stat=lstatSync(dir)
    if(!stat.isDirectory() || outside(relative(root,realpathSync(dir)))) throw new Error('Invalid input path')
    const list=readdirSync(dir,{withFileTypes:true})
    const actual=realpathSync(dir)
    if(outside(relative(root,actual))) throw new Error('Invalid input path')
    const current=statSync(actual)
    if(current.dev!==stat.dev || current.ino!==stat.ino) throw new Error('Input changed during directory read')
    return list
  }
  readFile.readDir=name=>{
    const dir=resolve(root,name)
    if(outside(relative(root,dir))) throw new Error('Input escapes working directory')
    observe(dir,true)
    return readDir(dir)
  }

  if (entries.length>1 && !outdir) throw new Error('Multiple entry points require --outdir')
  if (outfile && outdir) throw new Error('Cannot combine --outfile and --outdir')
  if (metafile && !outfile && !outdir) {
    if (!entries.length && !bundle) throw new Error('Invalid transform flag: '+JSON.stringify(args.find(a=>a.startsWith('--metafile='))))
    throw new Error('Cannot use "metafile" without an output path')
  }
  if (loader && entries.length>1) throw new Error('Use extension loaders with multiple entry points')
  const entryPoints=entries.map(name=>{
    const equals=name.indexOf('=')
    return equals>0?{in:name.slice(equals+1),out:name.slice(0,equals)}:name
  })
  const files=Object.create(null)
  if (loader && entries.length) {
    const input=entryPoints[0].in??entryPoints[0]
    const ext=extname(input)
    opts.loader={...opts.loader,[ext]:loader}
  }
  let stdin
  if(!entries.length) {
    if(watch) throw new Error('Watch mode requires an entry point')
    const contents=readInput(0)
    stdin={contents,loader:loader??'js',sourcefile,resolveDir:root}
  }
  if(opts.sourcemap===true && !outfile && !outdir) opts.sourcemap='inline'
  const controller=new AbortController()
  const {signal}=controller
  async function rebuild() {
    inputs.clear()
    inputIDs.clear()
    spellings.clear()
    firstNames.clear()
    paths.clear()
    directories.clear()
    watched.clear()
    emptyUntil=0
    let before
    if(mangleCache) {
      if(outside(relative(root,mangleCache))) throw new Error('Input escapes working directory')
      before=stamp(mangleCache)
      const data=readFile(mangleCache,true)
      try {opts.mangleCache=data===undefined?{}:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))}
      catch {throw new Error('Invalid mangle cache JSON')}
    }
    const result=await build({...opts,logLevel:undefined,entryPoints,stdin,files,readFile,absWorkingDir:root,write:false,
      bundle,format:format??(opts.splitting?'esm':bundle?(opts.platform==='node'?'cjs':opts.platform==='neutral'?'esm':'iife'):undefined),
      globalName,outfile,outdir,metafile:!!(metafile || analyze)})
    if(emptyUntil>Date.now()) await pause(emptyUntil-Date.now(),undefined,{signal})
    if(signal.aborted || changed()) return
    if(!outfile && !outdir && result.outputFiles.length>1) throw new Error('Multiple outputs require --outfile or --outdir')
    if(opts.logLevel!=='silent' && opts.logLevel!=='error' && result.warnings.length) {
      for(const warning of formatMessagesSync(result.warnings,{kind:'warning',color})) process.stderr.write(warning)
    }
    const outputs=result.outputFiles.map(file=>{
      const path=file.path==='<stdout>'?undefined:file.path
      let data=file.contents
      const key=path?(opts.absPaths?.includes('metafile')?path:relative(root,path).split(sep).join('/')):'<stdout>'
      // Only append the final line break for generated code, never for an asset.
      const generated=!file.isAsset && (!result.metafile || Object.hasOwn(result.metafile.outputs,key))
      if(generated && data.length && data.at(-1)!==10) data=Buffer.concat([data,Buffer.from('\n')])
      if((metafile || analyze) && generated) result.metafile.outputs[key].bytes=data.length
      return {path,data,executable:generated && Object.hasOwn(file,'isExecutable')}
    })
    if(metafile) outputs.push({path:metafile,data:JSON.stringify(result.metafile,null,2)+'\n'})
    if(mangleCache) {
      const data=JSON.stringify(result.mangleCache,null,2)+'\n'
      if(Buffer.byteLength(data)>inputLimit) throw new Error('Mangle cache exceeds 256 KiB')
      outputs.push({path:mangleCache,data,validate(){
        if(before!==stamp(mangleCache)) throw new Error('Mangle cache changed during build')
      }})
    }
    const report=analyze && analyzeMetafileSync(result.metafile,{...analyze,color})
    writeOutputs(outputs,inputs,inputIDs)
    if(report) process.stderr.write(report+'\n')
    // Don't react to the directory entries or cache written by this build.
    for(const [path,item] of watched) {
      if(item.dir || path===mangleCache) item.start=stamp(path,item.dir)
    }
    return true
  }
  if(!watch) return rebuild()

  const stop=()=>controller.abort()
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  if(watch!=='forever') process.stdin.once('end',stop).resume()
  const verbose=!['silent','error','warning'].includes(opts.logLevel)
  let first=true
  try {
    // Serialize builds. A source change during compilation discards that
    // result; a failed build keeps the previous files and can be retried.
    while(!signal.aborted) {
      let finished=true
      try {finished=await rebuild()} catch(error) {
        if(signal.aborted) break
        if(!watched.size) throw error
        reportError(error)
      }
      if(finished && !signal.aborted) {
        if(verbose) process.stderr.write(first?'[watch] build finished, watching for changes...\n':'[watch] build finished\n')
        first=false
      }
      let file
      do {await pause(poll,undefined,{signal})} while(!(file=changed()))
      if(delay) await pause(delay,undefined,{signal})
      if(verbose) process.stderr.write('[watch] build started (change: '+JSON.stringify(relative(root,file))+')\n')
    }
  } catch(error) {
    if(!signal.aborted) throw error
  } finally {
    process.off('SIGINT',stop)
    process.off('SIGTERM',stop)
    if(watch!=='forever') process.stdin.off('end',stop).pause()
  }
}

const args=process.argv.slice(2)
let color=false
main(args,{}).catch(error=>{
  reportError(error)
  process.exitCode=1
})
