// This module executes in a dedicated Web Worker. It compiles virtual files
// only and never evaluates their output.
import { build, transform, rattlebuildVersion } from './index.mjs'

const settingsPlugin = {
  name: 'settings',
  setup(api) {
    api.onResolve({ filter: /^virtual:settings$/ }, () => ({ path: 'settings', namespace: 'virtual' }))
    api.onLoad({ filter: /^settings$/ }, () => ({
      loader: 'ts',
      contents: 'export const factor: number = 2',
    }))
  },
}
self.onmessage = async ({ data: { id, files, entry, settings } }) => {
  const start = performance.now()
  try {
    const css = entry.endsWith('.css')
    const options = {
      target: css ? settings.browser || undefined : settings.jsx === 'preserve' ? undefined : settings.target,
      minifyWhitespace: settings.compact,
      minifySyntax: settings.syntax,
    }
    if (entry === 'build.ts') options.define = { DEBUG: 'false', 'process.env.NODE_ENV': '"production"' }
    if (/\.[jt]sx$/.test(entry)) options.jsx = settings.jsx
    let js = '',
      style = ''
    if (Object.keys(files).length > 1 || files[entry].includes('virtual:settings')) {
      const output = await build({
        files,
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: 'cjs',
        outdir: 'out',
        external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
        plugins: files[entry].includes('virtual:settings') ? [settingsPlugin] : [],
        ...options,
      })
      for (const file of output.outputFiles) {
        if (file.path.endsWith('.css')) style += file.text
        else if (/\.jsx?$/.test(file.path)) js += file.text
      }
    } else {
      const loader = entry.endsWith('.module.css') ? 'local-css' : entry.split('.').pop()
      const result = await transform(files[entry], {
        loader,
        sourcefile: entry,
        format: css || settings.jsx === 'preserve' ? undefined : 'cjs',
        ...options,
      })
      if (css) style = result.code
      else js = result.code
    }
    self.postMessage({
      id,
      js,
      style,
      version: rattlebuildVersion,
      time: Math.round(performance.now() - start),
    })
  } catch (error) {
    const first = error.errors?.[0],
      at = first?.location
    self.postMessage({
      id,
      error: first?.text || error.message,
      at: at && { file: at.file, line: at.line, column: at.column, lineText: at.lineText },
    })
  }
}
