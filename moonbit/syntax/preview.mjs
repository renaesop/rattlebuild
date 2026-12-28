// Build a single offline page from MoonBit's JS target and a local fixture.
// No npm installation, external scripts, CDN, network or Wasm fallback.
import {readFileSync,writeFileSync} from 'node:fs'
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const code = read('../_build/js/release/build/syntax/syntax.js')
if (!code.includes(' as compileProject') || code.includes('WebAssembly')) throw Error('Rebuild the JS target first')
const page = read('preview.html.in')
  .replace('/*COMPILER*/',()=>Buffer.from(code).toString('base64'))
  .replace('/*SOURCE*/',()=>JSON.stringify(JSON.parse(read('tickets.json'))).replaceAll('<','\\u003c'))
writeFileSync(process.argv[2]||'Ticket.html',page,{flag:'wx'})
