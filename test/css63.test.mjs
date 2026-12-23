import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const split={bundle:true,format:'esm',write:false,outdir:'out',splitting:true,metafile:true}

test('standalone CSS entries keep shared JS in native chunks and list every contributing stylesheet',()=>{
  const files={
    'a.js':'import shared from "./thing"; export const left=shared()+1',
    'b.js':'import shared from "./thing"; export const right=shared()+2',
    'thing.js':'export default function() { return 40 }',
    'x.css':'@import "./base.css";.x{color:red}',
    'y.css':'@import "./base.css";.y{color:blue}',
    'base.css':'body{color:black}',
  }
  const result=buildSync({...split,files,entryPoints:['a.js','x.css','y.css','b.js'],chunkNames:'shared'})
  assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/a.js','/out/b.js','/out/shared.js','/out/x.css','/out/y.css'])
  const [a,b,shared,x,y]=result.outputFiles
  assert.equal(a.text,'import {\n  thing_default\n} from "./shared.js";\n\n// a.js\nconst left = thing_default() + 1;\nexport {\n  left\n};\n')
  assert.match(b.text,/const right = thing_default\(\) \+ 2;/)
  assert.equal(shared.text,'// thing.js\nfunction thing_default() {\n  return 40;\n}\n\nexport {\n  thing_default\n};\n')
  assert.equal(x.text,'/* base.css */\nbody {\n  color: black;\n}\n\n/* x.css */\n.x {\n  color: red;\n}\n')
  assert.match(y.text,/body \{\n  color: black;\n\}\n\n\/\* y.css \*\/\n\.y \{\n  color: blue;/)
  assert.deepEqual(result.metafile.outputs['out/shared.js'].exports,['thing_default'])
  assert.deepEqual(result.metafile.outputs['out/x.css'].inputs,{'x.css':{bytesInOutput:21},'base.css':{bytesInOutput:25}})
  assert.deepEqual(result.metafile.outputs['out/y.css'].inputs,{'y.css':{bytesInOutput:22},'base.css':{bytesInOutput:25}})
})

test('an independent CSS entry does not block an asynchronous ES module',async()=>{
  const files={'app.js':'export const value=await Promise.resolve(42)','base.css':'button{color:red}'}
  const result=buildSync({...split,entryPoints:['base.css','app.js'],files})
  assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/app.js','/out/base.css'])
  const app=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
  assert.equal(app.value,42)
  assert.equal(result.outputFiles[1].text,'/* base.css */\nbutton {\n  color: red;\n}\n')
})

test('standalone CSS splitting tracks shared URLs once and still rejects duplicate entries',()=>{
  const files={'one.css':'@import "./base.css";','two.css':'@import "./base.css";',
    'base.css':'body{background:url("./cover.img")}','cover.img':'cover'}
  const opts={...split,files,loader:{'.img':'file'},assetNames:'media/[name]',outExtension:{'.css':'.style'}}
  const result=buildSync({...opts,entryPoints:['one.css','two.css']})
  assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/media/cover.img','/out/one.style','/out/two.style'])
  for(const name of ['one','two']){
    const output=result.metafile.outputs['out/'+name+'.style']
    assert.ok(output.inputs['base.css'].bytesInOutput>0)
    assert.deepEqual(output.imports,[{kind:'url-token',path:'out/media/cover.img'}])
    assert.ok(result.outputFiles.find(f=>f.path==='/out/'+name+'.style').text.includes('url("./media/cover.img")'))
  }
  assert.throws(()=>buildSync({...opts,entryPoints:['one.css','one.css']}),/Duplicate splitting entry point/)
})

test('an explicit stylesheet and a JS entry can share CSS module bindings',async()=>{
  const files={'app.js':'import {name} from "./design.module.css";export const className=name',
    'design.module.css':'.name{color:red}'}
  const result=buildSync({...split,files,entryPoints:['design.module.css','app.js']})
  assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/app.js','/out/app.css','/out/design.module.css'])
  const [js,side,entry]=result.outputFiles
  const mod=await import('data:text/javascript,'+encodeURIComponent(js.text))
  assert.equal(mod.className,'design_name')
  assert.equal(side.text,'/* design.module.css */\n.design_name {\n  color: red;\n}\n')
  assert.equal(entry.text,side.text)
  assert.equal(result.metafile.outputs['out/app.js'].cssBundle,'out/app.css')
  assert.equal(result.metafile.outputs['out/design.module.css'].entryPoint,'design.module.css')
})

function modules(source) {
  const files={'entry.js':source,'style.module.css':'.foo{color:#112}.bar{color:#334}.baz{color:#556}'}
  const result=buildSync({files,entryPoints:['entry.js'],bundle:true,format:'esm',write:false,outdir:'out',minifyIdentifiers:true})
  assert.deepEqual(result.warnings,[])
  return result.outputFiles[0].text
}

test('CSS exports account for the implicit module slot and repeated use in character ranking',()=>{
  assert.equal(modules('import {foo,bar} from "./style.module.css"; console.log(foo,bar)'),
    '// style.module.css\nvar r = "o";\nvar l = "c";\n\n// entry.js\nconsole.log(r, l);\n')
  assert.equal(modules('import {foo,bar} from "./style.module.css"; console.log(foo,foo,foo,bar)'),
    '// style.module.css\nvar o = "o";\nvar l = "c";\n\n// entry.js\nconsole.log(o, o, o, l);\n')
  assert.equal(modules('import {foo} from "./style.module.css"; console.log(foo)'),
    '// style.module.css\nvar o = "o";\n\n// entry.js\nconsole.log(o);\n')
})

test('namespace properties retain their source frequency and default keys',()=>{
  assert.equal(modules('import * as classes from "./style.module.css"; console.log(classes.foo,classes.default.bar)'),
    '// style.module.css\nvar s = "o";\nvar l = {\n  foo: s,\n  bar: "c",\n  baz: "l"\n};\n\n// entry.js\nconsole.log(s, l.bar);\n')
})

test('minified CSS imports avoid free names even when those letters are most frequent',()=>{
  const code=modules('import {foo,bar} from "./style.module.css"; console.log(o,foo,r,bar)')
  const values=[]
  Function('console','o','r',code)({log:(...args)=>values.push(...args)},7,8)
  assert.deepEqual(values,[7,'o',8,'c'])
})

test('Unicode aliases and large original sheets never displace the generated JavaScript',()=>{
  for(const comment of ['/* 🪴 */','/*'+'x'.repeat(135000)+'*/']){
    const files={'entry.js':comment+'import {foo as 颜色} from "./left.module.css"; import {bar} from "./right.module.css"; console.log(颜色,bar)',
      'left.module.css':'\uFEFF'+comment+'.foo{color:#112}','right.module.css':'.bar{color:#334}'}
    const result=buildSync({files,entryPoints:['entry.js'],bundle:true,format:'esm',write:false,outdir:'out',minifyIdentifiers:true})
    const values=[]
    Function('console',result.outputFiles[0].text)({log:(...args)=>values.push(...args)})
    assert.deepEqual(values,['o','c'])
    assert.match(result.outputFiles[1].text,/\.o \{\n  color: #112;/)
    assert.match(result.outputFiles[1].text,/\.c \{\n  color: #334;/)
  }
})

test('CSS source order breaks ties between exports independently of import order',()=>{
  assert.equal(modules('import {bar as zzz,foo} from "./style.module.css"; console.log(zzz,foo)'),
    '// style.module.css\nvar r = "o";\nvar l = "c";\n\n// entry.js\nconsole.log(l, r);\n')
})
