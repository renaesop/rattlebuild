import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const bundle=(source,json,options={})=>buildSync({
  files:{'main.js':source,'data.json':json},entryPoints:['main.js'],bundle:true,
  format:'esm',charset:'utf8',write:false,metafile:true,outfile:'out.js',...options,
})
const imports='import a from "./data.json";import b from "./data.json" assert {type:"json"};import c from "./data.json" with {type:"json"};'
const typed="data.json with { type: 'json' }"

test('a metafile preserves JSON attribute identity and counts emitted UTF-8 bytes',()=>{
  const result=bundle(imports+'sink(a,b,c)','{"v":"橙"}')
  assert.equal(result.outputFiles[0].text,`// data.json
var data_default = { v: "橙" };

// data.json with { type: 'json' }
var data_default2 = { v: "橙" };

// main.js
sink(data_default, data_default, data_default2);
`)
  assert.deepEqual(Object.keys(result.metafile.inputs),['data.json',typed,'main.js'])
  assert.deepEqual(result.metafile.inputs['data.json'],{bytes:11,imports:[]})
  assert.deepEqual(result.metafile.inputs[typed],{bytes:11,imports:[],format:'esm',with:{type:'json'}})
  assert.deepEqual(result.metafile.inputs['main.js'],{bytes:135,format:'esm',imports:[
    {path:'data.json',kind:'import-statement',original:'./data.json'},
    {path:'data.json',kind:'import-statement',original:'./data.json'},
    {path:typed,kind:'import-statement',original:'./data.json',with:{type:'json'}},
  ]})
  assert.deepEqual(result.metafile.outputs['out.js'],{
    imports:[],exports:[],entryPoint:'main.js',inputs:{
      'data.json':{bytesInOutput:33},[typed]:{bytesInOutput:34},'main.js':{bytesInOutput:49}
    },bytes:177,
  })
  let values
  Function('sink',result.outputFiles[0].text)((...args)=>values=args)
  assert.equal(values[0],values[1])
  assert.notEqual(values[0],values[2])
  assert.deepEqual(values[2],{v:'橙'})
})

test('metadata preserves JSON own properties and diagnoses malformed JSON and invalid imports',()=>{
  const result=bundle(imports+'sink(a,b,c)','{"__proto__":{"own":true}}')
  Function('sink',result.outputFiles[0].text)((...args)=>{
    for(const item of args) {
      assert.equal(Object.getPrototypeOf(item),Object.prototype)
      assert.equal(Object.hasOwn(item,'__proto__'),true)
      assert.equal(item.__proto__.own,true)
    }
  })
  assert.throws(()=>bundle('import {v} from "./data.json" with {type:"json"};sink(v)','{"v":1}'),/JSON|json/)
  assert.throws(()=>bundle('import data from "./data.json";sink(data)','{"v":'),e=>e.errors[0].location.file==='data.json')
})

test('static assets in other entries do not force a loader for a dynamic import',()=>{
  const files={'file.js':'import url from "./cover.img";sink(url)',
    'copy.js':'import value from "./item.txt";sink(value)',
    'lazy.js':'import("./other.js").then(sink)','other.js':'',
    'base.css':'body{background:url("./cover.img")}','cover.img':'cover','item.txt':'ab'}
  const opts={files,bundle:true,splitting:true,format:'esm',write:false,metafile:true,outdir:'out',
    entryPoints:['file.js','copy.js','lazy.js','base.css'],loader:{'.img':'file','.txt':'copy'},assetNames:'media/[name]'}
  const {metafile:{inputs,outputs},outputFiles}=buildSync(opts)
  assert.deepEqual(Object.keys(inputs),['cover.img','file.js','item.txt','copy.js','other.js','lazy.js','base.css'])
  assert.deepEqual(Object.keys(outputs),['out/media/cover.img','out/file.js','out/media/item.txt','out/copy.js','out/lazy.js','out/other-OVQBHFAN.js','out/base.css'])
  assert.deepEqual(outputs['out/file.js'].inputs,{'cover.img':{bytesInOutput:41},'file.js':{bytesInOutput:21}})
  assert.deepEqual(outputs['out/file.js'].imports,[{path:'out/media/cover.img',kind:'file-loader'}])
  assert.deepEqual(outputs['out/copy.js'].inputs,{'copy.js':{bytesInOutput:51}})
  assert.deepEqual(outputs['out/copy.js'].imports,[{path:'out/media/item.txt',kind:'import-statement'}])
  assert.deepEqual(outputs['out/base.css'].imports,[{path:'out/media/cover.img',kind:'url-token'}])
  assert.deepEqual(outputs['out/lazy.js'].inputs,{'lazy.js':{bytesInOutput:42}})
  assert.deepEqual(outputs['out/lazy.js'].imports,[{path:'out/other-OVQBHFAN.js',kind:'dynamic-import'}])
  assert.equal(outputs['out/other-OVQBHFAN.js'].bytes,0)
  assert.equal(outputFiles.find(x=>x.path.endsWith('/lazy.js')).text,'// lazy.js\nimport("./other-OVQBHFAN.js").then(sink);\n')
  assert.equal(outputFiles.find(x=>x.path.endsWith('/base.css')).text,'/* base.css */\nbody {\n  background: url("./media/cover.img");\n}\n')
  const missing={...files}
  delete missing['item.txt']
  assert.throws(()=>buildSync({...opts,files:missing}),/Could not resolve "\.\/item\.txt"/)
})

test('asset metadata names outputs while code uses the public URL and request suffix',()=>{
  const files={'cdn.js':'import a from "./cover.img?v=3";import b from "./item.txt#media";sink(a,b)',
    'cdn.css':'a{background:url(./cover.img?x)}','cover.img':'img','item.txt':'hi'}
  const {metafile,outputFiles}=buildSync({files,entryPoints:['cdn.js','cdn.css'],bundle:true,format:'esm',
    write:false,metafile:true,outdir:'out',publicPath:'/cdn',assetNames:'media/[name]',loader:{'.img':'file','.txt':'copy'}})
  assert.deepEqual(metafile.outputs['out/cdn.css'].imports,[{path:'out/media/cover.img?x',kind:'url-token'}])
  assert.deepEqual(metafile.outputs['out/cdn.js'].imports,[
    {path:'out/media/cover.img',kind:'file-loader'},{path:'out/media/item.txt#media',kind:'import-statement'},
  ])
  assert.equal(outputFiles.find(f=>f.path==='/out/cdn.css').text,'/* cdn.css */\na {\n  background: url("/cdn/media/cover.img?x");\n}\n')
  const js=outputFiles.find(f=>f.path==='/out/cdn.js').text
  assert.ok(js.includes('"/cdn/media/cover.img?v=3"'))
  assert.ok(js.includes('"/cdn/media/item.txt#media"'))
})
