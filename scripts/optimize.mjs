// Use Binaryen's IR for layout so all imports, exports and call targets are
// resolved by name before the writer assigns final function indices.
import binaryen from 'binaryen'
import {compact} from './wasm-codegen.mjs'
import {readFileSync, writeFileSync} from 'node:fs'

const [input,output]=process.argv.slice(2)
const wasm=binaryen.readBinary(readFileSync(input))
const F=binaryen.Features
wasm.setFeatures(F.BulkMemory | F.BulkMemoryOpt | F.SignExt | F.NontrappingFPToInt | F.Multivalue)
binaryen.setOptimizeLevel(2)
binaryen.setShrinkLevel(2)
binaryen.setOneCallerInlineMaxSize(40)
binaryen.setGenerateStackIR(true)
binaryen.setOptimizeStackIR(true)
binaryen.setDebugInfo(false)
wasm.optimize()
wasm.runPasses(['merge-similar-functions','const-hoisting','coalesce-locals','reorder-locals','reorder-functions'])

// Imported functions always precede definitions in the binary. Preserve the
// most frequently referenced definitions in the remaining one-byte indices.
// Group the rest by source name for compression, without lengthening calls.
const functions=Array.from({length:wasm.getNumFunctions()},
  (_,i)=>binaryen.getFunctionInfo(wasm.getFunctionByIndex(i)))
const defined=functions.filter(fn=>fn.body)
const imports=functions.length-defined.length
const cold=defined.slice(Math.max(0,128-imports))
for(const fn of cold) wasm.removeFunction(fn.name)
cold.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
for(const {name,params,results,vars,body} of cold) wasm.addFunction(name,params,results,vars,body)
if(!wasm.validate()) throw new Error('Invalid optimized Wasm IR')
let bytes=wasm.emitBinary()
if(process.argv[4]==='--full') {
  // Use the final layout and check the exact ABI before sharing a call.
  const ordered=[...functions.filter(fn=>!fn.body),...defined.slice(0,defined.length-cold.length),...cold]
  const {i32,i64,none,createType}=binaryen
  const target=(name,params)=>ordered.findIndex(fn=>
    fn.name===name && fn.params===createType(params) && fn.results===none)
  bytes=compact(bytes,{
    abort:target('abort',[i32]),
    failure:target('core::panicking::failed_operator_at',[i32,i64,i64]),
    bounds:target('core::slice::check_bound',[i64,i64,i32]),
  })
}
writeFileSync(output,bytes)
wasm.dispose()
