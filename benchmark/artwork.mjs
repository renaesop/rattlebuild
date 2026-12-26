// Render the playground's React example with the compiler being measured.
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { transformSync } from '../index.mjs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const save = (path, svg) => writeFileSync(new URL('../docs/' + path, import.meta.url), svg + '\n')
const require = createRequire(new URL('../playground/package.json', import.meta.url))
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const source = read('../playground/example/Landscape.tsx')
const { code } = transformSync(source, { loader: 'tsx', format: 'cjs' })
const module = { exports: {} }
Function('module', 'exports', 'React', code)(module, module.exports, React)
const scene = renderToStaticMarkup(React.createElement(module.exports.default, { theme: 'alpine' }))
  .replace(/^<svg[^>]*>|<\/svg>$/g, '')
  .replace(/(translate\([^)]*\) scale\([^)]*\))/g, value =>
    value.replace(/-?\d+\.\d+/g, n => String(+Number(n).toFixed(3))))
// Reuse a single path for the trees.
const pine = scene.match(/<path transform="translate\([^"]+" fill="[^"]+" d="([^"]+)"/)[1]
const art = scene.replaceAll('d="' + pine + '"', 'href="#pine"').replace(/<path ([^>]+href="#pine")>/g, '<use $1>').replaceAll('href="#pine"></path>', 'xlink:href="#pine"></use>')
const sans = 'Inter,Segoe UI,Helvetica,Arial,sans-serif'
const mono = 'SFMono-Regular,Consolas,Liberation Mono,monospace'
save('cover.svg', `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1200 330" width="1200" height="330" role="img" aria-label="Rattlebuild · WebAssembly compiler for browsers and Node.js">
  <defs>
    <clipPath id="frame"><rect width="1200" height="330" rx="24"/></clipPath>
    <linearGradient id="shade"><stop stop-color="#0c1819"/><stop offset=".51" stop-color="#102726"/><stop offset=".69" stop-color="#102726" stop-opacity="0"/></linearGradient>
    <path id="pine" d="${pine}"/>
  </defs>
  <g clip-path="url(#frame)">
    <rect width="1200" height="330" fill="#102726"/>
    <g transform="translate(596 -8) scale(1.26)">${art}</g>
    <rect width="1200" height="330" fill="url(#shade)"/>
    <g transform="translate(65 104) scale(2.6)">
      <rect width="32" height="32" rx="8" fill="#72e5b4"/>
      <path d="M7 8h15l4 5-7 6 6 6h-8l-5-6 7-6H7zm0 9h4v8H7z" fill="#101413"/>
    </g>
    <text fill="#91ecc5" x="66" y="68" font-family="${mono}" font-size="19" letter-spacing="3">WEBASSEMBLY  /  BROWSER + NODE.JS</text>
    <text fill="#f7fffb" x="168" y="179" font-family="${sans}" font-size="94" letter-spacing="-5" font-weight="700">Rattlebuild</text>
    <text fill="#ccded9" x="66" y="253" font-family="${mono}" font-size="26"><tspan fill="#72e5b4">$ </tspan>npm install rattlebuild@next<tspan fill="#72e5b4"> ▍</tspan></text>
  </g>
</svg>`)

if (!process.argv.includes('--cover')) {
  const { summary } = JSON.parse(read('results.json'))
  const rows = [
    ['node/esbuild', 'esbuild · native'], ['node/webpack', 'webpack · JS'],
    ['node/esbuild-wasm', 'esbuild · Wasm'], ['node/rattlebuild', 'Rattlebuild · Wasm'],
    ['browser/esbuild-wasm', 'esbuild · Wasm'], ['browser/rattlebuild', 'Rattlebuild · Wasm'],
  ]
  const max = Math.max(...Object.values(summary).flatMap(item => [item.cold, item.warm]))
  const plot = rows.map(([key, label], i) => {
    const y = 120 + i * 48 + (i >= 4 ? 100 : 0)
    const color = key.endsWith('rattlebuild') ? '#72e5b4' : '#a6bed6'
    const bars = ['cold', 'warm'].map((phase, j) => {
      const x = 320 + 438 * j
      const ms = summary[key][phase]
      const width = (294 * ms / max).toFixed(2)
      return `<rect x="${x}" y="${y - 17}" width="294" height="15" rx="3" fill="#243437"/>
    <rect x="${x}" y="${y - 17}" width="${width}" height="15" rx="3" fill="${color}"/>
    <text x="${x + 402}" y="${y}" font-family="${mono}" text-anchor="end">${ms.toFixed(2)}</text>`
    }).join('\n    ')
    return `<g fill="${color}"><text x="38" y="${y}">${label}</text>
    ${bars}</g>`
  }).join('\n  ')
  save('benchmark.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 500" width="1200" height="500" role="img" aria-label="Median first and warm build time in milliseconds. Shorter is faster.">
  <rect width="1200" height="500" rx="22" fill="#0f1c1f"/>
  <g font-family="${sans}" font-size="23" fill="#f0fff8">
  <g font-size="21" letter-spacing="2" font-weight="bold">
    <text x="38" y="60">NODE.JS</text><text x="38" y="356">CHROMIUM</text>
    <text x="320" y="60">FIRST BUILD  ·  ms</text><text x="758" y="60">WARM BUILD  ·  ms</text>
  </g>
  <path d="M38 80H1160M38 300H1160M38 375H1160" stroke="#344445"/>
  ${plot}
  </g>
</svg>`)
}
