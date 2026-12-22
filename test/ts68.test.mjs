import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const ts=(src,opts={})=>transformSync(src,{loader:'ts',treeShaking:true,...opts}).code
const exec=(src,opts)=>Function(ts(src,opts))()
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('TS enum constants compose number operations, string conversion and template substitutions',()=>{
  const src='enum Shape { N=1+3, Tag="box", A=`a${N}:${Shape.Tag}:${2*3-1}`, B=`v${Shape["N"]}`, C=""+NaN, D=""+Infinity, E=""+-Infinity, F=""+-0 } send(Shape.A,Shape.B,Shape.C,Shape.D,Shape.E,Shape.F)'
  assert.equal(ts(src),'send("a4:box:5" /* A */, "v4" /* B */, "NaN" /* C */, "Infinity" /* D */, "-Infinity" /* E */, "0" /* F */);\n')
  assert.equal(ts('enum Label {A=""+null,B=""+true,C=""+false,D=""+123n}send(Label.A,Label.B,Label.C,Label.D)'),
    'send("null" /* A */, "true" /* B */, "false" /* C */, "123" /* D */);\n')
  assert.equal(ts('enum Label {A=`v${`v${3}`}`}send(Label.A)'),'send("vv3" /* A */);\n')
})

test('runtime string members keep one-way maps while other keys remain constant',()=>{
  const src='enum Unit { A=""+1, B=""+1.25, C=""+1_000_000_000_000 }'
  const code=ts(src+'send(Unit.A,Unit.B,Unit.C)')
  assert.match(code,/send\("1" \/\* A \*\/, Unit\.B, Unit\.C\);/)
  assert.deepEqual(exec(src+'return [Unit.A,Unit.B,Unit.C,Unit["1.25"],Unit["1000000000000"]]'),['1','1.25','1000000000000',undefined,undefined])
  for(const minify of [false,true]){
    assert.deepEqual(exec('let n=0;enum E { A=`a${++n}`, B=`b${++n}` } return [E.A,E.B,n,E.a1]',{minify}),['a1','b2',2,undefined])
    assert.deepEqual(exec('function read(Infinity,NaN){enum E { A=""+Infinity, B=""+NaN } return [E.A,E.B]}return read(4,5)',{minify}),['4','5'])
    assert.throws(()=>exec('enum E {A=`v${Symbol()}`}return E.A',{minify}),TypeError)
  }
})

test('merged exported enums share constant members after their final declaration',async()=>{
  const code=ts('export enum Color { Red=3 } export enum Color { Blue=Red+1 } export const values=[Color.Red,Color["Blue"]]')
  assert.match(code,/values = \[3 \/\* Red \*\/, 4 \/\* Blue \*\/\]/)
  const api=await load(code)
  assert.deepEqual(api.values,[3,4])
  assert.equal(api.Color[3],'Red')
  assert.equal(api.Color[4],'Blue')
  const early=await load(ts('export enum Color{Red=3} export const before=Color.Blue;export enum Color{Blue=7}'))
  assert.equal(early.before,undefined)
  const changed=await load(ts('export enum A{X=2} const alias=A;export enum A{Y=4} alias.X=7;export const result=A.X'))
  assert.equal(changed.result,7)
})

test('nested namespace and enum siblings resolve relative, absolute and indexed member reads',()=>{
  const src='namespace UI {export enum Unit { Value=6 }} namespace UI {export enum Axis { X=UI.Unit.Value,Y=Axis.X*2,Z=Axis["Y"]+3 }} namespace UI {export enum Axis{Last=Z+1} send(Unit.Value, UI.Unit.Value, UI["Unit"]["Value"],Axis.Last,UI.Axis.Last)}'
  const code=ts(src)
  assert.match(code,/send\(6 \/\* Value \*\/, 6 \/\* Value \*\/, 6 \/\* Value \*\/, 16 \/\* Last \*\/, 16 \/\* Last \*\/\)/)
  let values
  Function('send',code)((...v)=>{values=v})
  assert.deepEqual(values,[6,6,6,16,16])
})

test('JSX members and fragments preserve enum receiver calls and fold the tag value',()=>{
  const code=ts('namespace UI.Parts { export enum Tag { Div="div" } } namespace UI.Parts { send(<UI.Parts.Tag.Div/>) }',{loader:'tsx'})
  assert.match(code,/React\.createElement\("div" \/\* Div \*\/, null\)/)
  const fragment=ts('export enum React { Fragment="section" } send(<>ok</>)',{loader:'tsx'})
  assert.match(fragment,/React\.createElement\("section" \/\* Fragment \*\/, null, "ok"\)/)
})

test('namespace writes and escaped receivers prevent substitution through any spelling',()=>{
  const head='namespace UI {export enum Item{Value=1}}'
  for(const [mutation,expected] of [
    ['namespace UI.Item {export let Value=6}',6],
    ['({x:UI.Item.Value}={x:7});',7],
    ['(UI.Item.Value)++;',2],
    ['const ptr=UI["Item"];ptr.Value=9;',9],
    ['const root=UI;root.Item.Value=8;',8],
    ['delete (UI.Item.Value);',undefined],
    ['UI.Item.Value=13;',13],
  ]){
    const result=[]
    const code=ts(head+mutation+'namespace UI {send(Item.Value,UI.Item.Value)}')
    Function('send',code)((...v)=>result.push(v))
    assert.deepEqual(result,[[expected,expected]])
  }
  const shadow=ts(head+'namespace UI { let Item={Value:4};send(Item.Value) }')
  let seen
  Function('send',shadow)(v=>{seen=v})
  assert.equal(seen,4)
})

test('authored pure calls can return the original object in a TSX file',()=>{
  const src='enum Flag { Yes=1 }const p=/* @__PURE__ */ Flag.valueOf();p.Yes=9;send(Flag.Yes);'
  for(const jsx of ['', 'send(<tag />)']){
    const logs=[]
    Function('send','React',ts(src+jsx,{loader:'tsx'}))(v=>logs.push(v),{createElement(){return 4}})
    assert.equal(logs[0],9)
  }
})
