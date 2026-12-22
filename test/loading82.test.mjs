import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

function build(entry,files,extra={}) {
  return buildSync({bundle:true,write:false,files,entryPoints:[entry],outdir:'/out',loader:{'.ignored':'empty'},format:'esm',...extra})
}

test('an ignored CSS import contributes no bytes and an ignored URL stays empty',()=>{
  const result=build('a.css',{'a.css':'@import "./x.ignored";a { background: url(./x.ignored) }',
    'x.ignored':'invalid css'}, {metafile:true})
  assert.equal(result.outputFiles[0].text,'/* a.css */\na {\n  background: url();\n}\n')
  assert.deepEqual(result.metafile.inputs['x.ignored'],{bytes:0,imports:[]})
  assert.deepEqual(result.metafile.outputs['out/a.css'].imports,[{path:'',kind:'url-token',external:true}])
})

test('an ignored JS module follows empty script default and named import semantics',()=>{
  const result=build('a.js',{'a.js':'import value,{missing} from "./x.ignored";report(value,missing)',
    'x.ignored':'throw new Error("never parsed")'})
  assert.deepEqual(result.warnings.map(m=>[m.id,m.text]),[['import-is-undefined',
    'Import "missing" will always be undefined because the file "x.ignored" has no exports']])
  let log
  Function('report',result.outputFiles[0].text)((...args)=>log=args)
  assert.deepEqual(log,[{},undefined])
  assert.throws(()=>build('a.js',{'a.js':'import {missing} from "./x.ignored";report(missing)','x.ignored':''},
    {logOverride:{'import-is-undefined':'error'}}),/will always be undefined/)
})

test('the empty loader does not generate a data module or decode ignored input bytes',()=>{
  assert.equal(transformSync('invalid syntax (',{loader:'empty'}).code,'')
  const output=build('a.ignored',{'a.ignored':new Uint8Array([255])},{bundle:false,format:undefined})
  assert.equal(output.outputFiles[0].text,'')
})

test('a CSS dependency without an output path fails during scanning at the import',()=>{
  assert.throws(()=>build('a.js',{'a.js':'import "./a.css"','a.css':'x{}'},{outdir:undefined}),e=>{
    const [msg]=e.errors
    assert.equal(msg.text,'Cannot import "a.css" into a JavaScript file without an output path configured')
    assert.equal(msg.location.file,'a.js')
    assert.equal(msg.location.column,7)
    return true
  })
})

test('a copy entry reached through JS and CSS has one destination and byte-for-byte output',()=>{
  for(const publicPath of ['', '/static']) {
    const files={'src/app.js':'import x from "../data/sample.bin";use(x)',
      'src/app.css':'a{mask:url(../data/sample.bin)}','data/sample.bin':new Uint8Array([255,0,1])}
    const r=build('src/app.js',files,{entryPoints:Object.keys(files),loader:{'.bin':'copy'},
      publicPath,metafile:true,outbase:'/'})
    const path=publicPath?'/static/data/sample.bin':'../data/sample.bin'
    assert.deepEqual(r.outputFiles.map(f=>f.path),['/out/data/sample.bin','/out/src/app.js','/out/src/app.css'])
    assert.deepEqual([...r.outputFiles[0].contents],[255,0,1])
    assert.ok(r.outputFiles[1].text.includes('from "'+path+'"'))
    assert.ok(r.outputFiles[2].text.includes('url("'+path+'")'))
    for(const [name,kind] of [['app.js','import-statement'],['app.css','url-token']])
      assert.deepEqual(r.metafile.outputs['out/src/'+name].imports,[{path:'out/data/sample.bin',kind}])
    assert.equal(r.metafile.outputs['out/data/sample.bin'].entryPoint,'data/sample.bin')
  }
})

test('instance arrow fields lower into a fresh constructor in TS assignment mode',()=>{
  const options={loader:'ts',tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}
  const code=transformSync('class View {read=()=>this.value} const a=new View,b=new View; a.value=4;b.value=7;send(a.read,b.read)',options).code
  assert.match(code,/class View \{\n  constructor\(\) \{\n    this\.read = \(\) => this\.value;/)
  const values=[]
  Function('send',code)((a,b)=>values.push(a.call(null),b.call(null)))
  assert.deepEqual(values,[4,7])
  const shadow=transformSync('const n=42; class View {get=()=>n; constructor(n:number){} } send(new View(1).get())',options)
  Function('send',shadow.code)(v=>assert.equal(v,42))
  const valid=transformSync('class View {run=()=>{try{return this}catch{}}}send(new View())',options)
  Function('send',valid.code)(v=>assert.equal(v.run(),v))
})

test('non-bundled stylesheet metadata distinguishes printed dependencies and contributed rule bytes',()=>{
  const r=build('in.css',{'in.css':'@import "x.css";a{background:url(./abc)}'},{bundle:false,metafile:true})
  assert.deepEqual(r.metafile.inputs['in.css'].imports,[])
  const sheet=r.metafile.outputs['out/in.css']
  assert.deepEqual(sheet.imports,[{path:'x.css',kind:'import-rule',external:true},{path:'./abc',kind:'url-token',external:true}])
  assert.equal(sheet.inputs['in.css'].bytesInOutput,32)
  assert.equal(sheet.bytes,49)
})

test('JS entry hashes with bare stylesheet imports follow the same rule across split modes',()=>{
  const files={'entry.js':'import "./shared.css";log(1)','other.js':'import "./shared.css";log(2)','shared.css':'body {color:red}'}
  const run=(splitting,files)=>build('entry.js',files,{metafile:true,entryPoints:['entry.js','other.js'],
    entryNames:'[ext]/[name]-[hash]',splitting})
  const standalone=run(false,files)
  const paths=r=>r.outputFiles.map(f=>f.path).sort()
  assert.deepEqual(paths(standalone),paths(run(true,files)))
  const js=r=>paths(r).filter(p=>p.endsWith('.js'))
  const changed=run(false,{...files,'shared.css':'body{color:blue}'})
  assert.deepEqual(js(standalone),js(changed))
  assert.notDeepEqual(paths(standalone),paths(changed))
  const meta=standalone.metafile.outputs[js(standalone)[0].slice(1)]
  assert.ok(meta.cssBundle.endsWith('.css'))
  assert.deepEqual(meta.inputs,{'shared.css':{bytesInOutput:0},'entry.js':{bytesInOutput:8}})
})
