import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printParsed} from '../index.mjs'

const ts={loader:'ts'}
const code=(source,options={})=>transformSync(source,options).code
function error(source,options={}){
  let message
  assert.throws(()=>code(source,options),e=>{
    message=e.errors?.[0] ?? {text:e.message}
    return e instanceof SyntaxError
  })
  return message
}

test('import and construction retain argument comments at list boundaries',()=>{
  assert.equal(code('import(/* chunk: "ui" */ "view", {type:"module"} /* end */)'),
    'import(\n  /* chunk: "ui" */\n  "view",\n  { type: "module" }\n  /* end */\n);\n')
  assert.equal(code('new Job(new URL("data", // origin\n import.meta.url))'),
    'new Job(new URL(\n  "data",\n  // origin\n  import.meta.url\n));\n')
  assert.equal(code('run(/* first */ value, /* done */)'),'run(\n  /* first */\n  value\n  /* done */\n);\n')
  assert.equal(code('run(\n    /* alpha\n     * beta */ 1)'),'run(\n  /* alpha\n   * beta */\n  1\n);\n')
  assert.equal(code('run(/* ordinary */ 1)',{minifyWhitespace:true}),'run(1);\n')
  assert.equal(code('run("/* text */", /abc/)'),'run("/* text */", /abc/);\n')
  assert.doesNotThrow(()=>Function(code('return f(// a\n1,/* b */2,/* end */)')))
  assert.deepEqual(Function('f',code('return f(// a\n1,/* b */2,/* end */)'))((...args)=>args),[1,2])
  assert.throws(()=>code('import(/* unterminated)'),SyntaxError)
})

test('member reads on default export expressions preserve grouping and receivers', async()=>{
  const input='export default (class Box { static value(){return this.name} }.value())'
  assert.equal(code(input),'export default (class Box {\n  static value() {\n    return this.name;\n  }\n}).value();\n')
  for(const minify of [false,true]){
    const result=await import('data:text/javascript,'+encodeURIComponent(code(input,{minify})))
    assert.equal(result.default,'Box')
  }
  assert.equal(code('export default (async function named() {}.name)'),'export default (async function named() {\n}).name;\n')
  assert.equal(code('export default (function named() {})'),'export default (function named() {\n});\n')
  assert.equal(Function(code('return (function(){return {n:4}}().n + 3)'))(),7)
})

test('escaped as is a name and cannot introduce an import or export alias',()=>{
  for(const kind of ['import','export']){
    const source=kind+' { type X \\u0061s Y } from "lib"'
    const log=error(source,ts)
    assert.equal(log.text,'Expected "}" but found "\\\\u0061s"')
    assert.equal(log.location.column,source.indexOf('\\'))
    assert.equal(log.location.length,7)
    assert.equal(error(kind+' {type \\u0061s Y} from "lib"',ts).text,'Expected "}" but found "Y"')
  }
  assert.equal(code('import { type \\u0061s, x as y } from "lib"; y()',ts),'import { x as y } from "lib";\ny();\n')
  assert.equal(code('export { x as \\u0061s } from "lib"',ts),'export { x as as } from "lib";\n')
})

test('phased imports check feature targets separately from ordinary import names',()=>{
  for(const [word,decl,description] of [['defer','* as ns','Deferred'],['source','bytes','Source phase']]){
    for(const source of ['import '+word+' '+decl+' from "item"','import.'+word+'("item")']){
      for(const opts of [{target:'es6'},{target:'node22'},{supported:{['import-'+word]:false}}]){
        const log=error(source,opts)
        assert.equal(log.text,description+' imports are not available in the configured target environment')
        assert.equal(log.location.column,source.indexOf(word))
        assert.equal(log.location.length,word.length)
      }
      assert.doesNotThrow(()=>code(source,{target:'es2020',supported:{['import-'+word]:true}}))
      assert.doesNotThrow(()=>code(source,{target:'esnext'}))
    }
  }
  assert.equal(code('import defer from "x"; import source from "y"',{target:'es2015'}),'import defer from "x";\nimport source from "y";\n')
  assert.equal(code('obj.import.source("item")',{target:'es2015'}),'obj.import.source("item");\n')
  assert.throws(()=>code('import.unknown("item")'),SyntaxError)
  assert.throws(()=>code('import.source()'),SyntaxError)
  assert.throws(()=>code('import.defer("item",{},1)'),SyntaxError)
  assert.throws(()=>code('import.\\u0073ource("item")'),SyntaxError)
  assert.doesNotThrow(()=>code('import.meta.url'))
})

test('higher-precedence arithmetic after a TS cast keeps its actual operand and warning',()=>{
  const src='return a + b as number * c'
  const out=transformSync(src,ts)
  assert.equal(Function('a','b','c',out.code)(2,3,4),20)
  assert.equal(out.warnings.length,1)
  const [warning]=out.warnings
  assert.equal(warning.id,'confusing-typescript-cast')
  assert.equal(warning.text,'Operator "*" should not directly follow a TypeScript type cast after the "+" operator')
  assert.deepEqual([warning.location.column,warning.notes[0].location.column],[23,7])
  assert.equal(warning.notes[0].location.suggestion,'(a + b as number)')
  for(const minify of [true,false]){
    assert.equal(Function('a','b','c',code('return a ** b satisfies number ** c',{...ts,minify}))(2,3,2),64)
    assert.equal(Function('a','b','c',code('if(a) return a+b as T*c;else return 0',{...ts,minify}))(1,2,3),9)
    assert.equal(Function('a','b','c',code(src,{...ts,minify,target:'es2015'}))(1,2,3),9)
  }
  assert.deepEqual(transformSync('a+b as T-c;(a+b) as T*c;(a+b as T)*c',ts).warnings,[])
  assert.deepEqual(transformSync(src,{...ts,logOverride:{'confusing-typescript-cast':'silent'}}).warnings,[])
})

test('class empty elements do not appear as punctuation between methods',()=>{
  assert.equal(code('class A { first(){}; second(){}; }'),'class A {\n  first() {\n  }\n  second() {\n  }\n}\n')
  assert.deepEqual(Function(code('class A{ field=1; m(){return this.field};; static x=2 }return [new A().m(),A.x]'))(),[1,2])
})

test('property output quotes keys that older parsers cannot accept as IdentifierName',()=>{
  assert.equal(code('value = {a・:1, b･:2, cπ:3}; read = value.a・',{charset:'utf8'}),'value = { "a・": 1, "b･": 2, cπ: 3 };\nread = value["a・"];\n')
  assert.equal(code('obj?.x・',{charset:'utf8'}),'obj?.["x・"];\n')
})
