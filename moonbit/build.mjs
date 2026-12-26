import { init, parse } from 'es-module-lexer/js'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { newSession } from './_build/js/release/build/rattlebuild-moon.js'
const root = process.env.RATTLEBUILD || fileURLToPath(new URL('../', import.meta.url))

await init()

import {compiler} from './frontend.mjs'
export function context() {
  return compiler(parse,newSession,async (raw,opts)=>{
    const {transform}=await import(pathToFileURL(resolve(root,'index.mjs')))
    return transform(raw,opts)
  })
}
export const build = config => context()(config)

export async function emit(result,dir){
  await mkdir(dir,{recursive:false})
  for(const f of result.files) await writeFile(join(dir,f.name),f.code,{flag:'wx'})
  const manifest={...result,files:result.files.map(({code,...rest})=>rest)}
  await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'})
  return manifest
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [source,dest] = process.argv.slice(2)
  if(!source||!dest) throw Error('node build.mjs <input.json> <new-directory>')
  const result = await build(JSON.parse(await readFile(source,'utf8')))
  console.log(JSON.stringify(await emit(result,dest),null,2))
}
