import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const script=fileURLToPath(new URL('./upstream-bundles.go',import.meta.url))
const separator='\n================================================================================\n'
const header=`package bundler_tests
import ("testing"; "github.com/evanw/esbuild/internal/config")
`
const fixture=`files:map[string]string{"/app/a.js":"print(123)"},entryPaths:[]string{"./a.js"},absWorkingDir:"/app",
options:config.Options{Mode:config.ModeBundle,AbsOutputFile:"/out.js"}`
const call=(args=fixture)=>'sample.expectBundled(t,bundled{'+args+'})'
const declaration='var sample=suite{name:"css"}\n'
const fn=(name,stmt)=>'func Test'+name+'(t *testing.T){'+stmt+'}\n'

function suite(t) {
  const root=mkdtempSync(join(tmpdir(),'bundles-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'internal','bundler_tests')
  const snaps=join(dir,'snapshots')
  mkdirSync(snaps,{recursive:true})
  const snapshot=join(snaps,'snapshots_css.txt')
  const file=join(dir,'bundler_default_test.go')
  const write=(go,text)=>{writeFileSync(file,header+go);writeFileSync(snapshot,text)}
  const read=()=>JSON.parse(execFileSync('go',['run',script,root],{maxBuffer:2*1024*1024}))
  const fail=pattern=>{
    const result=spawnSync('go',['run',script,root],{encoding:'utf8'})
    assert.notEqual(result.status,0)
    assert.equal(result.stdout,'')
    assert.match(result.stderr,pattern)
  }
  return {root,dir,file,snapshot,write,read,fail}
}

test('use the declared suite, preserve the Go values and compare complete snapshots verbatim', t=>{
  const {dir,write,read,snapshot}=suite(t)
  writeFileSync(join(dir,'bundler_css_test.go'),header+declaration)
  const args=String.raw`files:map[string]string{"/app/a.css":"body { color: red }\n","/app/note.txt":"a\x00b"},
    entryPaths:[]string{"./a.css","/app/note.txt"},absWorkingDir:"/app",
    options:config.Options{Mode:config.ModeBundle,OutputFormat:config.FormatESModule,
    AbsOutputDir:"/out/",MinifySyntax:false,TreeShaking:true,
    ExtensionOrder:[]string{".css",".txt"},
    ExtensionToLoader:map[string]config.Loader{".css":config.LoaderCSS,".txt":config.LoaderText}}`
  const original='TestExample\r\n---------- /out/a.css ----------\r\na{} \r\n\r\n---------- /out/note.txt ----------\r\nabc\r\n'+
    separator.replaceAll('\n','\r\n')+'TestUnix\r\n---------- /out.js ----------\r\n'
  write(fn('Example',call(args))+fn('Unix',call().replace('expectBundled','expectBundledUnix')),original)
  const result=read()
  assert.equal(result.Snapshots,2)
  assert.deepEqual(result.Pending,[])
  assert.equal(result.Checks.length,2)
  assert.deepEqual(result.Checks[0],{
    ID:'internal/bundler_tests/bundler_default_test.go/TestExample',Name:'TestExample',Suite:'css',
    Helper:'expectBundled',Files:{'/app/a.css':'body { color: red }\n','/app/note.txt':'a\x00b'},
    EntryPaths:['./a.css','/app/note.txt'],AbsWorkingDir:'/app',
    Options:{Mode:'config.ModeBundle',OutputFormat:'config.FormatESModule',AbsOutputDir:'/out/',
      MinifySyntax:false,TreeShaking:true,ExtensionOrder:['.css','.txt'],
      ExtensionToLoader:{'.css':'config.LoaderCSS','.txt':'config.LoaderText'}},
    Expected:'---------- /out/a.css ----------\na{} \n\n---------- /out/note.txt ----------\nabc\n',
    ExpectedScanLog:'',ExpectedCompileLog:'',
  })
  assert.equal(result.Checks[1].Helper,'expectBundledUnix')
  assert.equal(result.Checks[1].Expected,'---------- /out.js ----------\n')
  assert.equal(readFileSync(snapshot,'utf8'),original)
})

test('do not execute code, infer missing snapshots or discard unsupported options and assertions',t=>{
  const {write,read}=suite(t)
  const variants={
    Unknown:call(fixture.replace('Mode:','UnknownOption:true,Mode:')),
    Enum:call(fixture.replace('config.ModeBundle','other.ModeBundle')),
    Mode:call(fixture.replace('config.ModeBundle','config.FormatESModule')),
    Mutate:'args:=bundled{'+fixture+'};args.files["/app/a.js"]="changed";sample.expectBundled(t,args)',
    Multiple:call()+';'+call(),
    Branch:'if false {'+call()+'}',
    Dynamic:call(fixture.replace('"print(123)"','dangerous()')),
    Partial:call(fixture.replace('"print(123)"','"text"+dangerous()')),
    WrongSuite:call().replace('sample.','other.'),
    Shadow:'sample:=another;'+call(),
    Windows:call().replace('expectBundled','expectBundledWindows'),
    Assert:call()+';panic("not a snapshot-only test")',
    Missing:call(),
    Scan:call(fixture+',expectedScanLog:"error"'),
    Compile:call(fixture+',expectedCompileLog:"warning"'),
    Duplicate:call(fixture.replace('"/app/a.js":','"/app/a.js":"two","/app/a.js":')),
    WrongDir:call(fixture.replace('absWorkingDir:"/app"','absWorkingDir:findDir()')),
    Unexpected:call(fixture+',extra:true'),
  }
  const names=Object.keys(variants)
  write(declaration+Object.entries(variants).map(([k,v])=>fn(k,v)).join(''),
    names.filter(k=>k!=='Missing').map(k=>'Test'+k+'\nexpected').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks,[])
  assert.deepEqual(Pending.map(x=>x.ID),names.map(k=>'internal/bundler_tests/bundler_default_test.go/Test'+k))
  for(const row of Pending) assert.ok(row.Reason)
})

test('reject duplicate snapshots, repeated names and invalid snapshot names before writing JSON', t=>{
  const {write,fail}=suite(t)
  const source=declaration+fn('One',call())
  write(source,'TestOne\nfirst'+separator+'TestOne\nsecond')
  fail(/duplicate snapshot/i)
  write(source+fn('One',call()),'TestOne\ncontent')
  fail(/duplicate test/i)
  write(source,Buffer.from([84,101,115,116,79,110,101,255,10]))
  fail(/UTF-8/i)
})

test('a snapshot symlink cannot redirect reads beyond the fixture directory',{skip:process.platform==='win32'},t=>{
  const {write,root,snapshot,fail}=suite(t)
  write(declaration+fn('One',call()),'')
  rmSync(snapshot)
  const other=join(root,'other.txt')
  writeFileSync(other,'TestOne\nunrelated')
  symlinkSync(other,snapshot)
  fail(/regular file|symlink/i)
})

test('Go string concatenation preserves template delimiters, binary bytes, empty values and maps', t=>{
  const {write,read}=suite(t)
  const args=String.raw`files:map[string]string{
    "/app/logo.png":"\x89PNG\r\n\x1a\n",
    "/app/a.js":"const x=" + ("\x60" + "template\x60"),
    "/app/text":"\xc3"+"\xa9",
    "/app/empty":"",
  },entryPaths:[]string{"/app/a.js"},options:config.Options{
    ExtensionToLoader:map[string]config.Loader{}, ExtensionOrder:[]string{},
  }`
  write(declaration+fn('Bytes',call(args))+fn('Empty',call()),
    Buffer.concat([Buffer.from('TestBytes\n'),Buffer.from([255,0]),Buffer.from(separator+'TestEmpty')]))
  const {Checks,Pending}=read()
  assert.deepEqual(Pending,[])
  assert.equal(Checks.length,2)
  assert.deepEqual(Checks[0].Files,{
    '/app/logo.png':{Base64:'iVBORw0KGgo='},
    '/app/a.js':'const x=`template`',
    '/app/text':'é',
    '/app/empty':'',
  })
  assert.deepEqual(Checks[0].Options,{ExtensionToLoader:{},ExtensionOrder:[]})
  assert.deepEqual(Checks[0].Expected,{Base64:'/wA='})
  assert.equal(Checks[1].Expected,'')
  assert.equal(Checks[1].AbsWorkingDir,'/app')
})

test('unknown import bindings, package-level mutation and shadowed booleans stay pending', t=>{
  const {file,write,read}=suite(t)
  const text=declaration+fn('One',call(fixture.replace('Mode:','MinifySyntax:true,Mode:')))
  write(text,'TestOne\nexpected')
  for(const source of [
    header+text+'func init(){sample.name="another"}\n',
    header+text+'var true=false\n',
    header.replace('github.com/evanw/esbuild/internal/config','example.invalid/config')+text,
    header.replace('import (','import (. "example.invalid/shadow";')+text,
  ]) {
    writeFileSync(file,source)
    const {Checks,Pending}=read()
    assert.deepEqual(Checks,[])
    assert.equal(Pending.length,1)
  }
})

test('literal build options and internal external matchers preserve phase, order and empty values',t=>{
  const {write,read}=suite(t)
  const args=fixture.replace('Mode:',`MainFields:[]string{}, Conditions:[]string{"one","two"}, CodeSplitting:true,
    ExternalPackages:true, InjectPaths:[]string{"/shim.js"}, KeepNames:false,
    TSConfigPath:"/other.json", GlobalName:[]string{"lib","version"},
    ExternalSettings:config.ExternalSettings{
      PreResolve:config.ExternalMatchers{Exact:map[string]bool{"lib":true},
        Patterns:[]config.WildcardPattern{{Prefix:"@scope/",Suffix:".js"},{}}},
      PostResolve:config.ExternalMatchers{Exact:map[string]bool{"/src/x.js":true}},
    }, Mode:`)
  write(declaration+fn('Options',call(args)),'TestOptions\nbody')
  const {Checks,Pending}=read()
  assert.deepEqual(Pending,[])
  assert.deepEqual(Checks[0].Options,{
    Mode:'config.ModeBundle',AbsOutputFile:'/out.js',MainFields:[],Conditions:['one','two'],CodeSplitting:true,
    ExternalPackages:true,InjectPaths:['/shim.js'],KeepNames:false,TSConfigPath:'/other.json',GlobalName:['lib','version'],
    ExternalSettings:{PreResolve:{Exact:['lib'],Patterns:[{Prefix:'@scope/',Suffix:'.js'},{}]},
      PostResolve:{Exact:['/src/x.js']}},
  })
  const invalid=['PreResolve:other.Matcher','Exact:map[string]bool{"lib":value()}','Suffix:unknown',
    'Prefix:"*",Prefix:"second"','PreResolve:config.ExternalMatchers{Ignored:true},PreResolve:config.ExternalMatchers',
    'Unknown:config.ExternalMatchers']
  const replacements=['PreResolve:config.ExternalMatchers','Exact:map[string]bool{"lib":true}','Suffix:".js"',
    'Prefix:"@scope/"','PreResolve:config.ExternalMatchers','PreResolve:config.ExternalMatchers']
  for(const [i,value] of invalid.entries()){
    write(declaration+fn('Options',call(args.replace(replacements[i],value))),'TestOptions\nbody')
    assert.equal(read().Pending.length,1)
  }
})

test('target helpers and feature masks require exact static declarations and verified imports',t=>{
  const {dir,write,read}=suite(t)
  const helper=join(dir,'bundler_test.go')
  const features='import "github.com/evanw/esbuild/internal/compat"\n'
  const es=header+features+`func es(version int) compat.JSFeature {
	return compat.UnsupportedJSFeatures(map[compat.Engine]compat.Semver{
		compat.ES: {Parts: []int{version}},
	})
}
`
  writeFileSync(helper,es)
  const masks=['es(2019)','compat.ClassField | (compat.ImportMeta | compat.Arrow)',
    'es(version)','es(2019, 2020)','es(versions...)','compat.ClassField | other.Arrow','compat.Arrow & compat.ClassField',
    'compat.Unknown','compat.Arrow | getFlags()','es(9999)']
  const source=declaration+masks.map((mask,i)=>fn('Mode'+i,call(fixture.replace('Mode:',
    'UnsupportedJSFeatures:'+mask+',Mode:')))).join('')
  const snaps=masks.map((_,i)=>'TestMode'+i+'\nexpected').join(separator)
  write(features+source,snaps)
  assert.deepEqual(read().Checks.map(c=>c.Options.UnsupportedJSFeatures),['es2019',['class-field','import-meta','arrow']])
  writeFileSync(helper,es.replace('[]int{version}','[]int{5}'))
  assert.deepEqual(read().Checks.map(c=>c.Name),['TestMode1'])
  write(features.replace('github.com/evanw/esbuild','example.invalid')+source,snaps)
  assert.equal(read().Checks.length,0)
})

test('read the scan and link assertions without inventing snapshots for fatal errors', t=>{
  const {write,read}=suite(t)
  const scan=String.raw`src/a.js: WARNING: scan\nNOTE: reason\n`
  const fatal=String.raw`src/a.js: ERROR: failure\n`
  const warn=String.raw`src/a.js: WARNING: link\n`
  const row=(name,a,b)=>fn(name,call(fixture+',expectedScanLog:"'+a+'",expectedCompileLog:"'+b+'"'))
  write(declaration+row('Scan',fatal,'')+row('Link',scan,fatal)+row('Both',scan,warn)+
    row('Missing',scan,'')+row('Unreachable',fatal,warn)+row('Stale',fatal,'')+
    row('Unknown','NOTE: stray\\n','')+row('Truncated','WARNING: truncated',''),
    'TestBoth\noutput\n'+separator+'TestStale\nstale\n')
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(c=>[c.Name,c.ExpectedScanLog,c.ExpectedCompileLog,c.Expected]),[
    ['TestScan','src/a.js: ERROR: failure\n','',null],
    ['TestLink','src/a.js: WARNING: scan\nNOTE: reason\n','src/a.js: ERROR: failure\n',null],
    ['TestBoth','src/a.js: WARNING: scan\nNOTE: reason\n','src/a.js: WARNING: link\n','output\n'],
  ])
  assert.deepEqual(Pending.map(x=>x.ID.split('/').pop()),
    ['TestMissing','TestUnreachable','TestStale','TestUnknown','TestTruncated'])
})

test('CSS flags are a literal union of pinned CSS enum values, separate from JS flags',t=>{
  const {write,read}=suite(t)
  const compat='import "github.com/evanw/esbuild/internal/compat"\n'
  const fields=[
    'UnsupportedCSSFeatures:compat.Nesting | (compat.IsPseudoClass | compat.Modern_RGB_HSL),OriginalTargetEnv:"engine-12"',
    'UnsupportedJSFeatures:compat.Arrow,UnsupportedCSSFeatures:compat.HWB | compat.HexRGBA',
    'UnsupportedCSSFeatures:compat.Arrow',
    'UnsupportedJSFeatures:compat.Nesting',
    'UnsupportedCSSFeatures:compat.UndefinedFeature',
    'UnsupportedCSSFeatures:compat.Nesting & compat.InlineStyle',
    'UnsupportedCSSFeatures:compat.Nesting | other.HexRGBA',
    'UnsupportedCSSFeatures:compat.Nesting | loadMask()',
    'UnsupportedCSSFeatures:^compat.CSSFeature(0)',
    'OriginalTargetEnv:"label"',
    'UnsupportedCSSFeatures:compat.Nesting,OriginalTargetEnv:buildLabel()',
    'UnsupportedCSSFeatures:compat.Nesting,OriginalTargetEnv:"line\\nbreak"',
  ]
  const source=declaration+fields.map((text,i)=>fn('CSS'+i,call(fixture.replace('Mode:',text+',Mode:')))).join('')
  const snapshots=fields.map((_,i)=>'TestCSS'+i+'\noutput').join(separator)
  write(compat+source,snapshots)
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(c=>[c.Name,c.Options.UnsupportedCSSFeatures,c.Options.OriginalTargetEnv,c.Options.UnsupportedJSFeatures]),[
    ['TestCSS0',['nesting','is-pseudo-class','modern-rgb-hsl'],'engine-12',undefined],
    ['TestCSS1',['hwb','hex-rgba'],undefined,['arrow']],
  ])
  assert.equal(Pending.length,fields.length-2)
  write(compat.replace('github.com/evanw/esbuild','example.invalid')+source,snapshots)
  assert.equal(read().Checks.length,0)
})

test('read literal JSX members, field semantics and output settings without evaluating Go expressions',t=>{
  const {write,read}=suite(t)
  const options=[
    'JSX:config.JSXOptions{AutomaticRuntime:true,Development:true,SideEffects:false}',
    'JSX:config.JSXOptions{Factory:config.DefineExpr{Parts:[]string{"lib","h"}},Fragment:config.DefineExpr{Parts:[]string{"frag"}}}',
    'TS:config.TSOptions{Config:config.TSConfig{UseDefineForClassFields:config.False}}',
    'IgnoreDCEAnnotations:true,JSBanner:"// hello",OutputExtensionJS:".mjs",AbsNodePaths:[]string{"/packages"}',
    'JSX:config.JSXOptions{Preserve:true}',
    'JSX:config.Other{Preserve:true}',
    'JSX:config.JSXOptions{Development:compute()}',
    'JSX:config.JSXOptions{Preserve:true,AutomaticRuntime:true}',
    'JSX:config.JSXOptions{Factory:config.DefineExpr{Constant:compute()}}',
    'JSX:config.JSXOptions{Factory:config.DefineExpr{Parts:[]string{"call()"}}}',
    'JSX:config.JSXOptions{Factory:config.DefineExpr{Parts:[]string{"f"},Parts:[]string{"g"}}}',
    'JSX:config.JSXOptions{Parse:true}',
    'TS:config.TSOptions{Config:config.TSConfig{UseDefineForClassFields:other.True}}',
    'TS:config.TSOptions{Config:config.TSConfig{UseDefineForClassFields:config.True,Other:true}}',
    'OutputExtensionJS:"../dir"',
    'AbsNodePaths:[]string{"relative"}',
    'IgnoreDCEAnnotations:exec()',
  ]
  write(declaration+options.map((v,i)=>fn('Settings'+i,call(fixture.replace('Mode:',v+',Mode:')))).join(''),
    options.map((_,i)=>'TestSettings'+i+'\ncontents').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(x=>x.Name),['TestSettings0','TestSettings1','TestSettings2','TestSettings3','TestSettings4'])
  assert.deepEqual(Checks[0].Options.JSX,{AutomaticRuntime:true,Development:true,SideEffects:false})
  assert.deepEqual(Checks[1].Options.JSX,{Factory:['lib','h'],Fragment:['frag']})
  assert.deepEqual(Checks[2].Options.TS,{UseDefineForClassFields:false})
  assert.deepEqual(Checks[3].Options,{Mode:'config.ModeBundle',AbsOutputFile:'/out.js',
    IgnoreDCEAnnotations:true,JSBanner:'// hello',OutputExtensionJS:'.mjs',AbsNodePaths:['/packages']})
  assert.deepEqual(Checks[4].Options.JSX,{Preserve:true})
  assert.equal(Pending.length,12)
})

test('property filters come only from literal calls on the standard regexp package',t=>{
  const {dir,write,read,snapshot}=suite(t)
  const regexp='import "regexp"\n'
  const option=(name,fields)=>fn(name,call(fixture.replace('Mode:',fields+',Mode:')))
  const filters=option('Filters','MangleProps:regexp.MustCompile("_$"),ReserveProps:regexp.MustCompile("^_.*_$"),MangleQuoted:false')
  const go=declaration+filters+option('Quoted','MangleProps:regexp.MustCompile("_"),MangleQuoted:true')+
    option('Prefix','MangleProps:regexp.MustCompile("^" + "_")')+option('Dot','MangleProps:regexp.MustCompile(".")')+
    option('Literal','MangleProps:regexp.MustCompile(`x`)')
  const text='TestFilters\nout\n'+separator+'TestQuoted\nQ\n'+separator+'TestPrefix\nP\n'+separator+'TestDot\nD\n'+separator+'TestLiteral\nX\n'
  write(regexp+go,text)
  const {Checks,Pending}=read()
  assert.deepEqual(Pending,[])
  assert.deepEqual(Checks.map(c=>[c.Name,c.Options.MangleProps,c.Options.ReserveProps,c.Options.MangleQuoted,c.Expected]),[
    ['TestFilters','_$','^_.*_$',false,'out\n'],['TestQuoted','_',undefined,true,'Q\n'],
    ['TestPrefix','^_',undefined,undefined,'P\n'],['TestDot','.',undefined,undefined,'D\n'],
    ['TestLiteral','x',undefined,undefined,'X\n'],
  ])
  assert.equal(readFileSync(snapshot,'utf8'),text)
  for(const imports of ['', 'import "example.invalid/regexp"\n', 'import regexp "example.invalid/other"\n',
    'import r "regexp"\n', 'import "regexp"\nimport "regexp"\n',
    'import "regexp"\nimport "example.invalid/regexp"\n', 'import . "regexp"\n']) {
    write(imports+declaration+filters,'TestFilters\nout\n')
    assert.equal(read().Checks.length,0,imports)
  }
  write(regexp+declaration+filters,'TestFilters\nout\n')
  writeFileSync(join(dir,'shadow_test.go'),'package bundler_tests\nvar regexp = substitute\n')
  assert.equal(read().Checks.length,0)
})

test('computed property filters, arbitrary regexes and non-boolean quoting stay pending',t=>{
  const {write,read}=suite(t)
  const target='MangleProps:regexp.MustCompile("_"),'
  const fields=[
    'MangleProps:regexp.MustCompile("(a+)+$")','MangleProps:regexp.MustCompile(".*")',
    'MangleProps:regexp.MustCompile("x" + suffix)','MangleProps:regexp.MustCompile(load())',
    'MangleProps:other.MustCompile("_")','MangleProps:magic().MustCompile("_")',
    'MangleProps:regexp.MustCompilePOSIX("_")','MangleProps:regexp.Compile("_")',
    'MangleProps:regexp.MustCompile("_"...)','MangleProps:regexp.MustCompile("_","x")',
    'MangleProps:regexp.MustCompile()','MangleProps:regexp.MustCompile("\\xff")',
    'MangleProps:regexp.MustCompile(string(readFile()))','MangleProps:"_"',
    target+'ReserveProps:regexp.MustCompile("(?i)x")',target+'MangleQuoted:"true"',
    target+'MangleQuoted:getFlag()',target+'MangleProps:regexp.MustCompile("x")'
  ]
  write('import "regexp"\n'+declaration+fields.map((v,i)=>fn('Bad'+i,
    call(fixture.replace('Mode:',v+',Mode:')))).join(''),fields.map((_,i)=>'TestBad'+i+'\noutput').join(separator))
  const report=read()
  assert.deepEqual(report.Checks,[])
  assert.equal(report.Pending.length,fields.length)
})

test('literal legal comment modes require the matching config enum',t=>{
  const {write,read}=suite(t)
  const item=mode=>call(fixture.replace('Mode:config.ModeBundle','Mode:config.ModeBundle,LegalComments:'+mode))
  write(declaration+fn('Legal',item('config.LegalCommentsLinkedWithComment'))+
    fn('Unknown',item('config.LegalCommentsOther'))+fn('Foreign',item('other.LegalCommentsInline')),
    'TestLegal\n---------- /out.js ----------\n')
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(x=>x.Options.LegalComments),['config.LegalCommentsLinkedWithComment'])
  assert.equal(Pending.length,2)
})

test('literal output options and diagnostic target names agree with the pinned configuration',t=>{
  const {write,read}=suite(t)
  const row=(name,opt)=>fn(name,call(fixture.replace('AbsOutputFile:"/out.js"',opt)))
  write(declaration+row('Stdout','WriteToStdout:true')+
    row('Source','SourceMap:config.SourceMapExternalWithoutComment,NeedsMetafile:true')+
    row('Next','OriginalTargetEnv:"esnext"')+row('Unknown','SourceMap:other.SourceMapLinkedWithComment')+
    row('Variable','NeedsMetafile:readFlag()')+row('Conflict','WriteToStdout:true,AbsOutputFile:"/out.js"')+
    row('Target','OriginalTargetEnv:"es5"'),
    ['Stdout','Source','Next','Unknown','Variable','Conflict','Target'].map(k=>'Test'+k+'\nfile').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(x=>x.Name),['TestStdout','TestSource','TestNext'])
  assert.equal(Checks[1].Options.SourceMap,'config.SourceMapExternalWithoutComment')
  assert.equal(Checks[1].Options.NeedsMetafile,true)
  assert.equal(Pending.length,4)
})

test('resolve address-of references to one local processed define table without executing Go',t=>{
  const {dir,write,read}=suite(t)
  const packages='import ("github.com/evanw/esbuild/internal/js_ast"; "github.com/evanw/esbuild/internal/helpers")\n'
  const statement=String.raw`settings := config.ProcessDefines([]config.DefineData{
    {KeyParts:[]string{"this","number"},DefineExpr:&config.DefineExpr{Constant:&js_ast.ENumber{Value:17}}},
    {DefineExpr:&config.DefineExpr{Parts:[]string{"newRoot","alias"}},KeyParts:[]string{"old"}},
    {KeyParts:[]string{"import","meta","site"},DefineExpr:&config.DefineExpr{
      Constant:&js_ast.EString{Value:helpers.StringToUTF16("snow\n" + "\U0001F30D")}}},
    {KeyParts:[]string{"empty"},DefineExpr:&config.DefineExpr{Constant:js_ast.ENullShared}},
    {KeyParts:[]string{"clean","call"},Flags:config.CallCanBeUnwrappedIfUnused},
  });`
  const text=declaration+fn('Paths',statement+call(fixture.replace('Mode:','Defines:&settings,Mode:')))
  const output='TestPaths\noriginal bytes \n'
  write(packages+text,output)
  const {Checks,Pending}=read()
  assert.deepEqual(Pending,[])
  assert.equal(Checks.length,1)
  assert.deepEqual(Checks[0].Options.Defines,[
    {KeyParts:['this','number'],Constant:17},
    {KeyParts:['old'],Parts:['newRoot','alias']},
    {KeyParts:['import','meta','site'],Constant:'snow\n🌍'},
    {KeyParts:['empty'],Constant:null},
    {KeyParts:['clean','call'],Pure:true},
  ])
  assert.equal(Checks[0].Expected,'original bytes \n')
  for(const p of ['',packages.replace('internal/js_ast','other/js_ast'),
    packages.replace('internal/helpers','other/helpers'),packages+'import "example.invalid/js_ast"\n']) {
    write(p+text,output)
    assert.equal(read().Checks.length,0)
  }
  write(packages+text,output)
  writeFileSync(join(dir,'shadow_test.go'),'package bundler_tests\nvar helpers=other\n')
  assert.equal(read().Checks.length,0)
})

test('reject unrelated locals, mutations, ambiguous declarations and computed values in define tables',t=>{
  const {write,read}=suite(t)
  const prefix='import ("github.com/evanw/esbuild/internal/js_ast";"github.com/evanw/esbuild/internal/helpers")\n'
  const expr='{KeyParts:[]string{"x"},DefineExpr:&config.DefineExpr{Constant:&js_ast.ENumber{Value:2}}}'
  const local='cfg:=config.ProcessDefines([]config.DefineData{'+expr+'});'
  const use=call(fixture.replace('Mode:','Defines:&cfg,Mode:'))
  const valid=local+use
  const bad=[local+call(),use,local+use.replace('&cfg','&other'),local+use.replace('&cfg','cfg'),
    local+'cfg=other;'+use,local+'update(&cfg);'+use,local+'if ok{'+use+'}',local+use+';panic("stop")',
    valid.replace(':=','='),valid.replace('cfg:=','cfg,extra:='),valid.replace('config.ProcessDefines','other.ProcessDefines'),
    valid.replace('DefineData','Other'),valid.replace('});','},sideEffect());'),valid.replace('});','}...);'),
    valid.replace('[]config','[1]config'),valid.replace('[]string','[]other'),valid.replace('"x"','name()'),
    valid.replace('"x"','"x.y"'),valid.replace('KeyParts:','KeyParts:[]string{"x"},KeyParts:'),
    valid.replace('DefineExpr:','Flags:config.CallCanBeUnwrappedIfUnused,DefineExpr:'),
    valid.replace(expr,expr+','+expr),valid.replace('js_ast.ENumber','other.ENumber'),valid.replace('Value:2','Value:read()'),
    valid.replace('Value:2','Value:010'),valid.replace('Value:2','Value:12345678901234567890'),
    valid.replace('&js_ast.ENumber{Value:2}','&js_ast.EString{Value:helpers.StringToUTF16(read())}'),
    valid.replace('&js_ast.ENumber{Value:2}','&js_ast.EString{Value:other.StringToUTF16("x")}'),
    valid.replace('Constant:&js_ast.ENumber{Value:2}','Parts:[]string{"f()"}'),
    valid.replace('Constant:&js_ast.ENumber{Value:2}','InjectedDefineIndex:index'),
    ...['config','sample','t','string','js_ast','true','bundled','_'].map(s=>valid.replaceAll('cfg',s))]
  write(prefix+declaration+bad.map((stmt,i)=>fn('Invalid'+i,stmt)).join(''),
    bad.map((_,i)=>'TestInvalid'+i+'\nexpected').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks,[])
  assert.equal(Pending.length,bad.length)
})

test('DropLabels accepts a literal string slice and rejects unrepresentable label names',t=>{
  const {write,read}=suite(t)
  const list=['[]string{"DE" + "BUG","展示"}','[]string{}','[]string{dynamic()}','[]string{"a,b"}',
    '[]string{"a\\x00b"}','[]other{"DEBUG"}','[1]string{"DEBUG"}']
  const cases=list.map((v,i)=>fn('Label'+i,call(fixture.replace('Mode:','DropLabels:'+v+',Mode:'))))
  write(declaration+cases.join(''),cases.map((_,i)=>'TestLabel'+i+'\nresult').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(x=>x.Options.DropLabels),[['DEBUG','展示'],[]])
  assert.equal(Pending.length,5)
})

test('read static fixture expressions without running Go or mutating shared inputs',t=>{
  const {file,snapshot,read}=suite(t)
  const unit=body=>call('files:map[string]string{"/x.js":'+body+'},entryPaths:[]string{"/x.js"}')
  const samples={
    Repeat:unit('"prefix" + strings.Repeat("🙂", 2)'),
    Local:'a:="first"; b:="second";'+unit('a + " " + b'),
    Notes:'note:="NOTE: check here";'+call(fixture+',expectedScanLog:"ERROR: failed\\n"+note+"\\n"'),
    Shared:call('files:table,entryPaths:points'),
    Unix:call().replace('expectBundled','expectBundledUnix')+';'+call().replace('expectBundled','expectBundledWindows'),
    Stdin:call('files:map[string]string{},options:config.Options{Mode:config.ModeBundle,Stdin:&config.StdinInfo{Contents:"a()",AbsResolveDir:"/app"}}'),
  }
  const rejected={
    AcrossFiles:call('files:map[string]string{"/x.js":strings.Repeat("x",600000),"/y.js":strings.Repeat("y",600000)},entryPaths:[]string{"/x.js"}'),
    Over:unit('strings.Repeat("more", 1<<30)'),
    Large:unit('strings.Repeat("long", 1000000000)'),
    Shadow:'strings:="shadow";'+unit('strings.Repeat("x", 3)'),
    Unused:'value:="unused";'+unit('"text"'),
    Effect:'x:="safe";run();'+unit('x'),
    Assignment:'x:="safe";x="changed";'+unit('x'),
    Mutation:call('files:unsafeTable,entryPaths:points'),
    Escapes:call('files:table,entryPaths:escaped'),
    InvalidInput:call('files:map[string]string{},options:config.Options{Stdin:&config.StdinInfo{Contents:"ok",AbsResolveDir:"relative"}}'),
    ExtraInput:call('files:map[string]string{},options:config.Options{Stdin:&config.StdinInfo{Contents:"ok",AbsResolveDir:"/app",Loader:config.LoaderJSON}}'),
    WrongOrder:call()+';'+call().replace('expectBundled','expectBundledWindows'),
    Extra:call().replace('expectBundled','expectBundledUnix')+';'+call().replace('expectBundled','expectBundledWindows')+';panic("bad")',
  }
  const table='var table=map[string]string{"/f.js":"f()"}\nvar points=[]string{"/f.js"}\nvar unsafeTable=map[string]string{"/f.js":"before"}\nvar escaped=[]string{"/f.js"}\nfunc init(){unsafeTable["/f.js"]="after"; use(escaped)}\n'
  const functions=Object.entries({...samples,...rejected}).map(([name,body])=>fn(name,body)).join('')
  writeFileSync(file,header+'import "strings"\n'+declaration+table+functions)
  writeFileSync(snapshot,Object.keys({...samples,...rejected}).filter(k=>k!=='Notes').map(name=>'Test'+name+'\nexpected\n').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(x=>x.Name),Object.keys(samples).map(x=>'Test'+x))
  assert.deepEqual(Pending.map(x=>x.ID.split('/').at(-1)),Object.keys(rejected).map(x=>'Test'+x))
  const [repeat,local,notes,shared,unix,stdin]=Checks
  assert.equal(repeat.Files['/x.js'],'prefix🙂🙂')
  assert.equal(local.Files['/x.js'],'first second')
  assert.equal(notes.ExpectedScanLog,'ERROR: failed\nNOTE: check here\n')
  assert.deepEqual(shared.Files,{'/f.js':'f()'})
  assert.deepEqual(shared.EntryPaths,['/f.js'])
  assert.equal(unix.Helper,'expectBundledUnix')
  assert.deepEqual(stdin.Options.Stdin,{AbsResolveDir:'/app',Contents:'a()'})
  assert.deepEqual(stdin.EntryPaths,[])
})

test('recognize only a static file prefix replacement and never run plugin callbacks',t=>{
  const {file,read,snapshot}=suite(t)
  const plugin='[]config.Plugin{{OnResolve:[]config.OnResolve{{Filter:regexp.MustCompile("^@src/"),Callback:func(a config.OnResolveArgs) config.OnResolveResult { return config.OnResolveResult{Path:logger.Path{Text:strings.Replace(a.Path,"@src/","/dir/",1),Namespace:"file"}} }}}}}'
  const invalid=[
    plugin.replace('^@src/','^@.*/'),plugin.replace('^@src/','@src/'),
    plugin.replace('/dir/','/dir/../'),plugin.replace('/dir/','https://invalid.example/'),
    plugin.replace('"file"','"virtual"'),plugin.replace('return','panic("bad"); return'),
    plugin.replace('1)','2)'),plugin.replace('a.Path','other.Path'),
    plugin.replace('a.Path','a.Importer'),plugin.replace('Replace','ReplaceAll'),
    plugin.replace('a config.','strings config.').replace('a.Path','strings.Path'),
    plugin.replace('a config.','logger config.').replace('a.Path','logger.Path'),
    plugin.replace('Path:logger','External:true,Path:logger'),
    plugin.replace('"@src/"','"@other/"'),plugin.replace('OnResolve:','Name:"x",OnResolve:'),
  ]
  const contents=[plugin,...invalid].map((p,i)=>fn('Rule'+i,call(fixture.replace('Mode:', 'Plugins:'+p+',Mode:')))).join('')
  const all=header+'import ("regexp";"strings";"github.com/evanw/esbuild/internal/logger")\n'+declaration+contents
  writeFileSync(file,all)
  writeFileSync(snapshot,[plugin,...invalid].map((_,i)=>'TestRule'+i+'\nexpected\n').join(separator))
  const {Checks,Pending}=read()
  assert.deepEqual(Checks.map(c=>c.Name),['TestRule0'])
  assert.deepEqual(Checks[0].Options.Plugins,{prefix:'@src/',replacement:'/dir/'})
  assert.equal(Pending.length,invalid.length)
  writeFileSync(file,all.replace('github.com/evanw/esbuild/internal/logger','other/logger'))
  assert.equal(read().Checks.length,0)
})

test('an unrelated helper can mutate a shared map even with the same method name',t=>{
  const {write,read}=suite(t)
  write(declaration+'var inputs=map[string]string{"/f.js":"before"}\n'+
    'func other(t *testing.T){fake.expectBundled(t,bundled{files:inputs})}\n'+
    fn('Shared',call('files:inputs,entryPaths:[]string{"/f.js"}')),'TestShared\nexpected\n')
  assert.equal(read().Checks.length,0)
})
