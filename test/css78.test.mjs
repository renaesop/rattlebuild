import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {buildSync} from '../index.mjs'

function bundle(files,options={}) {
  const result=buildSync({entryPoints:['main.css'],bundle:true,write:false,outfile:'out.css',
    files:{'main.css':'@import "./theme.css" layer;',...files},...options})
  assert.deepEqual(result.warnings,[])
  return result.outputFiles
}

test('a nested anonymous import and the final implicit layer retain distinct sources',()=>{
  const files={'theme.css':'@import "./base.css" layer; p{color:blue}','base.css':'#sample{color:red}'}
  const [map,css]=bundle(files,{sourcemap:'external'})
  assert.equal(css.text,`/* base.css */
@layer {
  @layer {
    #sample {
      color: red;
    }
  }
}

/* theme.css */
@layer {
  p {
    color: blue;
  }
}

/* main.css */
`)
  const reader=new SourceMap(JSON.parse(map.text))
  const origin=(line,column)=>{
    const pos=reader.findEntry(line,column)
    return [pos.originalSource,pos.originalColumn]
  }
  assert.deepEqual(origin(4,13),['base.css',14])
  assert.deepEqual(origin(12,11),['theme.css',36])
  assert.equal(bundle(files,{minifyWhitespace:true})[0].text,'@layer{@layer{#sample{color:red}}p{color:blue}}')
})

test('source order and provenance survive anonymous siblings and empty cycle members',()=>{
  const [out]=bundle({
    'theme.css':'@import "./a.css" layer;@import "./next.css";',
    'next.css':'@import "./b.css" layer;@import "./theme.css";',
    'a.css':'p{color:red}','b.css':'p{color:blue}',
  })
  assert.equal(out.text,`/* a.css */
@layer {
  @layer {
    p {
      color: red;
    }
  }
}

/* b.css */
@layer {
  @layer {
    p {
      color: blue;
    }
  }
}

/* next.css */

/* theme.css */

/* main.css */
`)
})

test('shared priority, nested groups, and sensitive declarations preserve the enclosing layer',()=>{
  const common={'base.css':'#sample{color:red}','other.css':'p{color:blue}'}
  for(const tail of [
    '@import "./other.css";p{color:green}',
    'p{color:green!important}',
    'p{color:revert-layer}',
    '@layer priority{p{color:blue}}',
    '@media screen{p{color:blue}}',
  ]) {
    const [css]=bundle({...common,'theme.css':'@import "./base.css" layer;'+tail})
    assert.equal(css.text.match(/^@layer \{/gm)?.length,1)
    assert.doesNotMatch(css.text,/\/\* base\.css \*\//)
  }
  const [same]=bundle({...common,'theme.css':'@import "./base.css";p{color:blue}'})
  assert.equal(same.text.match(/^@layer \{/gm)?.length,1)
  assert.match(same.text,/#sample \{[\s\S]+p \{/)
})
