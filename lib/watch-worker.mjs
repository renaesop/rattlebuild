import {parentPort,workerData} from 'node:worker_threads'
import {context} from '../index.mjs'
import {observe} from './watch.mjs'

const ctx=await context(workerData.settings)
await ctx.watch({delay:workerData.delay,[observe](files){
  parentPort.postMessage({outputs:files.map(({path,contents})=>({path,contents}))})
}})
parentPort.on('message',async({id,method})=>{
  try {
    if(!['rebuild','cancel','dispose'].includes(method))throw new Error('Unknown watch command')
    parentPort.postMessage({id,value:await ctx[method]()})
  }catch({message,errors,warnings}){
    parentPort.postMessage({id,error:{message,errors,warnings}})
  }
})
parentPort.postMessage({id:0})
