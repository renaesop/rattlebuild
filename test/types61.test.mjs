import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const compile=(source,options={})=>transformSync(source,{loader:'ts',...options}).code
const tsx=(source,options={})=>compile(source,{loader:'tsx',...options})

test('TSX keeps function type heads in type grammar and fragments in expressions',()=>{
  for(const jsx of ['transform','preserve']){
    assert.throws(()=>tsx('type Factory = <>() => number',{jsx}),e=>{
      assert.equal(e.errors.length,1)
      assert.equal(e.errors[0].text,'Expected identifier but found ">"')
      assert.equal(e.errors[0].location.column,16)
      return true
    })
    assert.equal(tsx('type Read = <T>(x: T) => T;const value=1',{jsx}),'const value = 1;\n')
    assert.equal(tsx('let read: <T>(x:T)=>T',{jsx}),'let read;\n')
    assert.match(tsx('const v=<><span/></>',{jsx}),jsx==='preserve'?/<span/:/React\.Fragment/)
    assert.match(tsx('type\nView = <><i/></>',{jsx}),/^type;\nView = /)
  }
})

test('TSX generic arrow lookahead permits one leading const modifier before a parameter',()=>{
  assert.throws(()=>tsx('<const const K,>(v:K)=>v'),e=>{
    assert.equal(e.errors[0].text,'Expected ">" but found ","')
    assert.equal(e.errors[0].location.column,14)
    return true
  })
  assert.throws(()=>tsx('<const const Key extends Value>() => {}'),e=>{
    assert.equal(e.errors.length,2)
    assert.equal(e.errors[0].text,'The character ">" is not valid inside a JSX element')
    assert.equal(e.errors[1].text,'Unexpected end of file before a closing "const" tag')
    return true
  })
  assert.equal(tsx('<const Key,>(v:Key)=>v'),'(v) => v;\n')
  assert.equal(tsx('const first=<const A, const B>(x:A,y:B)=>x'),'const first = (x, y) => x;\n')
})

test('a reserved word with escapes cannot act as a variance modifier',()=>{
  const input=String.raw`interface Box<\u0069n T> {}`
  assert.throws(()=>compile(input),e=>{
    assert.equal(e.errors[0].text,String.raw`Expected identifier but found "\\u0069n"`)
    assert.equal(e.errors[0].location.column,14)
    return true
  })
  assert.equal(compile('interface Box<in X> {}; let value: Box<string>'),'let value;\n')
  assert.equal(compile(String.raw`obj.\u0069n`),'obj.in;\n')
})

test('non-null assertions following a new target require TypeScript and cannot cross a line break',()=>{
  assert.throws(()=>compile('new lib.Item!()',{loader:'js'}),e=>{
    assert.equal(e.errors[0].text,'Unexpected "!"')
    assert.equal(e.errors[0].location.column,12)
    return true
  })
  assert.equal(compile('new lib.Item!()'),'new lib.Item();\n')
  assert.equal(compile('new Item\n!flag',{loader:'js'}),'new Item();\n!flag;\n')
})

test('a trailing object comma disappears with satisfies, while array holes stay',()=>{
  const src='const settings = {red: {r: 0,},} satisfies Record<string,Color>;'
  assert.equal(compile(src),'const settings = { red: { r: 0 } };\n')
  const code=compile('return [{key:1,},,] satisfies unknown[]')
  const values=Function(code)()
  assert.equal(values.length,2)
  assert(!Object.hasOwn(values,1))
  assert.equal(values[0].key,1)
})

test('an object can be an ungrouped conditional arm but needs grouping in an arrow body',()=>{
  for(const loader of ['ts','js']){
    assert.equal(compile('ready ? (({value})) : other',{loader}),'ready ? { value } : other;\n')
    assert.equal(compile('ok ? ({}) : 2',{loader,target:'es2015'}),'ok ? {} : 2;\n')
    const fn=Function(compile('return v=>({k:v?({x:1}):({y:2})})',{loader}))()
    assert.deepEqual(fn(false),{k:{y:2}})
    assert.deepEqual(fn(true),{k:{x:1}})
  }
})

test('nested type applications erase around identifiers without breaking references or relational operators',()=>{
  assert.equal(compile('(factory<Box>)<Value>'),'factory;\n')
  assert.equal(compile('obj?.member<+count>(limit)'),'obj?.member < +count > limit;\n')
  const fn=Function(compile('return obj => (obj.read<unknown>)<number>()'))()
  assert.equal(fn({x:42,read(){return this.x}}),42)
  assert.equal(compile('a < b + c > (d)'),'a < b + c > (d);\n')
})

test('a runtime import referenced only in an unreachable arm still evaluates its module',async()=>{
  for(const item of ['entry','{n as entry}','* as entry']){
    assert.equal(compile('import '+item+' from "library";if(false) consume(entry)'),
      'import "library";\nif (false) consume(entry);\n')
  }
  const path='data:text/javascript,'+encodeURIComponent('throw new Error("evaluated"); export const n=17')
  const src='import {n} from "'+path+'";if (false) consume(n)'
  await assert.rejects(import('data:text/javascript,'+encodeURIComponent(compile(src))),{message:'evaluated'})
  assert.match(compile('import {a,b} from "lib";if(false){f(a)}else{f(b)}'),/^import \{ b \} from "lib";/)
  assert.match(compile('import {a,b,c} from "lib";if(true)if(false)f(a);else f(b);else f(c);'),
    /^import \{ b \} from "lib";/)
  assert.match(compile('import x from "lib";if(false)f(x);else f(x)'),/^import x from "lib";/)
  assert.match(compile('import x from "lib";if(false)f(x);eval("x")'),/^import x from "lib";/)
  assert.match(compile('import x from "lib";if(false)f(x)',{tsconfigRaw:{compilerOptions:{verbatimModuleSyntax:true}}}),/^import x from "lib";/)
  assert.equal(compile('import {Type} from "lib"; if(false){let x:Type}').includes('import'),false)
})

test('assignment fields follow esbuild when a derived constructor omits super',()=>{
  const run=src=>Function(compile(src,{tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}))()
  const base='class Base{};class Derived extends Base{field=1;constructor(){'
  assert.deepEqual(run('let events=[];'+base+'events.push("body")}}'+
    'try{new Derived()}catch(e){events.push(e.name)}return events'),['ReferenceError'])
  assert.throws(()=>run(base+'return {answer:42}}}return new Derived'),ReferenceError)
  assert.deepEqual(run('const seen=[];class Base{constructor(n){seen.push(n)}}'+
    'class Derived extends Base{constructor(public x=9){if(false)super(1);super(2)}}'+
    'return [new Derived().x,...seen]'),[9,2])
})
