import {Worker} from 'node:worker_threads'

export const observe=Symbol('watch outputs')

// Only plugin-free disk builds move to the worker. The same context owns
// the initial build, file polling, output commits and explicit rebuilds.
export function startWatching(settings,delay,publish) {
  const worker=new Worker(new URL('./watch-worker.mjs',import.meta.url),{
    workerData:{settings,delay},execArgv:[],
  })
  const pending=new Map()
  let next=0,stopped
  const ready=new Promise((resolve,reject)=>pending.set(0,{resolve,reject}))
  function stop(error) {
    stopped??=error
    for(const task of pending.values())task.reject(stopped)
    pending.clear()
  }
  worker.on('error',stop)
  worker.on('exit',code=>stop(new Error('Watch worker stopped ('+code+')')))
  worker.on('message',({id,outputs,error,value})=>{
    if(outputs)return publish(outputs)
    const task=pending.get(id)
    if(!task)return
    pending.delete(id)
    if(error)task.reject(Object.assign(new Error(error.message),error))
    else task.resolve(value)
  })
  function call(method){
    if(stopped)return Promise.reject(stopped)
    return new Promise((resolve,reject)=>{
      const id=++next
      worker.postMessage({id,method})
      pending.set(id,{resolve,reject})
    })
  }
  return {ready,call,async close(){
    try{if(!stopped)await call('dispose')}
    finally{await worker.terminate()}
  }}
}
