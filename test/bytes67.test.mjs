import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

function options(source,extra={}) {
  const files={'main.js':source,'raw.mjs':Uint8Array.of(251,255,0,127)}
  return {files,entryPoints:['main.js'],bundle:true,write:false,format:'esm',...extra}
}

test('byte attributes override the extension before parsing for static and glob imports',()=>{
  const direct=options('import data from "./raw.mjs" with {type:"bytes"}; take(data)')
  const printed='// raw.mjs\nvar raw_default = Uint8Array.fromBase64("+/8Afw==");\n\n// main.js\ntake(raw_default);\n'
  assert.equal(printBundle(direct).outputFiles[0].text,printed)
  assert.equal(buildSync({...direct,target:'node25'}).outputFiles[0].text,printed)
  for(const override of [{target:'node22'},{supported:{'from-base64':false}}]){
    assert.equal(printBundle({...direct,...override}).outputFiles[0].text,
      '// raw.mjs\nvar raw_default = new Uint8Array([251, 255, 0, 127]);\n\n// main.js\ntake(raw_default);\n')
  }
  const glob=options('take(x=>import("./raw"+x,{with:{type:"bytes"}}))')
  assert.equal(printBundle(glob).outputFiles[0].text,
    '// raw.mjs\nvar require_raw = __commonJS({\n  "raw.mjs"(exports, module) {\n'+
    '    module.exports = Uint8Array.fromBase64("+/8Afw==");\n  }\n});\n\n'+
    '// import("./raw*") in main.js\nvar globImport_raw = __glob({\n'+
    '  "./raw.mjs": () => Promise.resolve().then(() => __toESM(require_raw()))\n});\n\n'+
    '// main.js\ntake((x) => globImport_raw("./raw" + x));\n')
  assert.throws(()=>buildSync(options('import {length} from "./raw.mjs" with {type:"bytes"}; take(length)')),
    /Missing export length/)
})

test('the oldest selected engine and explicit overrides control binary emission',()=>{
  const input=Uint8Array.of(0,255)
  const native='module.exports = Uint8Array.fromBase64("AP8=");\n'
  const portable='module.exports = new Uint8Array([0,255]);\n'
  for(const [target,supported,expected] of [
    [undefined,undefined,portable],
    ['esnext',undefined,native],
    [['node25','chrome140','safari18.2'],undefined,native],
    [['deno2.5','firefox133'],{arrow:false},native],
    [['node25','node24'],undefined,portable],
    [['chrome140','safari18.1'],undefined,portable],
    ['es2025',undefined,portable],
    ['node25',{'from-base64':false},portable],
    ['node22',{'from-base64':true},native],
  ]) {
    assert.equal(transformSync(input,{loader:'binary',target,supported}).code,expected)
    const entry={stdin:{contents:input,loader:'binary'},write:false,target,supported}
    assert.equal(buildSync(entry).outputFiles[0].text,expected)
  }
})

test('literal and glob imports share one exact-sized default and reject missing files',async()=>{
  for(const target of [undefined,'node22','node25']) {
    const source='import a from "./raw.mjs" with {type:"bytes"};'+
      'take([a,x=>import("./raw"+x,{with:{type:"bytes"}}),()=>import("./raw.mjs",{with:{type:"bytes"}})])'
    const setup=options(source,{target})
    const code=buildSync(setup).outputFiles[0].text
    if(target==='node25') assert.ok(code.includes('module.exports = Uint8Array.fromBase64("+/8Afw==");'))
    else assert.doesNotMatch(code,/fromBase64/)
    let api
    // Exercise the native decoder where available without patching older hosts.
    const intrinsic=target!=='node25' || Uint8Array.fromBase64 ? Uint8Array :
      {fromBase64:s=>Uint8Array.from(Buffer.from(s,'base64'))}
    Function('take','Uint8Array',code)(value=>{api=value},intrinsic)
    const [data,glob,direct]=api
    assert.deepEqual(data,Uint8Array.of(251,255,0,127))
    assert.equal(data.buffer.byteLength,4)
    const ns=await glob('.mjs')
    assert.deepEqual(Object.keys(ns),['default'])
    assert.equal(ns.default,data)
    assert.equal(await direct(),ns)
    await assert.rejects(glob('.missing'),/Module not found in bundle: \.\/raw\.missing/)
    assert.equal(await glob('.mjs'),ns)
  }
})

test('binary loader preserves an empty input and encodes a leading BOM as data',()=>{
  const setup=options('import a from "./zero.bin";import b from "./word.bin";take([a,b])',
    {loader:{'.bin':'binary'},target:'chrome140'})
  setup.files['zero.bin']=''
  setup.files['word.bin']='\uFEFFé'
  assert.equal(buildSync(setup).outputFiles[0].text,
    '// zero.bin\nvar zero_default = Uint8Array.fromBase64("");\n\n'+
    '// word.bin\nvar word_default = Uint8Array.fromBase64("77u/w6k=");\n\n'+
    '// main.js\ntake([zero_default, word_default]);\n')
})
