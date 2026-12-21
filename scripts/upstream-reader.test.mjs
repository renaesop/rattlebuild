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
