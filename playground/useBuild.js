import { useEffect, useRef, useState } from 'react'

export function useBuild(files, entry, settings, auto) {
  const worker = useRef(null)
  const sequence = useRef(0)
  const timer = useRef()
  const [status, setStatus] = useState('Compiling')
  const [result, setResult] = useState()
  const [error, setError] = useState('')
  const [logs, setLogs] = useState([])

  function message(item) {
    if (item.level === 'exception') setError(item.text)
    setLogs((items) => [...items.slice(-99), item])
  }

  function stop() {
    clearTimeout(timer.current)
    worker.current?.terminate()
    worker.current = null
  }

  function run() {
    clearTimeout(timer.current)
    setStatus('Compiling')
    const id = ++sequence.current
    const fail = (text) => {
      stop()
      setStatus('Build failed')
      setError(text)
      setLogs([{ level: 'error', text }])
      setResult(null)
    }
    try {
      worker.current ??= new Worker(new URL('./compiler.js', document.baseURI), { type: 'module' })
      worker.current.onmessage = ({ data }) => {
        if (data.id !== sequence.current) return
        clearTimeout(timer.current)
        if (data.error) {
          const at = data.at
          fail(
            at ? `${at.file || entry}:${at.line}:${at.column + 1}\n${data.error}\n${at.lineText}` : data.error
          )
          return
        }
        setLogs([])
        setError('')
        setResult(data)
        setStatus('Compiled')
      }
      worker.current.onerror = (e) =>
        fail(e.message || 'Could not start the compiler. Reload the page to retry.')
      worker.current.postMessage({ id, files, entry, settings })
      timer.current = setTimeout(() => fail('Compilation timed out. Press Run to try again.'), 15000)
    } catch (e) {
      fail(e.message)
    }
  }

  useEffect(() => stop, [])
  useEffect(() => {
    if (!sequence.current) {
      run()
      return
    }
    ++sequence.current
    clearTimeout(timer.current)
    setStatus(auto ? 'Compiling' : 'Modified')
    if (auto) timer.current = setTimeout(run, 300)
    return () => clearTimeout(timer.current)
  }, [files, entry, settings, auto])

  return { status, error, result, logs, message, clear: () => setLogs([]), run }
}
