import React, { useEffect, useRef } from 'react'

let source
async function runtime() {
  if (!source) {
    source = fetch('./runtime.js')
      .then((r) => {
        if (!r.ok) throw new Error('Preview runtime is unavailable')
        return r.text()
      })
      .catch((e) => {
        source = null
        throw e
      })
  }
  return source
}

export function Preview({ result, onMessage }) {
  const box = useRef(null)
  const notify = useRef(onMessage)
  notify.current = onMessage
  useEffect(() => {
    if (!result) return
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('title', 'Live preview')
    frame.referrerPolicy = 'no-referrer'
    const { port1, port2 } = new MessageChannel()
    let active = true
    port1.onmessage = ({ data }) => {
      if (active && typeof data?.text === 'string' && typeof data.level === 'string')
        notify.current({ level: data.level.slice(0, 12), text: data.text.slice(0, 3000) })
    }
    runtime()
      .then((script) => {
        if (!active) return
        // Only the static runtime receives the nonce. Edited source is sent
        // as data via a per-run port and never concatenated into srcdoc.
        const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
        const policy =
          "default-src 'none'; script-src 'nonce-" +
          nonce +
          "' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; form-action 'none'; base-uri 'none';"
        frame.srcdoc =
          '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
          policy +
          '"><style>body{margin:0;font:16px system-ui;color:#283332}#root{min-height:100vh}</style><style id="style"></style><div id="root"></div><script nonce="' +
          nonce +
          '">' +
          script.replace(/<\/script/gi, '<\\/script') +
          '</script>'
        frame.addEventListener(
          'load',
          () => {
            if (active)
              frame.contentWindow.postMessage(
                { js: result.js, style: result.style, cssOnly: !result.js },
                '*',
                [port2]
              )
          },
          { once: true }
        )
        box.current.replaceChildren(frame)
      })
      .catch((e) => {
        if (active) notify.current({ level: 'exception', text: e.message })
      })
    return () => {
      active = false
      port1.close()
      frame.remove()
    }
  }, [result])
  return <div className="inner-preview" ref={box} />
}
