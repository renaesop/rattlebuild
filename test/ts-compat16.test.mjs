import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from '../index.mjs'

const ts=(source,options={})=>transformSync(source,{loader:'ts',...options}).code
const tsx=(source,options={})=>ts(source,{loader:'tsx',...options})
const hint="TypeScript's TSX syntax interprets arrow functions with a single generic type parameter as an opening JSX element. If you want it to be interpreted as an arrow function instead, you need to add a trailing comma after the type parameter to disambiguate:"

test('TSX text rejects unescaped > and } while JSX retains warnings and fixes',()=>{
  for(const [source,offset,char,fix] of [
    ['<box>></box>',5,'>',"{'>'}"],
    ['<box>{1}}</box>',8,'}',"{'}'}"],
  ]){
    const text='The character "'+char+'" is not valid inside a JSX element'
    for(const jsx of ['automatic','transform','preserve']){
      assert.throws(()=>tsx(source,{jsx}),e=>{
        assert.equal(e.errors.length,1)
        const item=e.errors[0]
        assert.equal(item.text,text)
        assert.equal(item.location.column,offset)
        assert.equal(item.location.suggestion,fix)
        assert.equal(item.notes[0].text,'Did you mean to escape it as "'+fix+'" instead?')
        return true
      })
      const warnings=transformSync(source,{loader:'jsx',jsx}).warnings
      assert.equal(warnings.length,1)
      assert.equal(warnings[0].text,text)
    }
  }
  assert.equal(tsx('<box>&gt;&#125;</box>'),'/* @__PURE__ */ React.createElement("box", null, ">}");\n')
})

test('a TSX generic arrow hint points to the ambiguous tag and survives nested type names',()=>{
  for (const jsx of ['automatic','transform','preserve']) {
    assert.throws(()=>tsx('(<Item>(value: Box<U>) => {})',{jsx}),e=>{
      assert.equal(e.errors.length,2)
      const [arrow,close]=e.errors
      assert.equal(arrow.text,'The character ">" is not valid inside a JSX element')
      assert.equal(arrow.notes[0].text,hint)
      assert.equal(arrow.notes[0].location.column,1)
      assert.equal(arrow.notes[0].location.length,6)
      assert.equal(close.text,'Unexpected end of file before a closing "U" tag')
      return true
    })
    assert.throws(()=>tsx('<Panel mode>(a) => {}</Panel>',{jsx}),e=>{
      assert.equal(e.errors[0].notes[0].location,null)
      return true
    })
  }
  assert.equal(tsx('const id=<Item,>(value: Item)=>value'),'const id = (value) => value;\n')
  assert.equal(tsx('const id=<Item extends Box>(value: Item)=>value'),'const id = (value) => value;\n')
  assert.throws(()=>tsx('const item=<View<Props>=>'),{message:'Expected ">" but found "=>"'})
})

test('typed arrow return types leave the right colon for each enclosing conditional',()=>{
  assert.equal(ts('v = outer ? inner ? a : (b = c) : d => e'),
    'v = outer ? inner ? a : b = c : (d) => e;\n')
  assert.equal(ts('v = outer ? inner ? (x = y): Result => x : (b = c) : d => e'),
    'v = outer ? inner ? (x = y) => x : b = c : (d) => e;\n')
  assert.equal(ts('v = outer ? inner ? (x = y): Result => x : (b = c) : (t = y): Result => t'),
    'v = outer ? inner ? (x = y) => x : b = c : (t = y) => t;\n')
  assert.equal(ts('v = outer ? f((p): Result => p) : other'),
    'v = outer ? f((p) => p) : other;\n')
  assert.throws(()=>ts('v = outer ? inner ? (x): Result => x : y'),SyntaxError)
})

test('removing TS groups respects precedence, evaluation order and sequence expressions',()=>{
  assert.equal(ts('test ? (x + y) : (y - z)'),'test ? x + y : y - z;\n')
  assert.equal(ts('((value) ? (value as Item) : null)'), 'value ? value : null;\n')
  assert.equal(ts('v = (flag ? (x = y) : {key:z})'),'v = flag ? x = y : { key: z };\n')
  assert.equal(ts('const item=(read<T, U>(input))'),'const item = read(input);\n')
  assert.equal(ts('v = flag ? (a, b) : (c, d)'), 'v = flag ? (a, b) : (c, d);\n')
  const source=`
    let b = 0, c = 7
    const read = (outer,inner) => outer ? inner ? 1 : (b = c) : n => n + 10
    return [read(false,true)(2), b, read(true,false), b, false ? 0 : (b + c) * 3]
  `
  for(const minify of [false,true]) assert.deepEqual(Function(ts(source,{minify}))(),[12,0,7,7,42])
})

test('TSX lookahead skips type comments and gives an earlier arrow error priority over a later lexical error',()=>{
  assert.equal(tsx('const id=<Value /* > */,>(x:Value)=>x'),'const id = (x) => x;\n')
  assert.equal(tsx('const id=<A extends /* tag */ Shape>(x:A)=>x'),'const id = (x) => x;\n')
  assert.equal(tsx('<View<Options /* > */>/>'),'/* @__PURE__ */ React.createElement(View, null);\n')
  assert.throws(()=>tsx('<Item extends Shape>(value) = {}</Item>'),{message:'Expected "=>" but found "="'})
  assert.throws(()=>tsx('const r=<T,>(x:T)=> /ab+'),{message:'Unterminated regular expression'})
  assert.equal(tsx('const r=<T,>(x:T)=> /ab+/.test(String(x))'),'const r = (x) => /ab+/.test(String(x));\n')
  assert.equal(tsx('const v=left < /x/.test(key)'),'const v = left < /x/.test(key);\n')
})

test('assignment and concise arrow bodies leave the enclosing conditional colon available',()=>{
  const src='let lhs=0;const pick=(flag:boolean)=>flag?lhs=(5):y=>y+1;'+
    'const map=(flag:boolean)=>flag?x=>(x):y=>y+2;'+
    'return [pick(false)(3),lhs,pick(true),lhs,map(true)(4),map(false)(4)]'
  for(const loader of ['ts','tsx'])for(const minify of [false,true]){
    const run=s=>Function(transformSync(s,{loader,minify}).code)()
    assert.deepEqual(run(src),[4,0,5,5,4,6])
    assert.equal(run('const call=x=>x+1;const f=true?(x):Num=>call<A,B>(x):fallback;return f(41)'),42)
    assert.equal(run('const f=true?(x):Num=>call<A,B>(x):fallback;return typeof f'), 'function')
    assert.throws(()=>transformSync('const f=true?(x):Num=>call<A,B>(x):',{loader,minify}),SyntaxError)
  }
})
