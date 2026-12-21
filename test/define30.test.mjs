import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {transformSync} from '../index.mjs'

const emit=(src,options)=>transformSync(src,options).code
const drop=(src,options={})=>emit(src,{drop:['console'],...options})

test('standalone IIFE replacements share a module-local import.meta object',()=>{
  const define={META:'import.meta',VALUE:'import.meta.key'}
  assert.equal(emit('record(META, VALUE); export {}',{format:'iife',define}),
    '(() => {\n  const import_meta = {};\n  record(import_meta, import_meta.key);\n})();\n')
  assert.equal(emit('record(1)',{format:'iife',define}),'(() => {\n  record(1);\n})();\n')
  for(const minify of [true,false]){
    const src=`
      const import_meta=5
      function get(import_meta2){return [META,import_meta2]}
      const ref=META
      ref.key=41
      const pair=get(9)
      capture([pair[0]===ref, VALUE, pair[1], import_meta])
      export {}
    `
    const code=emit(src,{format:'iife',define,minify})
    const seen=[]
    Function('capture',code)(v=>seen.push(v))
    assert.deepEqual(seen,[[true,41,9,5]])
  }
})

test('define meta paths respect other bindings, quoted properties, targets and directives',()=>{
  const define={READ:'import.meta["x-y"]',META:'import.meta',OTHER:'import_meta'}
  for(const options of [{format:'iife'},{format:'cjs'},{format:'iife',target:'es5'}]){
    const code=emit('"use strict";var ref=META;ref["x-y"]=3;capture(READ, OTHER)',{define,...options})
    assert.doesNotMatch(code,/import\.meta/)
    if(options.target) assert.doesNotMatch(code,/=>|\bconst\b/)
    const result=[]
    Function('capture','import_meta',code)((x,y)=>result.push(x,y),7)
    assert.deepEqual(result,[3,7])
  }
  assert.equal(emit('capture(META,READ)',{define,format:'esm'}),'capture(import.meta, import.meta["x-y"]);\n')
  assert.equal(emit('function f(META){return META}',{define,format:'iife',treeShaking:false}).includes('import_meta'),false)
  assert.throws(()=>emit('capture(META)',{format:'iife',define:{META:'import.meta; fail()'}}),/define/)
})

test('drop console handles adjacent ASI statements, calls through call/apply and expression positions',()=>{
  const src=`
    console.info('text')
    console.warn(effect())
    console.log.call(console, effect())
    console.log.apply(console, effect())
    result=console["log"](effect())
    console.info("end")
  `
  assert.equal(drop(src),'result = void 0;\n')
  assert.equal(drop('console.log(1)\nconsole.log(2)\nconsole.log(3)'),'')
  assert.equal(drop('debugger\ndebugger\nconsole.log(1)',{drop:['console','debugger']}),'')
  const body=`
    let n=0
    const a=console.warn(++n)
    const b=(console.info)(++n)
    const c=console?.log(++n)
    const d=console.log?.(++n)
    if (true) console.warn(++n); else n++
    return [a,b,c,d,n]
  `
  for(const minify of [true,false]) assert.deepEqual(Function(drop(body,{minify}))(),[undefined,undefined,undefined,undefined,0])
  assert.equal(Function(drop('console.log(1)\nconsole.log(2)\n"use strict";return delete absent'))(),true)
})

test('drop console replaces nested static member receivers with a callable and preserves bindings',()=>{
  const source=`
    console("text")
    console.abc.xyz('text')
    console['log']('text')
    console[abc][xyz]('text')
    console[foo()][bar()]('text')
    const o = {
      log: console.log.bind(console),
    }
  `
  for(const arrow of [true,false]){
    const head=arrow?'(() => {\n})':'(function() {\n})'
    const property=arrow?'(() => {\n  })':'function() {\n  }'
    assert.equal(drop(source,{supported:{arrow}}),
      'console("text");\n'+head+'.xyz("text");\nconsole[abc][xyz]("text");\nconsole[foo()][bar()]("text");\nconst o = {\n  log: '+property+'.bind(console)\n};\n')
    const src=`
      let n=0
      function f(console){console.log(++n)}
      const quiet=console.log.bind(console)
      const local={log(value){n+=value}}
      quiet(++n)
      f(local)
      return [n,quiet()]
    `
    const code=drop(src,{supported:{arrow}})
    assert.deepEqual(Function('console',code)({log(){throw Error("must not call")}}),[4,undefined])
  }
})

test('CLI --define and --drop use native substitutions before format conversion',()=>{
  const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
  const output=spawnSync(process.execPath,[cli,'--format=iife','--drop:console','--define:META=import.meta'],
    {input:'console.log(1)\nconsole.log(2)\nrecord(META)',encoding:'utf8'})
  assert.equal(output.status,0,output.stderr)
  assert.equal(output.stdout,'(() => {\n  const import_meta = {};\n  record(import_meta);\n})();\n')
})

test('writes protect the assignment target while substituting its base reference',()=>{
  const source=`
    META.count=3
    ++META.count
    const previous=META.count++
    const seen=META.count
    delete META.count
    const obj={__proto__}
    capture([previous,seen,META.count,Object.hasOwn(obj,"__proto__"),obj.__proto__===META])
  `
  const define={META:'import.meta',['__proto__']:'import.meta'}
  for(const format of ['iife','cjs']){
    const output=emit(source,{format,define})
    const seen=[]
    Function('capture',output)(x=>seen.push(x))
    assert.deepEqual(seen,[[4,5,undefined,true,true]])
  }
  const options={define:{ALIAS:'other','ALIAS.value':'123',N:'2'}}
  assert.equal(emit('ALIAS.value=5; ++ALIAS.value; N+=1; N++',options),
    'other.value = 5;\n++other.value;\nN += 1;\nN++;\n')
  assert.equal(emit('function f(ALIAS){ALIAS.value=5}',options),'function f(ALIAS) {\n  ALIAS.value = 5;\n}\n')
})

test('dropping calls respects grouped references, ASI boundaries and shadowed names',()=>{
  assert.equal(drop('console.log(1)\nconsole.log.bind(console)'),'(() => {\n}).bind(console);\n')
  assert.equal(drop('record(1)\nconsole.log(2)\nconsole.log.bind(console)'),'record(1);\n(() => {\n}).bind(console);\n')
  const s=`
    let n=0
    function keep(console){(console).log(++n)}
    ((console)).info(++n)
    keep({log(v){n+=v}})
    return n
  `
  assert.equal(Function(drop(s))(),2)
  assert.equal(drop('console.log = fn; ++console.log; delete console.log'),
    'console.log = fn;\n++console.log;\ndelete console.log;\n')
  assert.equal(drop('console[readKey()].bind(console)'),'console[readKey()].bind(console);\n')
})

test('native import.meta writes protect the final reference and read computed keys',()=>{
  const define={'import.meta.flag':'5',KEY:'"flag"'}
  assert.equal(emit('import.meta.flag=3; import.meta.flag++; record(import.meta.flag)',{define}),
    'import.meta.flag = 3;\nimport.meta.flag++;\nrecord(5);\n')
  assert.equal(emit('++import.meta.flag; import.meta[KEY]=9; delete import.meta.flag',{define:{...define,'import.meta':'other'}}),
    '++other.flag;\nother["flag"] = 9;\ndelete other.flag;\n')
})

test('source mappings after adjacent dropped statements point into the original text',()=>{
  const {code,map}=transformSync('console.log(1)\nconsole.warn(2)\nrecord(x)',{drop:['console'],sourcemap:true})
  assert.equal(code,'record(x);\n')
  const point=new SourceMap(JSON.parse(map)).findEntry(0,7)
  assert.equal(point.originalLine,2)
  assert.equal(point.originalColumn,7)
})
