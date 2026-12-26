import {build, context} from 'rattlebuild'

const options = {
  entryPoints: ['src/index.html', 'src/main.ts'],
  loader: {'.html': 'copy'},
  bundle: true,
  outdir: 'dist',
}

if (process.argv.includes('--dev')) {
  const ctx = await context({...options, write: false})
  const {port} = await ctx.serve({host: '127.0.0.1', port: 0})
  console.log(`http://127.0.0.1:${port}/`)
  process.once('SIGINT', () => ctx.dispose())
} else {
  await build({...options, minify: true})
}
