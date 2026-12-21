import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printParsed} from '../index.mjs'

function check(source,expected) {
  for(const target of ['es5','es2016','es2020','esnext']) for(const minify of [false,true]){
    const {code}=transformSync(source,{target,minify})
    assert.deepEqual(Function(code)(),expected,target+' '+code)
  }
}

test('comma substitutions convert just the final value before evaluating the next one',()=>{
  check('var s="";var o={toString:function(){s+="c";return "Y"},valueOf:function(){throw 1}};var r=`A${s+="a",o}B${s+="b",o}C`;return [r,s]',['AYBYC','acbc'])
  check('var s="";var o={toString:function(){s+="t";return 1}};`a${s+="x",o}b${s+="y",o}`;return s','xtyt')
  check('var n=0;try{return `${++n,Symbol()}${++n}`}catch(e){return [e.name,n]}',['TypeError',1])
  check('var n=0;return `${++n,`x${++n,3}`}:${n}`','x3:2')
  for(const source of ['`${a,}`','tag`${,b}`']) assert.throws(()=>transformSync(source),SyntaxError)
})

test('tag arguments, raw text and the receiver survive a comma in each substitution',()=>{
  check('var n=0;var o={t:function(s,a,b){return [this===o,arguments.length,s.raw[1],a,b,n]}};return o.t`a${++n,3}b${++n,4}c`',[true,3,'b',3,4,2])
  check('var n=0;function f(s,a){return [s[0],s.raw[0],arguments.length,n,a]}return f`\\u${++n,9}`',[undefined,'\\u',2,1,9])
})

test('new constructs the value returned by a tag and keeps the tag receiver',()=>{
  check('var obj={tag:function(s,x){if(this!==obj)throw 1;return function(v){this.n=v+x}}};return new obj.tag`x${2}`(3).n',5)
  check('function tag(){return function(v){this.n=v}}return new tag`\\u`(4).n',4)
  check('function factory(){return function(s){return s[0]}}return (new factory)`abc`','abc')
})

test('template grouping distinguishes constructing a tagged value from calling a constructed tag',async()=>{
  assert.equal((await printParsed('new (tag`a`)()')).code,'new tag`a`();\n')
  assert.equal((await printParsed('(new tag)`x`')).code,'new tag()`x`;\n')
  assert.equal((await printParsed('new (get()`x`)()')).code,'new (get())`x`();\n')
  assert.equal((await printParsed('await (tag`x`)')).code,'await tag`x`;\n')
})
