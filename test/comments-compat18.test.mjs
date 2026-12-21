import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const compile=(src,options={})=>transformSync(src,{sourcefile:'sample.js',...options})
function fail(src,options) {
  let result
  assert.throws(()=>compile(src,options),err=>{
    result=err
    return err instanceof SyntaxError
  })
  return result
}
const where=msg=>[msg.location.line,msg.location.column,msg.location.length]

test('HTML open comments preserve line terminators, restricted productions and byte locations',()=>{
  for(const loader of ['js','ts','jsx','tsx'])for(const newline of ['\n','\r','\r\n','\u2028','\u2029']){
    const {code,warnings}=compile('return <!-- ignored'+newline+'answer',{loader})
    assert.equal(code,'return;\nanswer;\n')
    assert.equal(warnings.length,1)
    assert.equal(warnings[0].id,'html-comment-in-js')
    assert.equal(warnings[0].text,'Treating "<!--" as the start of a legacy HTML single-line comment')
    assert.deepEqual(where(warnings[0]),[1,7,4])
  }
  const {warnings}=compile('const π=0;<!-- ignored\nreturn π')
  assert.deepEqual(where(warnings[0]),[1,11,4])
  const err=fail('throw <!-- ignored\nnew Error()')
  assert.equal(err.errors[0].text,'Unexpected newline after "throw"')
  assert.deepEqual(where(err.errors[0]),[1,5,0])
  assert.deepEqual(where(err.warnings[0]),[1,6,4])
  assert.deepEqual(err.diagnostics,[err.errors[0],err.warnings[0]])
})

test('HTML close comments require a line boundary, including newlines in block comments',()=>{
  for(const gap of ['\n','\r\n  /**/','/*\n*/','\u2028 /*a*/ /*b*/\t','/*\u2029*/\u00a0']){
    const {code,warnings}=compile('x'+gap+'--> ignored\ny')
    assert.equal(code,'x;\ny;\n')
    assert.equal(warnings.length,1)
    assert.equal(warnings[0].text,'Treating "-->" as the start of a legacy HTML single-line comment')
  }
  assert.equal(compile('\ufeff /**/--> ignored\nx').code,'x;\n')
  for(const minifyWhitespace of [true,false]){
    const {code,warnings}=compile('let x=4;return [x/**/-->2,x]',{minifyWhitespace})
    assert.deepEqual(Function(code)(),[true,3])
    assert.equal(warnings.length,0)
  }
  assert.throws(()=>compile('throw -->\n42'),SyntaxError)
})

test('only parsed ECMAScript module markers ban legacy comments',()=>{
  const message='Legacy HTML single-line comments are not allowed in ECMAScript modules'
  for(const marker of ['export {}','import "m"','import.meta','await task()']){
    const err=fail('<!-- comment\n'+marker)
    assert.equal(err.errors[0].text,message)
    assert.deepEqual(where(err.errors[0]),[1,0,4])
    const note=err.errors[0].notes[0]
    assert.deepEqual(where(note),[2,0,marker==='import.meta'?11:marker.startsWith('await')?5:6])
    assert.match(note.text,/considered to be an ECMAScript module/)
    assert.equal(err.warnings[0].id,'html-comment-in-js')
  }
  const err=fail('import "m";\nexport {};\n--> ignored')
  assert.deepEqual(where(err.errors[0]),[3,0,3])
  assert.deepEqual(where(err.errors[0].notes[0]),[2,0,6])
  assert.equal(compile('"use strict";<!-- export x\nimport("m")').warnings.length,1)
  assert.equal(compile('<!-- x\nconst x={export:1,import:2}').warnings.length,1)
})

test('JSX expression containers honor JS comments without consuming markup or duplicating automatic warnings',()=>{
  for(const loader of ['jsx','tsx']){
    const result=compile('<!-- start\nconst el=<A title="<!--">{\n --> ignored\n value}</A>',{loader,jsx:'automatic'})
    assert.deepEqual(result.warnings.map(where),[[1,0,4],[3,1,3]])
    assert.match(result.code,/children: value/)
    assert.throws(()=>compile('<A><!-- markup --></A>',{loader}),SyntaxError)
    const err=fail('const el=<b/>;\nexport {};\n<!-- done',{loader,jsx:'automatic'})
    assert.deepEqual(where(err.errors[0].notes[0]),[2,0,6])
  }
})

test('quoted and regular expression text is inert, legal comments following HTML trivia survive',()=>{
  const src='return ["<!--",\x60-->\x60,/<!--/.test("<!--"),/-->/.test("-->")]'
  const {code,warnings}=compile(src)
  assert.deepEqual(Function(code)(),['<!--','-->',true,true])
  assert.deepEqual(warnings,[])
  assert.equal(compile('<!-- ignore\n/*! keep */\nx').code,'/*! keep */\nx;\n')
  const logOverride={'html-comment-in-js':'silent'}
  assert.deepEqual(compile('<!-- ignore\nx',{logOverride}).warnings,[])
  assert.equal(fail('<!-- ignore\nx',{logOverride:{'html-comment-in-js':'error'}}).errors[0].id,'html-comment-in-js')
})

test('throw diagnostics and warnings survive JSX rewriting and define pre-parsing',()=>{
  for(const define of [undefined,{flag:'true'}]){
    const err=fail('<A/>;\nthrow <!-- ignored\n flag',{loader:'tsx',jsx:'automatic',define})
    assert.deepEqual(where(err.errors[0]),[2,5,0])
    assert.deepEqual(err.warnings.map(where),[[2,6,4]])
  }
  assert.equal(fail('throw <!-- ignored\n').errors[0].text,'Unexpected newline after "throw"')
})
