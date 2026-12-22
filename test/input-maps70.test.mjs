import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const opts={entryPoints:['src/app.js'],bundle:true,format:'esm',write:false,outfile:'out/app.js',sourcemap:'external'}
const original='{"version":3,"sources":["orig.ts"],"sourcesContent":["\\n   foo()"],"names":["foo"],"mappings":"AACGA"}'
const input='run();\n//# sourceMappingURL=maps/app.js.map'
const result=(source,files={},extra={})=>buildSync({...opts,...extra,files:{'src/app.js':source,...files}})
const map=r=>JSON.parse(r.outputFiles.find(file=>file.path.endsWith('.map')).text)

test('local source map references compose names and positions without reading source paths',()=>{
  const reads=[]
  const compiled=result(input,{'src/maps/app.js.map':original},{readFile:name=>{reads.push(name)}})
  const out=map(compiled)
  assert.deepEqual(out.sources,['../src/maps/orig.ts'])
  assert.deepEqual(out.sourcesContent,['\n   foo()'])
  assert.deepEqual(out.names,['foo'])
  assert.match(out.mappings,/^;AACGA(?:,|;|$)/)
  assert.equal(reads.some(name=>name.endsWith('orig.ts')),false)
  const inline=result('run();/*# sourceMappingURL=data:application/json;base64,'+Buffer.from(original).toString('base64')+' */',{},{sourcesContent:false})
  assert.deepEqual(map(inline).sources,['../src/orig.ts'])
  assert.equal('sourcesContent' in map(inline),false)
})

test('only trailing source map annotations may cause a provider lookup',()=>{
  for(const source of ['print("//# sourceMappingURL=spy.map")','//# sourceMappingURL=spy.map\nrun()',
    'run();\n//# sourceMappingURL=https://example.invalid/spy.map','run();\n//# sourceMappingURL=../../../spy.map',
    'run();\n//# sourceMappingURL=%2Fspy.map','run();\n//# sourceMappingURL=//example.invalid/spy.map']){
    const reads=[]
    result(source,{},{readFile:name=>{reads.push(name)}})
    assert.equal(reads.some(name=>name.includes('spy.map')),false)
  }
})

test('source map directory diagnostics use the URL span and honor log overrides',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'rb-maps-'))
  t.after(()=>rmSync(cwd,{force:true,recursive:true}))
  mkdirSync(join(cwd,'src/app.js.map'),{recursive:true})
  writeFileSync(join(cwd,'src/app.js'),'run();\n//# sourceMappingURL=app.js.map\n')
  const run=level=>buildSync({...opts,absWorkingDir:cwd,logOverride:{'missing-source-map':level}})
  const {warnings:[w]}=run('warning')
  assert.equal(w.id,'missing-source-map')
  assert.equal(w.text,'Cannot read file "src/app.js.map": is a directory')
  assert.deepEqual([w.location.line,w.location.column,w.location.length],[2,21,10])
  assert.deepEqual(run('silent').warnings,[])
  assert.throws(()=>run('error'),/is a directory/)
})

test('invalid source maps do not replace the generated file mapping',()=>{
  for(const mappings of ['AACA!','ACAA','AADA','AAAAA,AAAAK','//////////']){
    const output=result(input,{'src/maps/app.js.map':original.replace('AACGA',mappings)})
    assert.equal(output.warnings.length,1)
    assert.deepEqual(map(output).sources,['../src/app.js'])
  }
})

test('linked maps cannot expose sources outside the working directory through symlinks',t=>{
  const root=mkdtempSync(join(tmpdir(),'rb-maps-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cwd=join(root,'project')
  mkdirSync(join(cwd,'src'),{recursive:true})
  writeFileSync(join(cwd,'src/app.js'),'run();\n//# sourceMappingURL=app.map')
  writeFileSync(join(root,'other.map'),original)
  symlinkSync('../../other.map',join(cwd,'src/app.map'))
  const output=buildSync({...opts,absWorkingDir:cwd})
  assert.equal(output.warnings[0].id,'missing-source-map')
  assert.deepEqual(map(output).sources,['../src/app.js'])
})
