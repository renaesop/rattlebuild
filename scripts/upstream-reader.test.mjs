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
