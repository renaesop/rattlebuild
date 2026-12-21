import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

test('Go fixture expansion preserves literals, iteration order per call site, warnings and unresolved call sites',t=>{
  const root=mkdtempSync(join(tmpdir(),'fixture-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  function source(group,text) {
    const dir=join(root,'internal',group)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'fixture_test.go'),'package '+group+'\n'+text)
  }
  source('css_parser',String.raw`func TestStyles(t *testing.T) {
  flags:=compat.Nesting
  note:="first\n"
  expectPrintedLowerUnsupported(t,flags,"a{}","result",note+"last\n")
  for _,prop:=range []string{"margin","inset"} {
    name:=prop+"-left"
    if prop=="inset" {name="left"}
    expectPrinted(t,name,name+"!","")
  }
}
func TestChange(t *testing.T) {
  flags:=compat.HexRGBA
  flags=compat.Nesting
  expectPrintedLowerUnsupported(t,flags,"a{}","result","")
}
`)
  source('js_parser',String.raw`func TestStrings(t *testing.T) {
  list:=[]string{"a %s","b %s"}
  for _,form:=range list {
    expectPrintedNormalAndMangle(t,fmt.Sprintf(form,"1"),"A","B")
    expectPrinted(t,"same","same")
  }
  expectPrintedJSONWithWarning(t,"{}","note\n","({})")
  for n:=9;n<13;n++ {
    if n!='\n' && n!=11 {
      expectParseErrorJSON(t,fmt.Sprintf("%c",n),fmt.Sprintf("failure %02X",n))
    }
  }
}
func TestUnknown(t *testing.T) {
  if false {expectPrinted(t,"a","b")}
  for _,x:=range []string{} {expectPrinted(t,"a","b")}
  expectPrinted:=func(t *testing.T,a,b string){}
  expectPrinted(t,"a","b")
}
func TestShadow(t *testing.T) {
  strings:=customStrings
  expectPrinted(t,strings.Repeat("x",3),"xxx")
}
func TestMutated(t *testing.T) {
  seq:=[]string{"a","b"}
  seq[0]="z"
  for _,s:=range seq {expectPrinted(t,s,"")}
}
`)
  const file=fileURLToPath(new URL('./upstream-cases.go',import.meta.url))
  const {Checks,UnmappedCalls}=JSON.parse(execFileSync('go',['run',file,root]))
  assert.deepEqual(Checks.map(c=>[c.Input,c.Expected]),[
    ['a{}','result'],['margin-left','margin-left!'],['left','left!'],
    ['a 1','A'],['a 1','B'],['b 1','A'],['b 1','B'],['same','same'],['same','same'],
    ['{}','({})'],['\t','failure 09'],['\f','failure 0C']
  ])
  assert.equal(Checks[0].CSS,'nesting')
  assert.equal(Checks[0].Log,'first\nlast\n')
  assert.equal(Checks[9].Log,'note\n')
  assert.equal(Checks[3].ID,'internal/js_parser/fixture_test.go/TestStrings:5:5:normal')
  assert.equal(Checks[6].ID,'internal/js_parser/fixture_test.go/TestStrings:5:5:range-1:mangle')
  assert.equal(new Set(Checks.map(c=>c.ID)).size,12)
  assert.deepEqual(UnmappedCalls.map(id=>id.split('/').pop().split(':')[0]),
    ['TestChange','TestUnknown','TestUnknown','TestUnknown','TestShadow','TestMutated'])
})

test('bounded range indices expand hex inputs independently of expected string tables', t => {
  const root=mkdtempSync(join(tmpdir(),'css-table-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'internal','css_parser')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'table_test.go'),`package css_parser
func TestTable(t *testing.T){
  values:=[]string{"opaque","half","none"}
  for i, s:=range values {
    expectPrintedLowerMangle(t,fmt.Sprintf("p{color:#%08X}",i),"before "+s,"")
  }
  for _, key:=range []string{"user-select","appearance"} {
    expectPrintedWithAllPrefixes(t,"a{"+key+":none}",key,"note")
  }
}
func TestBadWidth(t *testing.T){
  for i, s:=range []string{"a","b"} {expectPrinted(t,fmt.Sprintf("%99999999X",i),s,"")}
}
func TestWrongType(t *testing.T){
  for _, s:=range []string{"a"} {expectPrinted(t,fmt.Sprintf("%08X",s),s,"")}
}
func TestShadow(t *testing.T){
  fmt:=another
  for i, s:=range []string{"a"} {expectPrinted(t,fmt.Sprintf("%08X",i),s,"")}
}
func TestMutate(t *testing.T){
  for i, s:=range []string{"a"} {i++;expectPrinted(t,fmt.Sprintf("%08X",i),s,"")}
}
`)
  const file=fileURLToPath(new URL('./upstream-cases.go',import.meta.url))
  const {Checks, UnmappedCalls}=JSON.parse(execFileSync('go',['run',file,root]))
  assert.deepEqual((Checks??[]).map(c=>[c.Input,c.Expected,c.Log,c.CSS]),[
    ['p{color:#00000000}','before opaque','','all'],
    ['p{color:#00000001}','before half','','all'],
    ['p{color:#00000002}','before none','','all'],
    ['a{user-select:none}','user-select','note','prefixes'],
    ['a{appearance:none}','appearance','note','prefixes']
  ])
  assert.equal(Checks[2].ID,'internal/css_parser/table_test.go/TestTable:5:5:range-2')
  assert.deepEqual(UnmappedCalls.map(s=>s.split('/').at(-1).split(':')[0]),['TestBadWidth','TestWrongType','TestShadow','TestMutate'])
})

test('Go feature masks preserve combinations, diagnostics and local CSS logs', t=>{
  const root=mkdtempSync(join(tmpdir(),'features-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for (const group of ['js_parser','css_parser'])mkdirSync(join(root,'internal',group),{recursive:true})
  writeFileSync(join(root,'internal/css_parser/local_test.go'),`package css_parser
func TestStyles(t *testing.T) {
  warning:="file warning"
  expectPrintedLocal(t,"p{}","style",warning)
}`)
  writeFileSync(join(root,'internal/js_parser/feature_test.go'),`package js_parser
func TestFeature(t *testing.T) {
  err:="one"
  expectParseErrorWithUnsupportedFeatures(t,compat.TopLevelAwait,"input",err)
  err="two"
  expectParseErrorWithUnsupportedFeatures(t,compat.AsyncAwait|compat.ForAwait|compat.Generator,"next",err)
  expectPrintedWithUnsupportedFeaturesTS(t,compat.Decorators,"ts","result")
  expectPrintedWithUnsupportedFeatures(t,compat.ImportAssertions|compat.Missing,"skip","")
  expectPrintedWithUnsupportedFeatures(t,compat.ImportAttributes&compat.Generator,"skip","")
}
func TestShadow(t *testing.T) {
  compat:=local
  expectPrintedWithUnsupportedFeatures(t,compat.ImportAttributes,"skip","")
}`)
  const file=fileURLToPath(new URL('./upstream-cases.go',import.meta.url))
  const {Checks, UnmappedCalls}=JSON.parse(execFileSync('go',['run',file,root]))
  assert.deepEqual((Checks??[]).map(c=>[c.Input,c.Expected,c.Log,c.Unsupported]),[
    ['p{}','style','file warning',undefined],
    ['input','one','',['top-level-await']],
    ['next','two','',['async-await','for-await','generator']],
    ['ts','result','',['decorators']],
  ])
  assert.equal(UnmappedCalls.length,3)
})

function readFixtures(t,source) {
  const root=mkdtempSync(join(tmpdir(),'fixtures-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'internal','js_parser')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'calls_test.go'),'package js_parser\n'+source)
  const file=fileURLToPath(new URL('./upstream-cases.go',import.meta.url))
  return JSON.parse(execFileSync('go',['run',file,root]))
}

test('local helpers preserve argument order, indentation and captured range values',t=>{
  const {Checks,UnmappedCalls}=readFixtures(t,String.raw`
func TestIndent(t *testing.T){
  wrap:=func(in string,out string){
    t.Helper()
    expectPrintedMangle(t,"{"+in+"}","{"+strings.ReplaceAll("\n"+out,"\n","\n  ")+"\n}")
  }
  wrap("x","first\nsecond")
  wrap("x","third")
  expectPrinted(t,"other","other;")
}
func TestFormats(t *testing.T){
  patterns:=[]string{"a(%s)", "b(%s)"}
  for _,pattern:=range patterns{
    apply:=func(a,b string){expectPrintedTarget(t,2015,fmt.Sprintf(pattern,a),fmt.Sprintf(pattern,b))}
    apply("1","3")
    apply("2","4")
  }
}
`)
  assert.deepEqual((Checks??[]).map(c=>[c.Input,c.Expected,c.Target]),[
    ['{x}','{\n  first\n  second\n}',undefined],['{x}','{\n  third\n}',undefined],
    ['other','other;',undefined],['a(1)','a(3)',2015],['a(2)','a(4)',2015],
    ['b(1)','b(3)',2015],['b(2)','b(4)',2015],
  ])
  assert.match(Checks[1].ID,/TestIndent:6:5:range-1$/)
  assert.match(Checks[6].ID,/:range-3$/)
  assert.equal((UnmappedCalls??[]).length,0)
})

test('local fixture helpers never publish partial results after escape, shadowing, control flow or overflow',t=>{
  const {Checks,UnmappedCalls}=readFixtures(t,String.raw`
func TestEscape(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)}; f("a","b");other(f) }
func TestAlias(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)}; g:=f; g("a","b") }
func TestBranch(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)}; f("a","b");if condition {f("c","d")} }
func TestReassign(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)};f("a","b");f=other }
func TestShadow(t *testing.T){ f:=func(a,b string){strings:=other;expectPrinted(t,a,strings.ReplaceAll(b,"s","x"))};f("a","s") }
func TestPackage(t *testing.T){ fmt:="shadow"; f:=func(a,b string){expectPrinted(t,a,fmt.Sprintf("<%s>",b))};f("a","s") }
func TestBadArgument(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)};f("a","b");f("a",dynamic()) }
func TestOverflow(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,strings.ReplaceAll(b,"s","xx"))};f("a","s");f("a",strings.Repeat("s",140000)) }
func TestCapture(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)};f("a","b");go func(){f("c","d")}() }
func TestSkip(t *testing.T){ f:=func(a,b string){expectPrinted(t,a,b)};if "never"=="yes"{f("a","b")};f("c","d") }
`)
  assert.equal((Checks??[]).length,0)
  assert.equal(UnmappedCalls.length,10)
})

test('automatic JSX options and valid scalar formatting survive a static table',t=>{
  const {Checks,UnmappedCalls}=readFixtures(t,String.raw`
func TestAutomatic(t *testing.T){
  opt:=JSXAutomaticTestOptions{OmitJSXRuntimeForTests:true,ImportSource:"demo"}
  for _,x:=range []string{"one","two"}{
    expectPrintedJSXAutomatic(t,opt,"<"+x+"/>","el("+x+")")
  }
  log:="failure\n"+"detail\n"
  expectParseErrorJSXAutomatic(t,opt,"bad",log)
}
func TestRune(t *testing.T){
  for _,s:=range []string{"\u0085","\u20ac"}{
    r,_:=helpers.DecodeWTF8Rune(s)
    expectParseError(t,"_"+s,fmt.Sprintf("code:%04x",r))
  }
}
func TestMutated(t *testing.T){
  opt:=JSXAutomaticTestOptions{}
  for _,x:=range []string{"one"}{expectPrintedJSXAutomatic(t,opt,x,x)}
  opt.SideEffects=true
}
func TestMultiple(t *testing.T){
  for _,s:=range []string{"x","yz"}{r,_:=helpers.DecodeWTF8Rune(s);expectParseError(t,s,fmt.Sprintf("%04x",r))}
}
`)
  assert.deepEqual((Checks??[]).map(c=>[c.Input,c.Expected,c.JSX?.ImportSource]),[
    ['<one/>','el(one)','demo'],['<two/>','el(two)','demo'],['bad','failure\ndetail\n','demo'],
    ['_\u0085','code:0085',undefined],['_€','code:20ac',undefined],
  ])
  assert.equal(Checks[0].JSX.OmitJSXRuntimeForTests,true)
  assert.equal(UnmappedCalls.length,2)
})

test('a conflicting import cannot impersonate a fixture formatter',t=>{
  const {Checks,UnmappedCalls}=readFixtures(t,String.raw`
import strings "example.invalid/format"
func TestAlias(t *testing.T) {
  pair:=func(a,b string){expectPrinted(t,a,strings.ReplaceAll(b,"x","y"))}
  pair("input","x")
}
`)
  assert.equal((Checks??[]).length,0)
  assert.equal(UnmappedCalls.length,1)
})

test('an oversized range product rejects the whole local assertion',t=>{
  const {Checks,UnmappedCalls}=readFixtures(t,String.raw`
func TestProduct(t *testing.T) {
  for _,item:=range []string{"a","b"}{
    render:=func(a,b string){expectPrinted(t,item+a,b)}
    ${'render("x","y");'.repeat(129)}
  }
}
`)
  assert.equal((Checks??[]).length,0)
  assert.equal(UnmappedCalls.length,1)
})

test('operator fixtures use the imported table, branch predicates and literal expected strings',t=>{
  const root=mkdtempSync(join(tmpdir(),'operators-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const name of ['js_parser','js_ast']) mkdirSync(join(root,'internal',name),{recursive:true})
  const table=`package js_ast
type OpCode uint8
type OpTableEntry struct { Text string; Level L; IsKeyword bool }
type AssignTarget uint8
const (AssignTargetNone AssignTarget=iota; AssignTargetReplace; AssignTargetUpdate)
const (UnOpPos OpCode=iota; BinOpAdd; BinOpPow; BinOpIn; BinOpComma; BinOpAssign; BinOpSubAssign)
var OpTable=[]OpTableEntry{{"+",LPrefix,false},{"+",LAdd,false},{"**",LExponentiation,false},
  {"in",LCompare,true},{",",LComma,false},{"=",LAssign,false},{"-=",LAssign,false}}
func (op OpCode) IsLeftAssociative() bool {
  return op >= BinOpAdd && op < BinOpComma && op != BinOpPow
}
func (op OpCode) IsRightAssociative() bool {
  return op >= BinOpAssign || op == BinOpPow
}
func (op OpCode) BinaryAssignTarget() AssignTarget {
  if op == BinOpAssign {return AssignTargetReplace}
  if op > BinOpAssign {return AssignTargetUpdate}
  return AssignTargetNone
}`
  const source=String.raw`package js_parser
import "github.com/evanw/esbuild/internal/js_ast"
func TestOperators(t *testing.T){
  for code,entry:=range js_ast.OpTable {
    opCode:=js_ast.OpCode(code)
    if opCode.IsLeftAssociative(){
      op:=entry.Text
      expectPrinted(t,"("+op+")",op+";\n")
    }
    if opCode.IsRightAssociative(){
      op:=entry.Text
      expectPrinted(t,"x"+op,op+"y")
      if opCode.BinaryAssignTarget()==js_ast.AssignTargetNone {
        expectPrinted(t,"only "+op,"power")
      }
      expectPrinted(t,op+"z","tail")
    }
  }
}`
  function read(ast,text) {
    writeFileSync(join(root,'internal/js_ast/js_ast.go'),ast)
    writeFileSync(join(root,'internal/js_parser/ops_test.go'),text)
    const file=fileURLToPath(new URL('./upstream-cases.go',import.meta.url))
    return JSON.parse(execFileSync('go',['run',file,root]))
  }
  const {Checks,UnmappedCalls}=read(table,source)
  assert.deepEqual((Checks??[]).map(c=>[c.Input,c.Expected]),[
    ['(+)','+;\n'],['(in)','in;\n'],['x**','**y'],['x=','=y'],['x-=','-=y'],['only **','power'],
    ['**z','tail'],['=z','tail'],['-=z','tail']
  ])
  assert.deepEqual(UnmappedCalls,[])
  assert.match(Checks[4].ID,/:range-2$/)
  for(const [ast,text] of [
    [table.replace('op != BinOpPow','op == BinOpPow'),source],
    [table.replace('Text string; Level L','Level L; Text string'),source],
    [table.replace('AssignTargetReplace;', 'AssignTargetReplace=0;'),source],
    [table+'\nfunc init(){OpTable[1].Text="-"}',source],
    [table.replace('"in"', 'other'),source],
    [table,source.replace('op:=entry.Text','op:=lookup(entry)')],
    [table,source.replace('github.com/evanw/esbuild','example.org/other')],
    [table,source.replace('==js_ast','!=js_ast')],
    [table,source.replace('for code','js_ast:=custom; for code')],
  ]) {
    const res=read(ast,text)
    assert.equal(res.Checks,null)
    assert.equal(res.UnmappedCalls.length,4)
  }
})

test('path helper literals retain empty successes, failures and the mock volume',t=>{
  const root=mkdtempSync(join(tmpdir(),'path-fixture-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const archive=fileURLToPath(new URL('../test/upstream/esbuild-0.28.2.tar.gz',import.meta.url))
  const mock='internal/fs/fs_mock_test.go',strip='pkg/api/api_impl_test.go'
  const source=name=>execFileSync('tar',['-xOf',archive,name],{encoding:'utf8'})
  const read=(fs,api)=>{
    for(const [name,body] of [[mock,fs],[strip,api]]){
      mkdirSync(join(root,name,'..'),{recursive:true})
      writeFileSync(join(root,name),body)
    }
    const file=fileURLToPath(new URL('./upstream-cases.go',import.meta.url))
    return JSON.parse(execFileSync('go',['run',file,root]))
  }
  const fs=source(mock),api=source(strip)
  const {Checks,UnmappedCalls}=read(fs,api)
  assert.equal(Checks?.length,52)
  assert.equal(UnmappedCalls?.length??0,0)
  assert.equal(Checks.filter(c=>c.Path.Kind==='relative'&&!c.Path.Windows).length,15)
  assert.equal(Checks.filter(c=>c.Path.Windows).length,18)
  assert.equal(Checks.filter(c=>c.Path.Kind==='strip'&&!c.Path.OK).length,5)
  const drive=Checks.find(c=>c.Path.Windows&&!c.Path.OK)
  assert.equal(drive.Path.Cwd,'C:\\')
  assert.equal(drive.Path.Base,'C:\\a')
  assert.equal(drive.Input,'D:\\a')
  assert.equal(Checks.filter(c=>c.Path.OK&&c.Expected==='').length,2)
  // Neither an altered assertion nor an overwritten helper is safe.
  const changed=read(fs.replaceAll('fs.Rel(a, b)','fs.Rel(b, a)'),
    api.replace('observed, expected','expected, observed').replace('if ok {','if !ok {'))
  assert.equal(changed.Checks?.length??0,0)
  assert.equal(changed.UnmappedCalls.length,52)
  const shadowed=read(fs+'\nvar MockFS = other\n',api+'\nvar stripDirPrefix = other\n')
  assert.equal(shadowed.Checks?.length??0,0)
  assert.equal(shadowed.UnmappedCalls.length,52)
  const altered=read(fs.replaceAll('expect("/a/b", "/a/b", ".")','expect = other'),
    api.replace('expectSuccess(`/foo/bar/baz`, ``,','expectSuccess(dynamic(), ``,'))
  assert.equal(altered.Checks.filter(c=>c.ID.includes('TestMockFSRelUnix')).length,0)
  assert.ok(altered.UnmappedCalls.some(id=>id.includes('TestStripDirPrefix')))
})

test('TypeScript module assertions retain the parse mode and all diagnostics',t=>{
  const {Checks,UnmappedCalls}=readFixtures(t,String.raw`
func TestTypeScriptModule(t *testing.T){
  expectPrintedTSNoAmbiguousLessThan(t,"<T,>(a:T)=>a","(a) => a;\n")
  expectParseErrorTSNoAmbiguousLessThan(t,"<X></X>","first\n"+"second\n")
  if condition {expectPrintedTSNoAmbiguousLessThan(t,"bad","should skip")}
  expectParseErrorTSNoAmbiguousLessThan(t,"<X>y",makeLog())
}
func TestShadow(t *testing.T){
  expectPrintedTSNoAmbiguousLessThan:=other
  expectPrintedTSNoAmbiguousLessThan(t,"bad","should skip")
}`)
  assert.deepEqual(Checks.map(x=>[x.Helper,x.Input,x.Expected]),[
    ['expectPrintedTSNoAmbiguousLessThan','<T,>(a:T)=>a','(a) => a;\n'],
    ['expectParseErrorTSNoAmbiguousLessThan','<X></X>','first\nsecond\n'],
  ])
  assert.equal(UnmappedCalls.length,3)
})
