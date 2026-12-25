// Optional mixed workloads. Snapshot inputs before waiting for the graph
// compiler. ESM shares concurrent imports and its host shares Wasm compilation.
let graphHost, graphReady=false, generation=0

async function graphCall(method,options) {
  const copy=projectSnapshot(options)
  const request=generation
  const host=await import('./full/index.mjs')
  if(request===generation) graphHost=host
  try {
    const result=await host[method](copy)
    if(request===generation) graphReady=true
    return result
  } finally {
    // An import that completed after stop must not prime a new session.
    if(request!==generation && !graphHost) host.stop()
  }
}

function lazyStop() {
  generation++
  graphHost?.stop()
  graphHost=undefined
  graphReady=false
  stopBoth()
}

const lazyAPI=Object.freeze({
  version,rattlebuildVersion,stop:lazyStop,formatMessages,formatMessagesSync,analyzeMetafile,analyzeMetafileSync,
  transform(input,options) {
    return graphReady ? graphHost.transform(input,options) : transformAsync(input,options)
  },
  transformSync(input,options) {
    return graphReady ? graphHost.transformSync(input,options) : transformNow(input,options)
  },
  build(options={}) {return graphCall('build',options)},
  context(options={}) {return graphCall('context',options)},
  buildSync(options) {
    if(!graphReady) throw new Error('Initialize with an async build or context before using buildSync')
    return graphHost.buildSync(options)
  },
  get default(){return lazyAPI},
})
const {transform:lazyTransform,transformSync:lazyTransformSync,build:lazyBuild,
  buildSync:lazyBuildSync,context:lazyContext}=lazyAPI
export {version,rattlebuildVersion,lazyStop as stop,formatMessages,formatMessagesSync,analyzeMetafile,analyzeMetafileSync,
  lazyTransform as transform,lazyTransformSync as transformSync,lazyBuild as build,lazyBuildSync as buildSync,
  lazyContext as context,lazyAPI as default}
