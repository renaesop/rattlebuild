import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

async function moduleCSS(source,expected,options={}) {
  const {outputFiles,warnings}=buildSync({bundle:true,write:false,outdir:'out',format:'esm',
    files:{'entry.js':'import theme from "./theme.css";export default theme','theme.css':source},
    entryPoints:['entry.js'],loader:{'.css':'local-css'},supported:{nesting:false},...options})
  assert.deepEqual(warnings,[])
  const js=outputFiles.find(f=>f.path.endsWith('.js')).text
  const {default:exports}=await import('data:text/javascript,'+encodeURIComponent(js))
  assert.deepEqual(exports,expected)
  return outputFiles.find(f=>f.path.endsWith('.css')).text
}

test('CSS Modules use one scope for the selector list inside nth-child, bounded by the function',async()=>{
  const css=await moduleCSS(':nth-child(2n of :global .one,.two :local .a),:nth-last-child(3 of :global .b,.c),.outer{color:red}',
    {a:'theme_a',outer:'theme_outer'})
  assert.equal(css,`/* theme.css */
:nth-child(2n of .one, .two .theme_a),
:nth-last-child(3 of .b, .c),
.theme_outer {
  color: red;
}
`)
})

test('CSS Modules scope container names on both sides of a query without renaming functions or types',async()=>{
  const css=await moduleCSS('div{container: foo bar / size !important} @container foo (width > 5px){section :global{container-name:bar}}@container style(--x: a){a{container-name: none}}',
    {foo:'theme_foo',bar:'theme_bar'})
  assert.equal(css,`/* theme.css */
div {
  container: theme_foo theme_bar / size !important;
}
@container theme_foo (width > 5px) {
  section {
    container-name: bar;
  }
}
@container style(--x: a) {
  a {
    container-name: none;
  }
}
`)
  const dynamic=await moduleCSS('a{container-name:odd var(--a);container:odd / var(--type)}@container not (width:0px){a{container-name:foo}}',
    {foo:'theme_foo'})
  assert.equal(dynamic,`/* theme.css */
a {
  container-name: odd var(--a);
  container: odd / var(--type);
}
@container not (width:0px) {
  a {
    container-name: theme_foo;
  }
}
`)
})

test('counter style names survive shorthand disambiguation, fallback and generated content',async()=>{
  const css=await moduleCSS('@counter-style ink{system:cyclic;symbols:"✗"}@counter-style marks{system:extends ink;fallback:ink;speak-as:ink} p::before {content:counter(row, ink) counters(items, ":",marks)} a{list-style:outside inside!important;list-style:inside linear-gradient(red,blue) ink} b{list-style:none invalid linear-gradient(red, blue);list-style-type: LAO;list-style:inside var(--foo);list-style:"hi"}',
    {ink:'theme_ink',marks:'theme_marks',inside:'theme_inside'})
  assert.equal(css,`/* theme.css */
@counter-style theme_ink {
  system: cyclic;
  symbols: "✗";
}
@counter-style theme_marks {
  system: extends theme_ink;
  fallback: theme_ink;
  speak-as: theme_ink;
}
p::before {
  content: counter(row, theme_ink) counters(items, ":", theme_marks);
}
a {
  list-style: outside theme_inside !important;
  list-style: inside linear-gradient(red, blue) theme_ink;
}
b {
  list-style: none invalid linear-gradient(red, blue);
  list-style-type: LAO;
  list-style: inside var(--foo);
  list-style: "hi";
}
`)
})

test('a module with one export keeps the multi-line object printer',()=>{
  const {outputFiles}=buildSync({bundle:true,write:false,outdir:'out',format:'esm',
    files:{'entry.js':'import theme from "./theme.css";console.log(theme)','theme.css':'a{list-style-type:ink}'},
    entryPoints:['entry.js'],loader:{'.css':'local-css'}})
  assert.equal(outputFiles.find(f=>f.path.endsWith('.js')).text,`// theme.css
var theme_default = {
  ink: "theme_ink"
};

// entry.js
console.log(theme_default);
`)
})

test('bare module scopes use the nesting selector at the stylesheet root, including wrapped switches',async()=>{
  const source=':global{.item{color:red}} :local(:global){color:blue} div{:local{.item{color:green}}}'
  assert.equal(await moduleCSS(source,{item:'theme_item'}),`/* theme.css */
:scope .item {
  color: red;
}
:scope {
  color: blue;
}
div .theme_item {
  color: green;
}
`)
  assert.equal(await moduleCSS(source,{item:'theme_item'},{supported:{nesting:true}}),`/* theme.css */
& {
  .item {
    color: red;
  }
}
& {
  color: blue;
}
div {
  .theme_item {
    color: green;
  }
}
`)
})

test('nesting diagnostics point at the original UTF-8 selector before module renaming',()=>{
  const source=':global(.one) .b{.π &{color:red}}'
  const options={files:{'theme.css':source},entryPoints:['theme.css'],bundle:true,write:false,
    loader:{'.css':'local-css'},supported:{nesting:false,'is-pseudo-class':false}}
  const {warnings}=buildSync(options)
  assert.deepEqual(warnings.map(w=>[w.id,w.location.file,w.location.column,w.location.length,w.location.lineText]),[
    ['unsupported-css-nesting','theme.css',21,1,source],
  ])
  assert.throws(()=>buildSync({...options,logOverride:{'unsupported-css-nesting':'error'}}),
    e=>e.errors.length===1 && e.errors[0].location.column===21 && e.errors[0].location.lineText===source)
})

test('plain CSS names across the graph reserve module prefixes before allocating locals',async()=>{
  const files={
    'entry.js':'import "./base.css";import theme from "./theme.module.css";export default theme',
    'base.css':'article{container-name:theme_story} @counter-style theme_ink{system:cyclic;symbols:"G"}',
    'theme.module.css':'article{container-name:story} @container story (width > 10px){li{list-style:ink}} @counter-style ink{system:cyclic;symbols:"L"}',
  }
  const css=await moduleCSS('',{story:'theme_story2',ink:'theme_ink2'},{files,loader:{}})
  assert.equal(css,`/* base.css */
article {
  container-name: theme_story;
}
@counter-style theme_ink {
  system: cyclic;
  symbols: "G";
}

/* theme.module.css */
article {
  container-name: theme_story2;
}
@container theme_story2 (width > 10px) {
  li {
    list-style: theme_ink2;
  }
}
@counter-style theme_ink2 {
  system: cyclic;
  symbols: "L";
}
`)
})
