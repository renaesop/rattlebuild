import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {context} from '../index.mjs'

// Leave the input empty for an event-loop turn or a full poll. Inspect the first
// onEnd notification so a later rebuild cannot hide a bad publication.
for(const mode of ['replace','slow write','clear','cancel']) {
  test('watch during a truncated file write: '+mode,{timeout:6000},async t=>{
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'watch-copy-')))
    const input=join(dir,'file.html'),output=join(dir,'out','file.html')
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    writeFileSync(input,'initial')
    let end,action,started=false
    const finished=new Promise(resolve=>{end=resolve})
    const ctx=await context({entryPoints:[input],outdir:join(dir,'out'),loader:{'.html':'copy'},
      plugins:[{name:'write',setup(b){
        b.onLoad({filter:/\.html$/},()=>{
          if(started)return
          started=true
          writeFileSync(input,'')
          action=new Promise((resolve,reject)=>{
            const finish=()=>{
              try {
                if(mode==='replace'||mode==='slow write')writeFileSync(input,'final')
                resolve(mode==='cancel'?ctx.cancel():undefined)
              } catch(error) {reject(error)}
            }
            if(mode==='slow write')setTimeout(finish,95)
            else setImmediate(finish)
          })
        })
        b.onEnd(result=>{end({errors:result.errors.map(e=>e.text),text:readFileSync(output,'utf8')})})
      }}]})
    t.after(()=>ctx.dispose())
    mkdirSync(join(dir,'out'))
    writeFileSync(output,'published')
    await ctx.watch()
    const first=await finished
    await action
    assert.deepEqual(first,mode==='cancel'?{errors:['The build was canceled'],text:'published'}:
      {errors:[],text:mode==='clear'?'':'final'})
  })
}
