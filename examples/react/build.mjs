import {build} from 'rattlebuild'

// React 18 supplies production UMD files. Copy these as static assets so
// the bundler never has to parse React DOM's large development build.
await build({
  entryPoints: {
    index: 'src/index.html',
    main: 'src/main.tsx',
    react: 'node_modules/react/umd/react.production.min.js',
    'react-dom': 'node_modules/react-dom/umd/react-dom.production.min.js',
  },
  loader: {'.html': 'copy', '.js': 'copy'},
  bundle: true,
  outdir: 'dist',
})
