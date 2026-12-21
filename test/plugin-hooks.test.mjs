import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as api from '../index.mjs'

const run = (setup, entryPoints = []) => api.build({
  entryPoints, write:false,
  plugins:[{name:'sample',setup}],
})

test('plugin setup is serial, starts overlap, ends are ordered and disposal runs once', async () => {
  const trace = []
  let unblock, saved
  const gate = new Promise(resolve => { unblock = resolve })
  const result = await api.build({write:false,entryPoints:[],plugins:[
    {name:'first',async setup(build) {
      assert.equal(build.esbuild.build,api.build)
      saved = build.resolve
      await Promise.resolve()
      build.initialOptions.format = 'esm'
      trace.push('setup 1')
      build.onStart(async () => { trace.push('start 1'); await gate; trace.push('ready') })
      build.onEnd(async result => {
        await Promise.resolve()
        trace.push('end 1')
        result.warnings.push('mutated')
        return {warnings:[{id:'end-note',text:'done'}]}
      })
      build.onDispose(() => { trace.push('dispose') })
    }},
    {name:'second',setup(build) {
      assert.equal(build.initialOptions.format,'esm')
      trace.push('setup 2')
      build.onStart(() => { trace.push('start 2'); unblock() })
      build.onEnd(result => {
        trace.push('end 2')
        assert.equal(result.warnings[0],'mutated')
        assert.equal(result.warnings[1].id,'end-note')
        result.errors.push({text:'informational'})
      })
    }},
  ]})
  assert.deepEqual(trace,['setup 1','setup 2','start 1','start 2','ready','end 1','end 2','dispose'])
  assert.equal(result.warnings[1].pluginName,'first')
  assert.equal(result.errors[0].text,'informational')
  await assert.rejects(saved('late',{kind:'entry-point'}),/Cannot call "resolve" on an inactive build/)
})

test('plugin setup rejects invalid options, invalid filters and premature resolve calls', async () => {
  for (const [plugin,text,name] of [
    [{setup(){}},'Plugin at index 0 is missing a name',''],
    [{name:'a'},'Plugin is missing a setup function','a'],
    [{name:'a',setup(){},extra:undefined},'Invalid option on plugin "a": "extra"','a'],
    [{name:'a',setup(b){b.onLoad({filter:/.*/,extra:true},()=>{})}},'Invalid option in onLoad() call for plugin "a": "extra"','a'],
    [{name:'a',setup(b){b.onResolve({},()=>{})}},'onResolve() call is missing a filter','a'],
    [{name:'a',setup(b){b.onLoad({filter:'x'},()=>{})}},'"filter" must be a RegExp object','a'],
    [{name:'a',async setup(b){await b.resolve('early',{kind:'entry-point'})}},'Cannot call "resolve" before plugin setup has completed','a'],
  ]) await assert.rejects(api.build({entryPoints:[],write:false,plugins:[plugin]}), error => {
    assert.equal(error.errors.length,1)
    assert.equal(error.errors[0].text,text)
    assert.equal(error.errors[0].pluginName,name)
    assert.deepEqual(error.warnings,[])
    return true
  })
  for (const [filter,reason] of [[/x(?=y)/,'x(?=y)'],[/(x)\1/,'(x)\\1']]) {
    await assert.rejects(run(b=>b.onLoad({filter},()=>{})),error=>
      error.message === '[sample] "onLoad" filter is not a valid Go regular expression: '+JSON.stringify(reason))
  }
})

test('resolve and load match in order and retain opaque plugin data and message details', async () => {
  const trace = [], data = new Map(), detail = new Error('detail')
  const result = await run(b=>{
    b.onResolve({filter:/^item$/i},async args=>{trace.push(args.kind);return null})
    b.onResolve({filter:/^other$/},()=>{throw new Error('wrong path')})
    b.onResolve({filter:/^ITEM$/},()=>({
      path:'resource', namespace:'virtual', pluginData:data,
      warnings:[{id:'notice',pluginName:'source',text:'example',detail,
        location:{file:'item.js',namespace:'v',line:1,column:2},
        notes:[{text:'note',location:{file:'dep.js',namespace:'v'}}]}],
    }))
    b.onResolve({filter:/.*/},()=>{throw new Error('extra resolver')})
    b.onLoad({filter:/.*/,namespace:'other'},()=>{throw new Error('wrong namespace')})
    b.onLoad({filter:/.*/,namespace:'virtual'},async args=>{
      assert.equal(args.pluginData,data)
      trace.push(args.path)
    })
    b.onLoad({filter:/resource/},()=>({contents:'console.log(1)'}))
    b.onLoad({filter:/.*/},()=>{throw new Error('extra loader')})
  },['ITEM'])
  assert.deepEqual(trace,['entry-point','resource'])
  assert.equal(result.warnings.length,1)
  assert.equal(result.warnings[0].detail,detail)
  assert.deepEqual(result.warnings[0],{id:'notice',pluginName:'source',text:'example',detail,
    location:{file:'v:item.js',namespace:'v',line:1,column:2,length:0,lineText:'',suggestion:''},
    notes:[{text:'note',location:{file:'v:dep.js',namespace:'v',line:0,column:0,length:0,lineText:'',suggestion:''}}]})
})

test('thrown and returned diagnostics keep identity through end callbacks and failed builds',async()=>{
  const detail = new Error('failed start'), nested = {kind:'bad'}, trace = []
  await assert.rejects(run(b=>{
    b.onStart(async()=>{throw detail})
    b.onStart(()=>({warnings:[{text:'warning',detail:nested}]}))
    b.onEnd(result=>{
      assert.equal(result.errors[0].detail,detail)
      trace.push('end')
      return {errors:[{id:'custom-id',text:'another error',detail:nested}]}
    })
    b.onEnd(result=>{trace.push(result.errors[1].id)})
    b.onDispose(()=>{trace.push('disposed')})
  }),e=>{
    assert.match(e.message,/^Build failed with 2 errors:/)
    assert.equal(e.errors[0].detail,detail)
    assert.equal(e.errors[0].text,'failed start')
    assert.equal(e.errors[1].detail,nested)
    assert.equal(e.warnings[0].detail,nested)
    return true
  })
  assert.deepEqual(trace,['end','custom-id','disposed'])
})

test('invalid callback results fail before the next handler executes',async()=>{
  for (const [method,value,expected] of [
    ['onResolve',true,'Expected onResolve() callback in plugin "sample" to return an object'],
    ['onResolve',{bogus:undefined},'Invalid option from onResolve() callback in plugin "sample": "bogus"'],
    ['onLoad',{contents:42},'"contents" must be a string or a Uint8Array'],
    ['onLoad',{errors:[{notes:[{text:false}]}]},'"text" must be a string'],
  ]) {
    let extra = false
    await assert.rejects(run(b=>{
      if (method==='onLoad') b.onResolve({filter:/.*/},()=>({path:'x',namespace:'v'}))
      b[method]({filter:/.*/},()=>value)
      b[method]({filter:/.*/},()=>{extra=true})
    },['x']),e=>{
      assert.equal(e.errors.length,1)
      assert.equal(e.errors[0].text,expected)
      assert.equal(e.errors[0].pluginName,'sample')
      return true
    })
    assert.equal(extra,false)
  }
})

test('build.resolve checks kinds and attributes and dispatches from onStart',async()=>{
  const data = {input:1}, trace=[]
  await run(b=>{
    b.onResolve({filter:/^package$/,namespace:'memory'},args=>{
      assert.equal(args.pluginData,data)
      trace.push([args.path,args.kind,args.importer,args.with.type])
      return {external:true}
    })
    b.onStart(async()=>{
      await assert.rejects(b.resolve('invalid'),/Must specify "kind"/)
      await assert.rejects(b.resolve('invalid',{kind:'other'}),/Invalid kind: "other"/)
      await assert.rejects(b.resolve('invalid',{kind:'entry-point',with:{type:123}}),/must be a string/)
      const r=await b.resolve('package',{kind:'require-call',namespace:'memory',importer:'app.js',
        with:{type:'json'},pluginData:data})
      assert.equal(r.external,true)
      assert.equal(r.path,'package')
      assert.deepEqual(r.errors,[])
    })
  })
  assert.deepEqual(trace,[['package','require-call','app.js','json']])
})

test('setup failure releases registered resources and invalidates retained resolve',async()=>{
  const detail = new Error('setup failed'), trace = []
  let resolve
  await assert.rejects(run(async b=>{
    resolve=b.resolve
    b.onDispose(async()=>{await Promise.resolve();trace.push('first')})
    b.onDispose(()=>{trace.push('second')})
    await Promise.resolve()
    throw detail
  }),error=>error.errors[0].detail===detail)
  await assert.rejects(resolve('unused',{kind:'entry-point'}),/inactive build/)
  assert.deepEqual(trace,['first','second'])
})

test('resolve and load errors keep their id and detail and stop subsequent callbacks',async()=>{
  for (const method of ['onResolve','onLoad']) for (const throws of [false,true]) {
    const reason = new Error('fixture'), trace=[]
    await assert.rejects(run(b=>{
      if (method==='onLoad') b.onResolve({filter:/.*/},()=>({path:'item',namespace:'virtual'}))
      b[method]({filter:/.*/},async()=>{
        if (throws) throw reason
        return {errors:[{id:'fixture-id',text:'fixture',detail:reason}]}
      })
      b[method]({filter:/.*/},()=>{trace.push('unexpected')})
      b.onEnd(result=>{trace.push(result.errors[0].text)})
    },['item']),error=>{
      assert.equal(error.errors.length,1)
      assert.equal(error.errors[0].detail,reason)
      assert.equal(error.errors[0].pluginName,'sample')
      assert.equal(error.errors[0].id,throws?'':'fixture-id')
      return true
    })
    assert.deepEqual(trace,['fixture'])
  }
})

test('formatting a failure does not inspect plugin-provided detail',async()=>{
  const detail = new Proxy({}, {getPrototypeOf(){throw new Error('unexpected inspection')}})
  await assert.rejects(run(b=>{
    b.onStart(()=>({errors:[{text:'opaque',detail}]}))
  }),error=>error.errors[0].detail===detail && error.errors[0].text==='opaque')
})

test('plugin API exposes every module export including the local CSS printer',async()=>{
  let exposed
  await run(build=>{exposed=build.esbuild})
  assert.deepEqual(Object.keys(exposed).sort(),Object.keys(api).sort())
  for (const name of Object.keys(api)) assert.equal(exposed[name],api[name],name)
  assert.deepEqual(await exposed.printLocalCSS('.a{composes:b;color:red}'),
    {code:'.a {\n  color: red;\n}\n',warnings:[]})
})
