import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('legal line and block comments can be moved, deduplicated or suppressed',()=>{
  const source='//! Author\n/*! license */\nx();\n//! Author\ny()'
  const inline=transformSync(source,{legalComments:'inline'})
  assert.equal(inline.code,'//! Author\n/*! license */\nx();\n//! Author\ny();\n')
  const external=transformSync(source,{legalComments:'external'})
  assert.equal(external.code,'x();\ny();\n')
  assert.equal(external.legalComments,'//! Author\n/*! license */\n')
  assert.equal(transformSync(source,{legalComments:'none'}).code,'x();\ny();\n')
  assert.equal(transformSync(source,{legalComments:'eof'}).code,'x();\ny();\n//! Author\n/*! license */\n')
  assert.throws(()=>transformSync('x()',{legalComments:'linked'}),/Cannot transform with linked/)
  assert.throws(()=>transformSync('x()',{legalComments:'mystery'}),/legalComments/)
})

test('comment text inside code stays data and deleting a notice preserves token boundaries',()=>{
  const source='/*! a */let i=3; if(i){//! b\ni++} return [i, "//! data", /[/*!]/.test("!")]'
  for(const minifyWhitespace of [true,false]){
    const result=transformSync(source,{legalComments:'external',minifyWhitespace})
    assert.equal(result.legalComments,'/*! a */\n//! b\n')
    assert.deepEqual(Function(result.code)(),[4,'//! data',true])
  }
  assert.equal(transformSync('//! </script>\ny()',{legalComments:'eof'}).code,'y();\n//! <\\/script>\n')
})

test('an explicit inline-script option takes priority over the platform',()=>{
  for(const platform of ['browser','node','neutral']){
    for(const enabled of [true,false,undefined]){
      const settings={platform,supported:enabled===undefined?{}:{'inline-script':enabled}}
      const source='x = "</Script>"'
      const expected=(enabled??(platform==='browser'))?'x = "<\\/Script>";\n':'x = "</Script>";\n'
      assert.equal(transformSync(source,settings).code,expected)
    }
  }
  const raw='return String.raw`<\\/script>`'
  assert.equal(Function(transformSync(raw,{platform:'node'}).code)(),'<\\/script>')
})
