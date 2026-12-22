import assert from 'node:assert/strict'
import test from 'node:test'
import {buildSync, transformSync} from '../index.mjs'

const short = {minifyIdentifiers:true,mangleProps:/_$/}
for (const supported of [true,false]) {
  test('property and binding names share frequencies, object shorthand supported='+supported, () => {
    const source = 'export const zzzzzzz = ({longKey_}) => ({longKey_})'
    const options = {...short,supported:{'object-extensions':supported}}
    const expected = supported ? 'export const zzzzzzz = ({ z }) => ({ z });\n'
      : 'export const zzzzzzz = ({ z }) => ({ z: z });\n'
    const code = transformSync(source,options).code
    assert.equal(code, expected)
    const result = buildSync({...options,bundle:false,entryPoints:['app.js'],write:false,files:{'app.js':source}})
    assert.equal(result.outputFiles[0].text,expected)
    const run = Function(code.replace('export ', '') + 'return zzzzzzz')()
    assert.deepEqual(run({z:9}), {z:9})
  })
}

test('minified standalone entries allocate independently, a supplied cache still binds the graph', () => {
  const options = {...short,bundle:false,write:false,entryPoints:['one.js','two.js'],outdir:'out',
    files:{'one.js':'zzzzzzzz.data_=1', 'two.js':'kkkkkkkk.data_=2'}}
  assert.deepEqual(buildSync(options).outputFiles.map(x=>x.text),['zzzzzzzz.z = 1;\n','kkkkkkkk.k = 2;\n'])
  const cache = {data_:'p'}
  assert.deepEqual(buildSync({...options,mangleCache:cache}).outputFiles.map(x=>x.text),['zzzzzzzz.p = 1;\n','kkkkkkkk.p = 2;\n'])
  assert.deepEqual(cache,{data_:'p'})
})

test('reserved names and shorthand defaults stay distinct from lexical aliases', () => {
  const src = 'function zzzzzzz({value_=8}){return {value_,z:1}}return zzzzzzz({})'
  const {code} = transformSync(src,{...short, mangleCache:{value_:'p'}})
  assert.deepEqual(Function(code)(), {p:8,z:1})
  assert.throws(() => transformSync(src,{...short,mangleCache:{value_:'__proto__'}}), /Invalid mangle cache/)
})

const quoted = {mangleProps:/_$/,mangleQuoted:true,mangleCache:{read_:'k',other_:'q'}}
for (const minifySyntax of [false,true]) {
  test('only the result alternatives of a property expression are keys, syntax='+minifySyntax, () => {
    const source = `
      const events=[], obj={read_:7,other_:9}
      function record(s){events.push(s);return "k"}
      const a = obj[record("read_"),"read_"]
      const b = obj?.[record("other_") ? "read_" : "other_"]
      const c = obj[record("read_")]
      const d = (record("read_"), "read_") in obj
      const e = (record("other_") ? "other_" : "read_") in obj
      const f = obj[(record("other_") ? (record("read_"), "other_") : "read_")]
      const {[(record("other_"),"other_")]:g} = obj
      return [a,b,c,d,e,f,g,events,["read_"],obj["read_"+"!"]]
    `
    const {code} = transformSync(source,{...quoted,minifySyntax})
    assert.deepEqual(Function(code)(), [7,7,7,true,true,9,9,
      ['read_','other_','read_','read_','other_','other_','read_','other_'],['read_'],undefined])
  })
}

test('quoted keys excluded from mangling stay separate through syntax shortening', () => {
  const src = `
    const item_ = 2
    class Box {"item_"=1}
    const obj = {"item_":item_}
    const {"item_":key}=obj
    return [new Box()["item_"],key,obj.item_,obj["item_"],Object.keys(obj)]
  `
  const {code}=transformSync(src,{mangleProps:/_$/, minifySyntax:true})
  assert.deepEqual(Function(code)(),[1,2,undefined,2,['item_']])
})

test('only literal references become dot properties', () => {
  const {code} = transformSync('obj["read_"]; obj?.["other_"]; ({"read_":x, ["other_"]:y})',quoted)
  assert.equal(code,'obj.k;\nobj?.q;\n({ k: x, ["q"]: y });\n')
  const protectedNames = transformSync('const a = {["__proto__"]:7};return [a["__proto__"],Object.getPrototypeOf(a)===Object.prototype]',
    {...quoted,minifySyntax:true}).code
  assert.deepEqual(Function(protectedNames)(),[7,true])
})

test('adjacent let destructuring keeps evaluation order, scope and TDZ', () => {
  const options={minifySyntax:true,mangleProps:/_$/}
  const src='let value=read();let {field_:item}=value;send(item)'
  const {code}=transformSync(src,options)
  assert.equal(code,'let value = read(), { a: item } = value;\nsend(item);\n')
  const events=[]
  Function('read','send',code)(()=>{events.push('read');return {get a(){events.push('get');return 3}}},n=>events.push(n))
  assert.deepEqual(events,['read','get',3])
  const tdz=transformSync('let x=y;let {y}=data;return [x,y]',options).code
  assert.throws(()=>Function('data',tdz)({y:7}),ReferenceError)
  const inner=transformSync('let x=42;{let {x}=data;send(x)}return x',options).code
  assert.equal(Function('data','send',inner)({x:1},n=>assert.equal(n,1)),42)
})

test('annotated literal keys shorten after allocation without losing template evaluation', () => {
  const options={...quoted,minifySyntax:true}
  const code=transformSync(`
    const obj = {[/* @__KEY__ */ "read_"]:42}
    send(obj[/* @__KEY__ */ "read_"], \`\${tick()}.\${/* @__KEY__ */ "read_"}\`)
  `,options).code
  let value, calls=0
  Function('send','tick',code)((...args)=>{value=args},()=>++calls)
  assert.deepEqual(value,[42,'1.k'])
  assert.equal(calls,1)
  assert.match(code,/obj\.k/)
  assert.match(code,/\`\$\{tick\(\)\}\.k\`/)
})

test('the final key pass preserves tagged template boundaries, optional references and prototype data', () => {
  const options={...quoted,minifySyntax:true}
  const {code}=transformSync(`
    function tag(parts,x){return [parts.raw[0],x,parts.raw[1]]}
    const obj={[/* @__KEY__ */ "__proto__"]:3,read_:7}
    return [
      tag\`p.\${/* @__KEY__ */ "read_"}.z\`,
      \`p.\${/* @__KEY__ */ "read_"}\${/* @__KEY__ */ "read_"}\`,
      obj?.[/* @__KEY__ */ "read_"],
      obj["__proto__"],
      Object.getPrototypeOf(obj)===Object.prototype
    ]
  `, options)
  assert.deepEqual(Function(code)(),[['p.','k','.z'],'p.kk',7,3,true])
})
