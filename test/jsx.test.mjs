import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {transform, transformSync, build} from '../index.mjs'

const preserve = {loader:'tsx', jsx:'preserve'}

test('preserved TSX keeps raw children and parses nested JavaScript expressions', async () => {
  const input = "const x: UI = <Panel<Row> id='&copy;' enabled>{value as Row}<UI.Icon n={a+b}/>\n  &amp; π</Panel>"
  assert.equal((await transform(input, preserve)).code,
    "const x = <Panel id='&copy;' enabled>{value}<UI.Icon n={a + b} />\n  &amp; π</Panel>;\n")
  assert.equal(transformSync('<><A v={<b/>}/><c {...attrs} /></>',preserve).code,
    '<><A v={<b />} /><c {...attrs} /></>;\n')
  assert.equal(transformSync('<a a={x,y} b={a?.b ?? 1}/>', {...preserve,minify:true}).code,
    '<a a={(x,y)}b={a?.b??1}/>;\n')
  assert.equal(transformSync('<a:b attr:n="&#10;"/>',preserve).code,
    '<a:b attr:n="&#10;" />;\n')
  assert.equal(transformSync('<x>{/* note */} a {}</x>',preserve).code,
    '<x>{\n  /* note */\n} a {}</x>;\n')
})

test('embedded expressions share lexical scope, template state and assignment checks', async () => {
  const code = transformSync('class B extends A { render(){return <p>{super.title}{\x60n=\x24{this.n}\x60}</p>} }',preserve).code
  assert.match(code,/return <p>\{super\.title\}\{\x60n=\$\{this\.n\}\x60\}<\/p>;/)
  for (const jsx of ['preserve','transform']) {
    for (const text of ['<a b={}/>','<a b={/*x*/}/>','<x>{{a:1}</x>','<a b.c/>','<a:/>','<a..b/>',
      '<a></b>', '<0a/>','<a>{super.title}</a>', '<x {...}/>','<x a={obj?.v=3}/>','<x a={...obj}/>']) {
      await assert.rejects(transform(text, {loader:'jsx',jsx}), SyntaxError, text)
    }
  }
})

test('classic JSX evaluates comma expressions exactly once and decodes references once', async () => {
  const source = 'let i=0; const h=(...args)=>args; export const node=<a title="&copy;&#x1f642;&amp;gt;" count={++i,++i}>{++i,++i}&#10;&lt;&bogus;</a>'
  for (const minify of [false,true]) {
    const {code} = await transform(source,{loader:'jsx',minify,jsxFactory:'h'})
    const {node} = await import('data:text/javascript,'+encodeURIComponent(code))
    assert.deepEqual(node,['a',{title:'©🙂&gt;',count:2},4,'\n<&bogus;'])
  }
})

test('factory selection honors pragmas and options without capturing string contents', async () => {
  const opts={loader:'jsx',jsxFactory:'dom.h',jsxFragment:'dom.F',jsxSideEffects:true}
  assert.equal(transformSync('<><a/></>',opts).code, 'dom.h(dom.F, null, dom.h("a", null));\n')
  assert.equal(transformSync('// @jsx h\n<></> /* @jsxFrag F */',opts).code,'h(F, null);\n')
  assert.equal(transformSync('const s="// @jsx other"; <x/>',opts).code,'const s = "// @jsx other";\ndom.h("x", null);\n')
  assert.equal(transformSync('<a/>',{loader:'jsx'}).code,'/* @__PURE__ */ React.createElement("a", null);\n')
  for (const options of [{jsx:'unknown'},{jsxFactory:'a();b'},{jsxFragment:'a\nb'},{jsxSideEffects:1}]) {
    await assert.rejects(transform('<x/>',{loader:'jsx',...options}),/jsx/)
  }
})

test('bundle and CLI use JSX options and retain bindings used by preserved JSX',async () => {
  const files={'entry.tsx':'import {Box} from "./ui"; const v:number=7; export default <Box value={v}/>','ui.ts':'export function Box() {return 1}'}
  const built=await build({files,entryPoints:['entry.tsx'],jsx:'preserve'})
  assert.match(built.outputFiles[0].text,/function Box/)
  assert.match(built.outputFiles[0].text,/const v = 7;/)
  assert.match(built.outputFiles[0].text,/<Box value=\{v\} \/>/)
  const result=spawnSync(process.execPath,['bin/rattlebuild.mjs','--loader=jsx','--jsx-factory=h','--jsx-side-effects'],
    {input:'<i/>',encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stdout,'h("i", null);\n')
})

test('automatic runtime selects helpers, handles key and respects user bindings', async () => {
  const opts={loader:'tsx',jsx:'automatic'}
  const code=transformSync('const jsx=1; export default <Panel key={2} title={jsx}><b/>hi</Panel>',opts).code
  assert.equal(code,'import { jsx as jsx2, jsxs } from "react/jsx-runtime";\nconst jsx = 1;\nexport default /* @__PURE__ */ jsxs(Panel, { title: jsx, children: [\n  /* @__PURE__ */ jsx2("b", {}),\n  "hi"\n] }, 2);\n')
  assert.equal(transformSync('<Box {...args} key="a"/>',{...opts,jsxImportSource:'dom'}).code,
    'import { createElement } from "dom";\n/* @__PURE__ */ createElement(Box, { ...args, key: "a" });\n')
  assert.equal(transformSync('<></> // @jsxRuntime automatic',{loader:'jsx'}).code,
    'import { Fragment, jsx } from "react/jsx-runtime";\n/* @__PURE__ */ jsx(Fragment, {});\n')
  const files={'main.jsx':'export default <a n={2+3}/>','ui/jsx-runtime.js':'export function jsx(name,props){return [name,props]}'}
  const result=await build({entryPoints:['main.jsx'],files,jsx:'automatic',jsxImportSource:'./ui'})
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))).default,['a',{n:5}])
  for (const text of ['<a key/>','<a __self={o}/>','<a __source="x"/>', 'with (obj) fn(<a/>)']) {
    assert.throws(()=>transformSync(text,opts),SyntaxError,text)
  }
})

test('JSX dev metadata uses original UTF-16 coordinates and correctly quoted filenames', () => {
  const code=transformSync('const v=\r\n  <x>🍕<y/></x>',{loader:'jsx',jsx:'automatic',jsxDev:true,sourcefile:'root/a"b.tsx'}).code
  assert.match(code,/import \{ jsxDEV \} from "react\/jsx-dev-runtime";/)
  assert.ok(code.includes('fileName: \'root/a"b.tsx\',\n    lineNumber: 2,\n    columnNumber: 8'))
  assert.ok(code.includes('lineNumber: 2,\n  columnNumber: 3'))
})

test('JSX whitespace belongs to its lexical context', () => {
  assert.equal(transformSync('<a title="a\nb" ok/>',preserve).code,'<a title="a\nb" ok />;\n')
  assert.equal(transformSync('<a x={1}\n y={2}/>',preserve).code,'<a\n  x={1}\n  y={2}\n/>;\n')
  assert.equal(transformSync('with (obj) fn(<a/>)',preserve).code,'with (obj) fn(<a />);\n')
  assert.throws(()=>transformSync('"use strict"; with (obj) fn(<a/>)',preserve),SyntaxError)
  assert.throws(()=>transformSync('<🍕/>',preserve),SyntaxError)
})

test('JSX diagnostics retain offsets, notes and source names across both walks', async () => {
  const opts={loader:'jsx',sourcefile:'ui/π.jsx'}
  const {warnings}=await transform('const x=<a>π>🙂}</a> // @jsx h',opts)
  assert.deepEqual(warnings.map(w=>[w.location.file,w.location.column,w.location.length,w.text]),[
    ['ui/π.jsx',13,1,'The character ">" is not valid inside a JSX element'],
    ['ui/π.jsx',18,1,'The character "}" is not valid inside a JSX element'],
  ])
  assert.equal(warnings[0].notes[0].location,null)
  await assert.rejects(transform('<Pane>\n  <p></q>\n</Pane>',opts),e=>{
    assert.ok(e instanceof SyntaxError)
    assert.equal(e.errors[0].text,'Unexpected closing "q" tag does not match opening "p" tag')
    assert.equal(e.errors[0].location.line,2)
    assert.equal(e.errors[0].location.column,7)
    assert.equal(e.errors[0].notes[0].location.column,3)
    return true
  })
  await assert.rejects(transform('<a key/>',{...opts,jsx:'automatic'}),e=>{
    assert.equal(e.errors[0].location.column,3)
    assert.equal(e.errors[0].text,'Please provide an explicit value for "key":')
    assert.equal(e.errors[0].notes.length,1)
    return true
  })
  assert.deepEqual((await transform('<b/>',opts)).warnings,[])
})

test('pragma ordering, directive prologues, entity quoting and attribute whitespace', () => {
  const opts={loader:'jsx'}
  assert.equal(transformSync('// @jsxRuntime automatic @jsx h\n<a/>',opts).code,
    'import { jsx } from "react/jsx-runtime";\n/* @__PURE__ */ jsx("a", {});\n')
  assert.equal(transformSync('"use client";<p/>',{...opts,jsx:'automatic'}).code,
    '"use client";\nimport { jsx } from "react/jsx-runtime";\n/* @__PURE__ */ jsx("p", {});\n')
  assert.equal(transformSync('<x>&quot;</x>',opts).code, '/* @__PURE__ */ React.createElement("x", null, \'"\');\n')
  assert.equal(transformSync('<x\u00a0id="t"/>',preserve).code,'<x id="t" />;\n')
  assert.equal(transformSync('<π title="漢">{foo("ß")}</π>',{...preserve,charset:'ascii'}).code,
    '<π title="漢">{foo("\\xDF")}</π>;\n')
})

test('automatic helpers avoid decoded lexical bindings and ignore comment and string contents', async () => {
  const opts={loader:'tsx',jsx:'automatic'}
  const source=String.raw`const \u006asx=42,jsx2=0; export default <b>{\u006asx}</b>`
  assert.equal(transformSync(source,opts).code, 'import { jsx as jsx3 } from "react/jsx-runtime";\nconst jsx = 42, jsx2 = 0;\nexport default /* @__PURE__ */ jsx3("b", { children: jsx });\n')
  const nested=transformSync('function f(jsx){ return <p>{jsx}</p> }',opts).code
  assert.match(nested,/import \{ jsx as jsx2 \}/)
  assert.match(nested,/jsx2\("p", \{ children: jsx \}\)/)
  assert.equal(transformSync('/* jsx */ <a title="jsx"/>',opts).code,
    'import { jsx } from "react/jsx-runtime";\n/* @__PURE__ */ jsx("a", { title: "jsx" });\n')
  const files={'main.tsx':source,'ui/jsx-runtime.js':'export const jsx=(name,props)=>props.children;'}
  const {outputFiles}=await build({files,entryPoints:['main.tsx'],jsx:'automatic',jsxImportSource:'./ui'})
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))).default,42)
})
