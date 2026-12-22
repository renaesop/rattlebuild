import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const code=(source,target,options={})=>transformSync(source,{target,...options}).code
const members=[
  'class Ticket { #count=40; get #current(){return this.#count} #add(n){this.#count+=n} read(){this.#add(2);return this.#current} }',
  'class Store { static #token=41; static get #value(){return this.#token} static #next(){return Store.#value+1} static saved=this.#next() }',
  'class Outer { #value=42; static pull=new Outer().#value; static #owns(o){return #value in o} static check(o){return this.#owns(o)} }',
  'class Guard { #key; access(o){return o.#key} }',
  'var failed=false;try {new Guard().access({})}catch(error){failed=error instanceof TypeError}',
  'capture([new Ticket().read(),Store.saved,Outer.pull,Outer.check({}),Outer.check(new Outer()),failed])',
].join('\n')

test('partial ES2015 engines lower private members without rejecting their native class syntax',()=>{
  for(const target of ['chrome49','chrome50','firefox45','firefox50','firefox52','edge13','edge17','safari10','ios10','node6','opera36']){
    for(const loader of ['js','ts']){
      const output=code(members,[target],{loader})
      const bundled=buildSync({target:[target],stdin:{contents:members,loader},bundle:true,write:false}).outputFiles[0].text
      for(const text of [output,bundled]){
        assert.doesNotMatch(text,/(?:\.|\s)#(?:count|current|next|token|key|value|add|owns)\b/)
        const seen=[]
        Function('capture',text)(v=>seen.push(v))
        assert.deepEqual(seen,[[42,42,42,false,true,true]],target+' '+loader)
      }
    }
  }
})

test('class, arrow, lexical declaration and generator support are independent',()=>{
  for(const target of ['chrome48','edge12','firefox44','safari9','node5','es5',['es2020','firefox44']]){
    assert.throws(()=>code('class X {}',target),/Transforming class syntax/)
  }
  for(const target of ['es5','es2015','chrome49','es2022']){
    assert.equal(code('class X {}',target,{supported:{class:true}}),'class X {\n}\n')
    assert.throws(()=>code('class X {}',target,{supported:{class:false}}),/Transforming class syntax/)
    assert.equal(code('x=()=>y',target,{supported:{arrow:true}}),'x = () => y;\n')
    assert.equal(code('x=()=>y',target,{supported:{arrow:false}}),'x = function() {\n  return y;\n};\n')
  }
  assert.equal(code('class C{}; x=>x', 'edge13').includes('=>'),true)
  assert.throws(()=>code('let a=1','edge13'),/Transforming let/)
  assert.throws(()=>code('function* it(){}','chrome49'),/generator functions/)
  assert.equal(code('function* it(){}','chrome50'),'function* it() {\n}\n')
  assert.throws(()=>code('class X{}','esnext',{supported:{class:0}}),/boolean/)
})

test('engine-specific grammar diagnostics follow the relevant feature and use original locations',()=>{
  for(const [source,below,above,message] of [
    ['function f(x=1){}','firefox52','firefox53',/default arguments/],
    ['for (var x of y) ;','edge14','edge15',/for-of/],
    ['let [x]=y','chrome50','chrome51',/destructuring/],
    ['let [...[x]]=y','es2015','es2016',/non-identifier array rest/],
    ['function f(){return new.target}','edge13','edge14',/new.target/],
  ]){
    assert.throws(()=>code(source,below),message)
    assert.doesNotThrow(()=>code(source,above))
  }
  assert.throws(()=>code('var π=1;\nclass X{}','es5',{define:{DEBUG:'false'},sourcefile:'app.tsx',loader:'tsx'}),e=>{
    const loc=e.errors[0].location
    assert.deepEqual([loc.file,loc.line,loc.column,loc.length,loc.lineText],['app.tsx',2,0,5,'class X{}'])
    return true
  })
})

test('regexp fallback uses explicit flags and distinguishes escaped text and character classes',()=>{
  for(const [expr,below,above,expected] of [
    ['/./y','es5','es6','new RegExp(".", "y")'],
    ['/./u','chrome49','chrome50','new RegExp(".", "u")'],
    ['/a.b/s','es2017','es2018','new RegExp("a.b", "s")'],
    ['/a/d','es2021','es2022','new RegExp("a", "d")'],
    ['/(?<=x)b/','es2017','es2018','new RegExp("(?<=x)b")'],
    ['/(?<key>a)/i','es2017','es2018','new RegExp("(?<key>a)", "i")'],
    ['/\\p{Number}/u','es2017','es2018','new RegExp("\\\\p{Number}", "u")'],
    ['/[a&&b]/v','es2023','es2024','new RegExp("[a&&b]", "v")'],
  ]){
    assert.equal(code('x='+expr,below),'x = '+expected+';\n')
    assert.equal(code('x='+expr,above),'x = '+expr+';\n')
  }
  assert.equal(code('x=/[(?<x>)]/','es5'),'x = /[(?<x>)]/;\n')
  assert.equal(code('x=/\\\\p{Letter}/','es5'),'x = /\\\\p{Letter}/;\n')
  assert.equal(code('x=/./s','es2017',{supported:{'regexp-dot-all-flag':true}}),'x = /./s;\n')
  assert.equal(code('x=/a/d','esnext',{supported:{'regexp-match-indices':false}}),'x = new RegExp("a", "d");\n')
  assert.equal(code('function f(RegExp){return /a/s}','es2017'),'function f(RegExp2) {\n  return new RegExp("a", "s");\n}\n')
  assert.throws(()=>code('x=/bad','es2017'),SyntaxError)
})

test('object methods, class methods and generated copy helpers use independent targets',()=>{
  const supported={'object-extensions':false}
  assert.throws(()=>code('class C{constructor(){new.target}}','es5'),e=>{
    assert.deepEqual(e.errors.map(item=>item.text.split(' to the configured')[0]),[
      'Transforming class syntax','Transforming object literal extensions','Transforming new.target',
    ])
    return true
  })
  assert.equal(Function(code('class C{m(){return 42}}return new C().m()','esnext',{supported}))(),42)
  assert.throws(()=>code('class C{m(){return {f(){}}}}','esnext',{supported}),/object literal extensions/)
  const spread='var s=Symbol(), x={a:1}; x[s]=40; var y={...x,get b(){return 1}}; return y[s]+y.a+y.b'
  for(const target of ['chrome49','chrome50','edge13','edge14','firefox45','firefox52','safari10','node6',['es2018','chrome49']]){
    const out=code(spread,target)
    assert.doesNotMatch(out,/\b(?:let|const|of)\b/)
    assert.equal(Function(out)(),42)
  }
  for(const key of ['const-and-let','for-of','arrow']){
    const options={supported:{'object-rest-spread':false,[key]:false}}
    const out=code('var x={a:2,b:3};var {a,...rest}=x;return [a,rest.a,rest.b]','esnext',options)
    assert.doesNotMatch(out,/\b(?:let|const|of)\b|=>/)
    assert.deepEqual(Function(out)(),[2,undefined,3])
  }
})

test('regular expression syntax errors keep the original bytes before conversion',()=>{
  for(const target of ['esnext','es2017']){
    assert.throws(()=>code('x=/g/sgig',target),e=>{
      const [err]=e.errors
      assert.equal(err.text,'Duplicate flag "g" in regular expression')
      assert.equal(err.location.column,8)
      assert.equal(err.notes[0].location.column,6)
      assert.equal(err.notes[0].text,'The first "g" was here:')
      return true
    })
    assert.throws(()=>code('x=/[)]\\))/s',target),e=>{
      assert.equal(e.errors[0].text,'Unexpected ")" in regular expression')
      assert.equal(e.errors[0].location.column,8)
      return true
    })
    assert.doesNotThrow(()=>code('x=/[\\])]/',target))
    assert.throws(()=>code('x=/a/uv',target),/regular expression/)
    assert.equal(code('x=/foo/x',target),'x = new RegExp("foo", "x");\n')
  }
  assert.equal(code('obj.RegExp=/./s','es2017'),'obj.RegExp = new RegExp(".", "s");\n')
  assert.equal(Function(code('function f(RegExp){return /a/s} return f(null).dotAll','es2017'))(),true)
})

test('target errors name the oldest engines and count implied syntax overrides',()=>{
  for(const [target,supported,context] of [
    [['es5','chrome9','safari2','firefox3','chrome1'],undefined,'"chrome1", "es5", "firefox3", "safari2"'],
    ['es6',{class:false},'"es2015" + 11 overrides'],
    ['ES2022',{class:false,arrow:true,'class-field':false,'hex-rgba':false},'"es2022" + 12 overrides'],
    ['esnext',{class:false,'class-private-static-field':true},'"esnext" + 11 overrides'],
  ]){
    assert.throws(()=>code('class X{}',target,{supported}),e=>{
      assert.equal(e.errors[0].text,'Transforming class syntax to the configured target environment ('+context+') is not supported yet')
      return true
    })
  }
  const text=code('class C{static ["own"]=C}return C.own===C','edge13')
  assert.equal(Function(text)(),true)
  assert.throws(()=>code('class C{m(){[x]=y}}','edge13'),/destructuring/)
})
