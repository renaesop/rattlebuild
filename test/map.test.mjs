import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {transform} from '../index.mjs'

test('v3 source map has literal VLQ offsets and source metadata', async () => {
  const {code,map} = await transform('let n: number = 42;', {loader:'ts',minify:true,sourcemap:true,sourcefile:'src/n.ts'})
  assert.equal(code, 'let n=42;\n')
  // (0,0), (4,4), (6,16), all on line zero
  assert.deepEqual(JSON.parse(map), {
    version:3,sources:['src/n.ts'],sourcesContent:['let n: number = 42;'],
    names:[], mappings:'AAAA,IAAI,EAAY',
  })
})

test('UTF-16 and CRLF offsets survive erasure, compaction and dropped declarations', async () => {
  const input = 'type Id = number;\r\nconst dead=0;\r\nexport const s: string="👋", n: Id = 42;\r\nexport const x=n;'
  for (const minify of [false,true]) {
    const {code,map} = await transform(input,{loader:'ts',minify,treeShaking:true,sourcemap:'external',sourcesContent:false,sourcefile:'emoji.ts'})
    assert.doesNotMatch(code,/dead|sourceMappingURL/)
    assert.equal(Object.hasOwn(JSON.parse(map), 'sourcesContent'),false)
    const lookup = new SourceMap(JSON.parse(map))
    for (const [name,line,col] of [['42',2,37],['x',3,13]]) {
      const lines = code.slice(0,code.lastIndexOf(name)).split(/\r?\n/)
      const entry = lookup.findEntry(lines.length - 1, lines.at(-1).length)
      assert.equal(entry.originalSource,'emoji.ts')
      assert.equal(entry.originalLine,line)
      assert.equal(entry.originalColumn,col)
    }
  }
})

test('inline and both return a decodable UTF-8 source map, invalid combinations are rejected', async () => {
  for (const sourcemap of ['inline','both']) {
    const {code,map} = await transform('const s="你好";',{sourcemap})
    const encoded = code.match(/\/\/# sourceMappingURL=data:application\/json;base64,([a-zA-Z0-9+/=]+)/)[1]
    const decoded = Buffer.from(encoded,'base64').toString('utf8')
    assert.deepEqual(JSON.parse(decoded).sourcesContent,['const s="你好";'])
    assert.equal(map, sourcemap === 'inline' ? '' : decoded)
  }
  await assert.rejects(transform('42',{sourcemap:'invalid'}),/sourcemap/)
  const jsx=await transform('const x=<p/>',{sourcemap:true,loader:'jsx'})
  assert.ok(JSON.parse(jsx.map).mappings)
})

test('inverting a test maps both reordered arms to original UTF-16 columns', async () => {
  const input = '/*' + '中'.repeat(170) + '*/\r\nif (!flag)\u2028  left();\r\nelse right();'
  const {code,map} = await transform(input,{minifySyntax:true,sourcemap:true})
  assert.equal(code,'flag ? right() : left();\n')
  const lookup = new SourceMap(JSON.parse(map))
  for (const [column,line,original] of [[0,1,5],[7,3,5],[17,2,2]]) {
    const entry = lookup.findEntry(0,column)
    assert.deepEqual([entry.originalLine,entry.originalColumn],[line,original])
  }
})
