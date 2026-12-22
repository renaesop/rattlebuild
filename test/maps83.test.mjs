import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {buildSync} from '../index.mjs'

function build(files,options={}) {
  return buildSync({files,entryPoints:['src/main.js'],bundle:true,format:'esm',write:false,
    outfile:'dist/out.js',sourcemap:'external',metafile:true,loader:{'.skip':'empty','.txt':'text'},...options})
}

test('flat JS and text imports keep token columns across scope linking',()=>{
  const files={'src/main.js':'import {write} from "./log"\r\nimport msg from "./message.txt"\r\nwrite(msg)',
    'src/log.js':'export function write(arg) { send(arg) }','src/message.txt':'ok'}
  const {outputFiles:[map,script]}=build(files)
  const data=JSON.parse(map.text),reader=new SourceMap(data)
  assert.deepEqual(data.sources,['../src/log.js','../src/message.txt','../src/main.js'])
  assert.deepEqual(data.sourcesContent,['export function write(arg) { send(arg) }','ok',files['src/main.js']])
  assert.equal(script.text,'// src/log.js\nfunction write(arg) {\n  send(arg);\n}\n\n// src/message.txt\nvar message_default = "ok";\n\n// src/main.js\nwrite(message_default);\n')
  for(const [line,column,file,row,col] of [[1,20,'log.js',0,27],[2,0,'log.js',0,29],[3,0,'log.js',0,39],
    [6,0,'message.txt',0,0],[9,6,'main.js',2,6],[9,21,'main.js',2,9]]) {
    const p=reader.findEntry(line,column)
    assert.deepEqual([p.generatedColumn,p.originalSource,p.originalLine,p.originalColumn],[column,'../src/'+file,row,col])
  }
  const seen=[]
  Function('send',script.text)(x=>seen.push(x))
  assert.deepEqual(seen,['ok'])
})

test('empty loaders omit unused factories, map generated imports and keep default identity',()=>{
  const files={'src/main.js':'import "./a.skip";\nimport * as view from "./b.skip";\nimport value from "./c.skip";\nimport {absent} from "./d.skip";\nreport(view, value, absent);',
    'src/a.skip':'throw 1','src/b.skip':'throw 2','src/c.skip':'throw 3','src/d.skip':'throw 4'}
  const {outputFiles:[map,script],metafile,warnings}=build(files)
  const data=JSON.parse(map.text),reader=new SourceMap(data)
  assert.deepEqual(data.sources,['../src/main.js'])
  assert.deepEqual(data.names,['value'])
  assert.equal(warnings[0].id,'import-is-undefined')
  assert.deepEqual(Object.keys(metafile.outputs['dist/out.js'].inputs),['src/b.skip','src/c.skip','src/main.js'])
  assert.equal(metafile.inputs['src/d.skip'].bytes,0)
  const lines=script.text.split('\n')
  for(const [text,row,col,name] of [['var view =',1,0],['__toESM(require_b()',1,22],
      ['__toESM(require_c()',2,18],['.default,',4,13,'value'],['void 0);',4,20]]) {
    const line=lines.findIndex(s=>s.includes(text))
    assert.ok(line>=0,text)
    const column=lines[line].indexOf(text)+(text.startsWith('.')?1:0)
    const p=reader.findEntry(line,column)
    assert.deepEqual([p.generatedColumn,p.originalLine,p.originalColumn,p.name],[column,row,col,name])
  }
  const seen=[]
  Function('report',script.text)((...args)=>seen.push(...args))
  assert.deepEqual(seen[0].default,{})
  assert.deepEqual(seen[1],{})
  assert.notEqual(seen[0].default,seen[1])
  assert.equal(seen[2],undefined)
})

test('empty loader imports share a single value and still reject missing files',()=>{
  const source='import obj from "./m.skip";import * as ns from "./m.skip";report(obj===ns.default)'
  const {outputFiles:[,script]}=build({'src/main.js':source,'src/m.skip':'throw 1'})
  const seen=[]
  Function('report',script.text)(x=>seen.push(x))
  assert.deepEqual(seen,[true])
  assert.throws(()=>build({'src/main.js':source}),/Could not resolve/)
})

test('import declaration and specifier byte offsets become distinct UTF-16 positions',()=>{
  const source='/* 🌻 */ import\r\n  value from /* 🌱 */ "./m.skip";\u2028report("🧀", value, value)'
  const {outputFiles:[map,script]}=build({'src/main.js':source,'src/m.skip':''})
  const data=JSON.parse(map.text),reader=new SourceMap(data)
  const lines=script.text.split('\n')
  const declaration=lines.indexOf('var import_m = __toESM(require_m());')
  const call=lines.indexOf('report("🧀", import_m.default, import_m.default);')
  assert.ok(declaration>=0 && call>declaration)
  assert.deepEqual(data.names,['value'])
  for(const [generated,column,line,original,name] of [[declaration,0,0,9],[declaration,15,1,22],
    [call,22,2,13,'value'],[call,40,2,20,'value'],[call,47,2,25]]) {
    const p=reader.findEntry(generated,column)
    assert.deepEqual([p.generatedColumn,p.originalLine,p.originalColumn,p.name],[column,line,original,name])
  }
})

test('side-effect-only and missing named imports need no empty-loader runtime',()=>{
  for(const [source,expected] of [
    ['import "./m.skip";report(3)','// src/main.js\nreport(3);\n'],
    ['import {x} from "./m.skip";report(x)','// src/main.js\nreport(void 0);\n']
  ]) {
    const {outputFiles:[map,script],metafile}=build({'src/main.js':source,'src/m.skip':'throw 1'})
    assert.equal(script.text,expected)
    assert.deepEqual(Object.keys(metafile.outputs['dist/out.js'].inputs),['src/main.js'])
    assert.deepEqual(JSON.parse(map.text).sources,['../src/main.js'])
  }
})

test('falling back from flat maps keeps shadows and direct eval scope intact',()=>{
  const source='import text from "./note.txt";function f(note_default){send(note_default,text)};f(4);send(eval("text"))'
  const {outputFiles:[map,script]}=build({'src/main.js':source,'src/note.txt':'real'})
  const seen=[]
  Function('send',script.text)(x=>seen.push(x))
  assert.deepEqual(seen,[4,'real'])
  assert.ok(JSON.parse(map.text).sources.includes('../src/main.js'))
})
