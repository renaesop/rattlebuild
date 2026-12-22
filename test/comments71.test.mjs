import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printBundle,build} from '../index.mjs'

const print=(src,options={})=>transformSync(src,options).code

test('key annotations belong to literal arguments and never to text inside them',()=>{
  const input="send(/* @__KEY__ */ 'one', /* #__KEY__ */ `two`)"
  assert.equal(print(input),'send(/* @__KEY__ */ "one", /* @__KEY__ */ `two`);\n')
  assert.equal(print("send(/* __KEY__ */ 'three')"),'send(\n  /* __KEY__ */\n  "three"\n);\n')
  assert.equal(print('send(/* @__KEY__extra */ name)'), 'send(\n  /* @__KEY__extra */\n  name\n);\n')
  assert.equal(print('send("/* #__KEY__ */",`// text`)'),'send("/* #__KEY__ */", `// text`);\n')
  assert.equal(print(input,{minifyWhitespace:true}),'send("one",`two`);\n')
  const events=[]
  Function('send',print(input))((...args)=>events.push(args))
  assert.deepEqual(events,[['one','two']])
})

test('object entry and property value comments retain their own nesting in import options',()=>{
  const src='import("lib",{/*options*/with:{type:/* value */"json"/*tail*/}})'
  assert.equal(print(src),`import("lib", {
  /*options*/
  with: {
    type:
      /* value */
      "json"
    /*tail*/
  }
});
`)
  assert.equal(print('copy({a:1, /* next */ b:2, c:3})'),'copy({\n  a: 1,\n  /* next */\n  b: 2,\n  c: 3\n});\n')
  assert.equal(print(src,{minifyWhitespace:true}),'import("lib",{with:{type:"json"}});\n')
  assert.throws(()=>print('import("lib",{type:/* unfinished'),/Unterminated/)
})

test('binding patterns, spreads and computed keys keep comments and evaluate keys once',()=>{
  const source='let [/* head */ first, ...rest/*tail*/]=list;let {[/*key*/pick()]:item,...other}=bag;return [first,.../*spread*/rest,item,other]'
  const code=print(source)
  assert.match(code,/let \[\n  \/\* head \*\/\n  first,\n  \.\.\.rest\n  \/\*tail\*\/\n\] = list;/)
  assert.match(code,/let \{ \[\n  \/\*key\*\/\n  pick\(\)\n\]: item, \.\.\.other \} = bag;/)
  assert.match(code,/\.\.\.\/\*spread\*\/\nrest/)
  assert.equal(print('send(table[x/*end*/],{[/*start*/x]:1})'),'send(table[\n  x\n  /*end*/\n], { [\n  /*start*/\n  x\n]: 1 });\n')
  for(const minify of [false,true]){
    let calls=0
    const result=Function('list','bag','pick',print(source,{minify}))([1,2],{a:3,b:4},()=>{calls++;return 'a'})
    assert.deepEqual(result,[1,2,3,{b:4}])
    assert.equal(calls,1)
  }
})

test('transformed JSX keeps expression comments while empty containers remain absent',()=>{
  const src='return <box x={/* attr */x} {/*spread*/...attrs}>a{/* absent */}b{/* child */x}</box>'
  const code=print(src,{loader:'jsx'})
  assert.match(code,/x: \(\n\s*\/\* attr \*\/\n\s*x\n\s*\)/)
  assert.match(code,/\/\*spread\*\/\n\s*\.\.\.attrs/)
  assert.match(code,/\/\* child \*\/\n\s*x/)
  assert.doesNotMatch(code,/absent/)
  for(const minify of [false,true]){
    const output=print(src,{loader:'jsx',minify})
    const value=Function('React','x','attrs',output)({createElement:(...args)=>args},7,{z:9})
    assert.deepEqual(value,['box',{x:7,z:9},'a','b',7])
    if(minify)assert.doesNotMatch(output,/attr \*|child \*|spread\*/)
  }
  const line=print('return <box x={// note\u2028x}/>',{loader:'jsx'})
  assert.match(line,/\/\/ note\n\s*x/)
  assert.equal(Function('React','x',line)({createElement:(_,p)=>p.x},4),4)
  const pair=print('send(// element\n<box/>,<other/>)',{loader:'jsx'})
  assert.match(pair,/\/\/ element\n  \/\* @__PURE__ \*\/ React/)
  assert.equal(pair.match(/@__PURE__/g).length,2)
})

test('restricted productions keep comments inside the operand and respect ASI',()=>{
  assert.equal(print('return /* n */ 1+2'),'return (\n  /* n */\n  1 + 2\n);\n')
  assert.equal(print('throw (// fault\nerr)+1'),'throw (\n  // fault\n  err + 1\n);\n')
  for(const minify of [false,true]){
    for(const br of ['\r','\n','\r\n','\u2028','\u2029']){
      assert.equal(Function(print('return /* before'+br+'after */ 7',{minify}))(),undefined)
      assert.equal(Function(print('return (// note'+br+'3)+4',{minify}))(),7)
      assert.throws(()=>print('throw /* stop'+br+'here */1',{minify}),/Unexpected newline after "throw"/)
    }
    assert.equal(Function(print('return (/* sum */ 1+2)*4',{minify}))(),12)
    assert.equal(Function(print('return /* tag */ String.raw`//literal ${1+2} /*text*/`',{minify}))(),'//literal 3 /*text*/')
  }
})

test('commented conditional arms keep order and do not eagerly evaluate',()=>{
  const source='return test ? /* yes */ f() : /* no */ g()'
  assert.equal(print(source),'return test ? (\n  /* yes */\n  f()\n) : (\n  /* no */\n  g()\n);\n')
  for(const minify of [false,true]){
    const run=Function('test','f','g',print(source,{minify}))
    const bad=()=>{throw Error('unselected')}
    assert.equal(run(true,()=>1,bad),1)
    assert.equal(run(false,bad,()=>2),2)
    assert.deepEqual(Function('a','b',print('return a?/*a*/b?/*b*/[1]:/*c*/[2]:/*d*/[3]',{minify}))(true,false),[2])
  }
})

test('control head comments preserve empty for clauses and do-while bodies',()=>{
  assert.equal(print('for(;/* check */ok;);'),'for (\n  ;\n  /* check */\n  ok;\n) ;\n')
  assert.equal(print('for(a of /* items */list);'),'for (\n  a of\n  /* items */\n  list\n) ;\n')
  assert.equal(print('do{}while(/* done */ok);switch(/* select */n){}'),
    'do {\n} while (\n  /* done */\n  ok\n);\nswitch (\n  /* select */\n  n\n) {\n}\n')
  const body='let s=0;for(let i=0;/* test */ i<3;/* inc */i++)s+=i;for(const n of /*items*/[4,5])s+=n;do{s++}while(/* end */s<15);return s'
  for(const minify of [false,true])assert.equal(Function(print(body,{minify}))(),15)
})

test('folding or type erasure cannot place a comment between return or throw and its operand',()=>{
  for(const minifySyntax of [false,true]){
    for(const [expr,n] of [['1+2',3],['5 as number',5],['false || 1',1],['1===1',true],['7 * 2',14],['-4',-4]]){
      const compile=prefix=>print(prefix+' /* note */ '+expr,{loader:'ts',minifySyntax})
      const code=compile('return')
      assert.equal(Function(code)(),n,code)
      assert.throws(()=>Function(compile('throw'))(),e=>e===n)
    }
  }
})

const bundle=(source,options={})=>printBundle({
  entryPoints:['entry.js'],files:{'entry.js':source},bundle:true,write:false,format:'esm',external:['data'],...options
}).outputFiles[0].text

test('import attributes keep per-request comments without changing their resolution or syntax',()=>{
  for(const keyword of ['with','assert']){
    const input='import "data" '+keyword+' { /*first*/ type:"json" };'+
      'import "data" '+keyword+' { type: //second\n "json" /*end*/ };'
    const body='import "data" '+keyword+' {\n  /*first*/\n  type: "json"\n};\n'+
      'import "data" '+keyword+' {\n  type:\n    //second\n    "json"\n  /*end*/\n};\n'
    assert.equal(print(input),body)
    assert.equal(bundle(input),'// entry.js\n'+body)
    assert.doesNotMatch(bundle(input,{minifyWhitespace:true}),/first|second|end/)
    const unsupported=keyword==='with'?'import-attributes':'import-assertions'
    assert.equal(bundle(input,{supported:{[unsupported]:false}}),'// entry.js\nimport "data";\nimport "data";\n')
    assert.throws(()=>bundle('import "data" '+keyword+' { type:"json", /*note*/ "type":"value" }'),/Duplicate import/)
  }
})

test('commented attributes preserve escaping and are independent of dynamic import options',()=>{
  const text=bundle('import "data" with {/*</script>*/"a b":"x\\ny"}')
  assert.ok(text.includes('/*<\\/script>*/'))
  assert.ok(text.includes('"a b": "x\\ny"'))
  const mixed=bundle('import data from "data" with {/*static*/type:"json"};send(data,import("data",{with:{type:"json"}}))')
  assert.equal(mixed.split('/*static*/').length,2)
  assert.match(mixed,/import\("data", \{ with: \{ type: 'json' \} \}\)/)
})

test('key annotations apply to literal expressions outside lists, never tags or interpolations',()=>{
  const input='const tag=/*#__KEY__*/"tag";const name=/*@__KEY__*/`name`;send(tag,name)'
  assert.equal(print(input),'const tag = /* @__KEY__ */ "tag";\nconst name = /* @__KEY__ */ `name`;\nsend(tag, name);\n')
  assert.equal(print('send(/* @__KEY__ */ `hi ${name}`, /* #__KEY__ */ name)'),'send(`hi ${name}`, name);\n')
  const mixed=print('send(/* ordinary */ /* @__KEY__ */ "name", /* @__KEY__ */ "id")')
  assert.equal(mixed,'send(\n  /* ordinary */\n  /* @__KEY__ */ "name",\n  /* @__KEY__ */ "id"\n);\n')
  assert.equal(Function(print('function read(parts){return parts.raw[0]}return read /*@__KEY__*/ `//literal`'))(),'//literal')
})

test('attribute trivia stays out of plugin arguments, cache keys and metafile entries',async()=>{
  const seen=[]
  const input='import "data" with {/*one*/type:"json"};import "data" with {type:/*two*/"json"};'+
    'import "data" assert {/*three*/type:"json"};import "data" with {type:"json"};'
  const output=await build({entryPoints:['main'],format:'esm',bundle:true,metafile:true,write:false,plugins:[{
    name:'attributes',setup(api){
      api.onResolve({filter:/.*/},args=>{
        if(args.path==='main')return {path:'main',namespace:'example'}
        seen.push([args.path,args.kind,{...args.with},'attributeText' in args])
        args.with.type='mutated'
        return {path:'resolved',external:true}
      })
      api.onLoad({filter:/^main$/,namespace:'example'},()=>({contents:input}))
    }
  }]})
  assert.deepEqual(seen,[['data','import-statement',{type:'json'},false],['data','import-statement',{},false]])
  const text=output.outputFiles[0].text
  for(const marker of ['one','two','three'])assert.equal(text.split('/*'+marker+'*/').length,2)
  assert.equal(text.split('import "resolved"').length,5)
  assert.doesNotMatch(text,/mutated/)
  assert.doesNotMatch(JSON.stringify(output.metafile),/attributeText|mutated|\/\*(?:one|two|three)\*\//)
})
