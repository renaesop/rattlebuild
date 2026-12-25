// Runs only inside the opaque-origin preview frame. No parent DOM access.
;(function () {
  window.addEventListener(
    'message',
    (event) => {
      if (event.source !== parent || !event.ports[0]) return
      const channel = event.ports[0]
      const { js, style, cssOnly } = event.data
      const root = document.getElementById('root')
      document.getElementById('style').textContent = style
      function text(value) {
        try {
          if (value instanceof Error) return value.message
          if (value && typeof value === 'object') return JSON.stringify(value, null, 2) ?? String(value)
          return String(value)
        } catch {
          return '[Object]'
        }
      }
      let count = 0
      function log(level, ...items) {
        if (count++ < 100) channel.postMessage({ level, text: items.map(text).join(' ').slice(0, 3000) })
      }
      for (const key of ['log', 'info', 'warn', 'error', 'debug'])
        console[key] = (...args) => log(key, ...args)
      const error = (e) => log('exception', e?.message || e)
      window.addEventListener('error', (e) => error(e.error || e.message))
      window.addEventListener('unhandledrejection', (e) => error(e.reason))
      try {
        if (cssOnly) {
          root.innerHTML = '<div class="card"><span class="label title">Your stylesheet is live</span></div>'
          return
        }
        function require(name) {
          if (name === 'react') return React
          if (name === 'react-dom' || name === 'react-dom/client') return ReactDOM
          if (name === 'react/jsx-runtime') {
            const jsx = (type, props, key) =>
              React.createElement(type, key == null ? props : { ...props, key })
            return { jsx, jsxs: jsx, Fragment: React.Fragment }
          }
          throw new Error('Cannot load ' + name + '. Use local files, react or react-dom.')
        }
        const module = { exports: {} }
        const evaluate = new Function('React', 'ReactDOM', 'module', 'exports', 'require', js)
        evaluate(React, ReactDOM, module, module.exports, require)
        const value = module.exports?.default ?? module.exports
        if (typeof value === 'function' || React.isValidElement(value)) {
          ReactDOM.createRoot(root).render(typeof value === 'function' ? React.createElement(value) : value)
        } else if (
          !root.hasChildNodes() &&
          !root._reactRootContainer &&
          !Object.keys(root).some((x) => x.startsWith('__reactContainer'))
        ) {
          const pre = document.createElement('pre')
          pre.style = 'white-space:pre-wrap;overflow-wrap:anywhere;padding:20px;font:14px/1.6 monospace;'
          pre.textContent = Object.keys(module.exports ?? {}).length
            ? text(value)
            : 'See the console for program output.'
          root.append(pre)
        }
      } catch (e) {
        error(e)
      }
    },
    { once: true }
  )
})()
