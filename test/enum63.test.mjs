import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const compact={minifyWhitespace:true,minifySyntax:true}
const compile=(source,supported={},extra={})=>transformSync(source,{loader:'ts',...compact,supported,...extra}).code
const nested='function read(){enum Mode { Off, On, Owner=Mode } return Mode}'
const namespace='namespace Lib {export namespace Util {report(Lib, Util)}}'

test('enum initializers compact the parameter and preserve the identity of the returned table',()=>{
  assert.equal(compile('enum Mode { Off, On, Owner=Mode } use(Mode)'),
    'var Mode=(Mode2=>(Mode2[Mode2.Off=0]="Off",Mode2[Mode2.On=1]="On",Mode2[Mode2.Owner=Mode2]="Owner",Mode2))(Mode||{});use(Mode);\n')
  assert.equal(compile(nested),
    'function read(){let Mode;return(Mode2=>(Mode2[Mode2.Off=0]="Off",Mode2[Mode2.On=1]="On",Mode2[Mode2.Owner=Mode2]="Owner"))(Mode||={}),Mode}\n')
  assert.equal(compile(nested,{arrow:false}),
    'function read(){let Mode;return function(Mode2){Mode2[Mode2.Off=0]="Off",Mode2[Mode2.On=1]="On",Mode2[Mode2.Owner=Mode2]="Owner"}(Mode||={}),Mode}\n')
  for(const flags of [{},{arrow:false},{'logical-assignment':false},{arrow:false,'logical-assignment':false}]){
    const code=compile(nested,flags,{minifyIdentifiers:true})
    const read=Function(code+'return read')()
    const value=read()
    assert.deepEqual([value.Off,value.On,value[1],value.Owner===value,value===read()],[0,1,'On',true,false])
    if(flags.arrow===false)assert.doesNotMatch(code,/=>/)
    if(flags['logical-assignment']===false)assert.doesNotMatch(code,/\|\|=/)
  }
})

test('nested namespace activation selects the requested syntax and reuses both objects',()=>{
  assert.equal(compile(namespace),
    'var Lib;(Lib2=>{let Util;(Util2=>report(Lib2,Util2))(Util=Lib2.Util||={})})(Lib||={});\n')
  assert.equal(compile(namespace,{'logical-assignment':false}),
    'var Lib;(Lib2=>{let Util;(Util2=>report(Lib2,Util2))(Util=Lib2.Util||(Lib2.Util={}))})(Lib||(Lib={}));\n')
  assert.equal(compile(namespace,{arrow:false}),
    'var Lib;(function(Lib2){let Util;(function(Util2){report(Lib2,Util2)})(Util=Lib2.Util||={})})(Lib||={});\n')
  for(const flags of [{},{arrow:false},{'logical-assignment':false}]){
    const rows=[]
    Function('report',compile(namespace+';'+namespace,flags,{minifyIdentifiers:true}))((a,b)=>rows.push([a,b]))
    assert.equal(rows.length,2)
    assert.equal(rows[0][0],rows[1][0])
    assert.equal(rows[0][1],rows[1][1])
    assert.equal(rows[0][0].Util,rows[0][1])
  }
})

test('namespace object activation honors getters, setters and evaluation order',()=>{
  const source='class Lib {} let n=0,seen=[]; Object.defineProperty(Lib,"Util",{get(){seen.push("get");return n},set(v){seen.push("set");n=v}});'+namespace+';'+namespace+';return seen'
  for(const flags of [{},{arrow:false},{'logical-assignment':false}]){
    const log=Function('report',compile(source,flags))(()=>{})
    assert.deepEqual(log,['get','set','get'])
  }
})

test('closure conversion preserves lexical arguments, sequence bodies and return ASI',()=>{
  for(const flags of [{},{arrow:false},{'logical-assignment':false}]){
    const source='function f(x){enum E{A=arguments[0]}return E.A} return f(7)'
    assert.equal(Function(compile(source,flags))(),7)
    assert.equal(Function(compile('function f(){enum E{A}return\n E}return f()',flags))(),undefined)
    const log=[]
    Function('add',compile('namespace N{add(1),add(2)}namespace N{add(3);add(4)}',flags))(x=>log.push(x))
    assert.deepEqual(log,[1,2,3,4])
    assert.throws(()=>compile('enum Bad { A=1 B=2 }',flags),SyntaxError)
  }
})

test('identifier frequency uses original TS tokens and ignores comment contents',()=>{
  const source='enum Long { A, B, C=Long }'
  const expected='var Long=(e=>(e[e.A=0]="A",e[e.B=1]="B",e[e.C=e]="C",e))(Long||{});\n'
  for(const input of [source,'/* zzzzzzzzzzzz */ '+source]){
    assert.equal(compile(input,{},{minifyIdentifiers:true}),expected)
    const output=buildSync({entryPoints:['entry.ts'],files:{'entry.ts':input},bundle:false,write:false,minify:true,minifyIdentifiers:true})
    assert.equal(output.outputFiles[0].text,expected)
  }
})

test('a leading TS assertion only erases the type, including inside a merged namespace',()=>{
  const source='namespace Lib{<number>send(1);<any>{[send(2)]:send(3),x:send(4)}} namespace Lib{<unknown>send(5)}'
  for(const options of [{},{minify:true},{minify:true,supported:{arrow:false}}]){
    const code=transformSync(source,{loader:'ts',...options}).code
    const events=[]
    Function('send',code)(n=>events.push(n))
    assert.deepEqual(events,[1,2,3,4,5])
    assert.doesNotMatch(code,/<(number|any|unknown)>/)
  }
})
