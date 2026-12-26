// Compile the upstream playground's own UI through the linker, then run
// its unmodified browser suite. Only use with a trusted, disposable clone.
// OpenAI Codex assisted with this integration check.
import {build,emit} from './build.mjs'
import {resolve,join} from 'node:path'
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,copyFileSync,rmSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'

if(!process.argv[2]) throw Error('Expected a clean checkout of main at f2fcd05')
const root=resolve(process.argv[2])
const pg=join(root,'playground')
const read=path=>readFileSync(path,'utf8')
const src=path=>read(join(pg,path))
const sha=s=>createHash('sha256').update(s).digest('hex')
const testFile=join(pg,'test.mjs'),before=sha(read(testFile))
const {build:bundle}=await import(pathToFileURL(join(pg,'node_modules/vite/dist/node/index.js')))
const ui=['main.jsx','Editor.jsx','Preview.jsx','Controls.jsx','useBuild.js','templates.js','ui.css']
const raw=['App.tsx','Landscape.tsx','styles.css','trails.ts'].map(x=>'example/'+x)
const files=Object.fromEntries([...ui,...raw].map(f=>[f,src(f)]))
const packages=Object.keys(JSON.parse(src('package.json')).dependencies)
const result=await build({entry:'main.jsx',files,packages,jsx:'automatic'})
assert.deepEqual(result.files.map(f=>f.source).sort(),[...ui,...raw.map(x=>x+'?raw')].sort())
assert.deepEqual(result.omitted,[])
for(const id of raw) {
 const f=result.files.find(f=>f.source===id+'?raw')
 assert.equal(JSON.parse(f.code.slice('export default '.length,-1)),files[id])
}
const staging=mkdtempSync(join(pg,'rb-audit-'))
try {
 const site=join(staging,'_site'),app=join(staging,'app')
 mkdirSync(app)
 const out=join(app,'linked')
 const manifest=await emit(result,out)
 const html=read(join(root,'index.html')).replace('./playground/main.jsx','./linked/'+manifest.entry)
 assert.ok(html.includes('./linked/'+manifest.entry))
 writeFileSync(join(app,'index.html'),html,{flag:'wx'})
 // The linker leaves URLs inside CSS untouched. This host embeds only
 // the two known WOFF2 files from the pinned playground dependencies.
 const style=join(out,manifest.files.find(f=>f.source==='ui.css').name)
 let css=read(style)
 for(const name of ['@fontsource-variable/inter/files/inter-latin-wght-normal.woff2','@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2']){
   assert.ok(css.includes(name))
   css=css.replaceAll(name,'data:font/woff2;base64,'+readFileSync(join(pg,'node_modules',name)).toString('base64'))
 }
 writeFileSync(style,css)
 mkdirSync(site)
 const seen=new Set()
 await bundle({root:app,configFile:false,publicDir:false,base:'./',logLevel:'error',plugins:[{
  name:'verify-linker-inputs',
  transform(_,id){if(id.startsWith(out+'/'))seen.add(id.slice(out.length+1))}
 }],build:{outDir:site,emptyOutDir:false,target:'es2022'}})
 assert.deepEqual([...seen].sort(),result.files.map(f=>f.name).sort())
 mkdirSync(join(site,'dist'))
 for(const path of ['index.mjs','dist/rattlebuild.wasm'])copyFileSync(join(root,path),join(site,path))
 copyFileSync(join(pg,'compiler.js'),join(site,'compiler.js'))
 const runtime=['react','react-dom'].map(k=>src('node_modules/'+k+'/umd/'+k+'.production.min.js'))
 writeFileSync(join(site,'runtime.js'),[...runtime,src('runtime.js')].join('\n;\n'))
 const env={...process.env}
 delete env.PLAYGROUND_URL
 console.log(JSON.stringify({modules:seen.size,raw:raw.length,host:result.external.length,suiteSHA256:before}))
 const tests=join(staging,'playground')
 mkdirSync(tests)
 copyFileSync(testFile,join(tests,'test.mjs'))
 execFileSync(process.execPath,['--test','test.mjs'],{cwd:tests,stdio:'inherit',env})
 assert.equal(sha(read(testFile)),before)
} finally {rmSync(staging,{recursive:true,force:true})}
