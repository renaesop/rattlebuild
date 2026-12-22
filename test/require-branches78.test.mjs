import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function compile(source,options={}) {
  return buildSync({files:{'live.js':source},entryPoints:['live.js'],format:'cjs',platform:'node',
    bundle:true,write:false,metafile:true,external:['ok'],...options})
}

test('unreachable require.resolve calls stay absent when live requests use the CommonJS host',()=>{
  const source=`send(require.resolve("ok"))
if (false) send(require.resolve("x"))
send(false ? require.resolve("x") : 1, true ? 2 : require.resolve("y"))
send(false && require.resolve("and"), true || require.resolve("or"))`
  const result=compile(source)
  assert.deepEqual(result.warnings,[])
  assert.deepEqual(result.metafile.inputs['live.js'].imports.map(e=>[e.kind,e.path]),[['require-resolve','ok']])
  assert.equal(result.outputFiles[0].text,`// live.js
send(require.resolve("ok"));
if (false) send(null);
send(false ? null : 1, true ? 2 : null);
send(false, true);
`)
})

test('live host calls keep their receiver and local require bindings stay local',()=>{
  const source=`function shadow(require){return require.resolve("local")}
if (false) send(require("dead"))
send(require("ok"),require.resolve("ok"),shadow({resolve(k){return "local:"+k}}))
send("__rb_request0()")`
  for(const minify of [false,true]) {
    const result=compile(source,{minify})
    const code=result.outputFiles[0].text
    assert.doesNotMatch(code,/dead/)
    const calls=[]
    function host(k){return 'load:'+k}
    host.resolve=function(k){assert.equal(this,host);return 'path:'+k}
    Function('require','send',code)(host,(...xs)=>calls.push(xs))
    assert.deepEqual(calls,[['load:ok','path:ok','local:local'],['__rb_request0()']])
  }
})

test('module.require under a local require binding retains the host module receiver',()=>{
  const source='if(false) require("dead"); function load(require){return module.require("ok")} send(load(null))'
  const host={require(k){assert.equal(this,host);return k}}
  const values=[]
  Function('module','send',compile(source).outputFiles[0].text)(host,x=>values.push(x))
  assert.deepEqual(values,['ok'])
})
