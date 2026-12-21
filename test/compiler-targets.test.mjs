import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

test('browser CSS targets and feature overrides are independent of JS and node targets',()=>{
  const input='.x{color:#abcd}'
  const transform=options=>transformSync(input,{loader:'css',minify:true,...options}).code.trim()
  for (const target of ['es6','node8','safari10','ios9.3','chrome62','firefox49','edge79']) {
    assert.equal(transform({target}),input)
  }
  for (const target of ['safari9.1','ios9.2','chrome8','firefox48',['chrome62','chrome61'],['node8','edge18']]) {
    assert.equal(transform({target}),'.x{color:rgba(170,187,204,.867)}')
  }
  assert.equal(transform({supported:{'hex-rgba':false}}),'.x{color:rgba(170,187,204,.867)}')
  assert.equal(transform({target:'chrome8',supported:{'hex-rgba':true}}),input)
  assert.throws(()=>transform({supported:{nesting:1}}),/boolean/)
})

test('nesting options reach bundled CSS, including CSS Modules',()=>{
  const options={files:{'main.js':'import "./theme.module.css"','theme.module.css':'.root { & .child { color:red } }'},
    entryPoints:['main.js'],bundle:true,write:false,outfile:'out.js',minifyWhitespace:true}
  for(const env of [{target:'safari17.1'},{target:'chrome119'},{supported:{nesting:false}}]) {
    const css=buildSync({...options,...env}).outputFiles.find(file=>file.path==='/out.css')
    assert.equal(css.text.trim(),'.theme_root .theme_child{color:red}')
  }
  assert.match(buildSync({...options,target:'safari17.2'}).outputFiles[1].text,/&/)
  assert.match(buildSync({...options,target:'chrome119',supported:{nesting:true}}).outputFiles[1].text,/&/)
})
