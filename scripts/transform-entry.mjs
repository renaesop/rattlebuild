// This replaces only the final export block of index.mjs during the
// standalone browser build. Keep these URLs static for downstream bundlers.
const styles=compilerFor(()=>new URL('./dist/css.wasm',import.meta.url))

function stylesheet(options) {
  const loader=options.loader==='default' && typeof options.sourcefile==='string'
    ? projectLoader({},options.sourcefile) : options.loader
  return loader==='css' || loader==='local-css' || loader==='global-css'
}

async function transformAsync(input,options={}) {
  const source=snapshot(input)
  const copy=snapshotOptions(options)
  const module=!stylesheet(copy) ? await compile()
    : copy.globalName===undefined ? await styles.compile()
    : await Promise.all([styles.compile(),compile()])
  return logged(copy,()=>transformWith(module,source,copy))
}

function transformNow(source,options={}) {
  const module=!stylesheet(options) ? compileSync()
    : options.globalName===undefined ? styles.compileSync()
    : [styles.compileSync(),compileSync()]
  return logged(options,()=>transformWith(module,source,options))
}

function stopBoth() {
  stop()
  styles.stop()
}
