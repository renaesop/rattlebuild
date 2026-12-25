import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  BookOpen,
  Braces,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  Copy,
  FileCode2,
  FolderOpen,
  Github,
  Maximize,
  Minimize,
  Monitor,
  Package,
  PanelLeft,
  Play,
  RefreshCw,
  Smartphone,
  SquareTerminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import { Editor } from './Editor'
import { Preview } from './Preview'
import { FileIcon, IconButton, NewFile, Settings, Templates } from './Controls'
import { templates } from './templates'
import { useBuild } from './useBuild'
import './ui.css'

const repo = 'https://github.com/renaesop/rattlebuild'
const languages = {
  ts: 'TypeScript',
  tsx: 'TypeScript JSX',
  jsx: 'JavaScript JSX',
  js: 'JavaScript',
  css: 'CSS',
  json: 'JSON',
}
const drafts = new Map()

function Header({ template, select, run, children }) {
  return (
    <header>
      <div className="brand">
        <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#72e5b4" />
          <path d="M7 8h15l4 5-7 6 6 6h-8l-5-6 7-6H7zm0 9h4v8H7z" fill="#101413" />
        </svg>
        Rattlebuild <span>/</span>
        <span>Playground</span>
      </div>
      <a href={repo + '#readme'} target="_blank" rel="noreferrer" className="docs">
        <BookOpen />
        Docs
      </a>
      <a href={repo} target="_blank" rel="noreferrer" aria-label="GitHub">
        <Github />
      </a>
      <i className="divider" />
      <Templates current={template} select={select} />
      {children}
      <button className="primary" onClick={run} title="Run (Ctrl/⌘ + Enter)">
        <Play size={15} fill="currentColor" />
        Run
      </button>
    </header>
  )
}

function Explorer({ files, file, choose, add, remove, entry }) {
  const [expanded, setExpanded] = useState(true)
  const [deps, setDeps] = useState(true)
  return (
    <aside>
      <div className="row section">
        <h2>Explorer</h2>
        <NewFile files={files} add={add} />
      </div>
      <button className="folder" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown /> : <ChevronRight />}
        <FolderOpen />
        src
      </button>
      <div className="files">
        {expanded &&
          Object.keys(files).map((name) => (
            <div key={name} className={name === file ? 'selected' : ''}>
              <button title={name} onClick={() => choose(name)}>
                <FileIcon name={name} />
                <span>{name}</span>
              </button>
              {name !== entry && (
                <button className="remove" aria-label={'Delete ' + name} onClick={() => remove(name)}>
                  <Trash2 />
                </button>
              )}
            </div>
          ))}
      </div>
      <button className="section dependencies" aria-expanded={deps} onClick={() => setDeps(!deps)}>
        <h2>Dependencies</h2>
        {deps ? <ChevronDown /> : <ChevronRight />}
      </button>
      {deps &&
        ['react', 'react-dom'].map((name) => (
          <div className="dep" key={name}>
            <Package />
            {name}
            <span>18.3.1</span>
          </div>
        ))}
    </aside>
  )
}

function Output({ result }) {
  const [css, setCss] = useState(false)
  const [copied, setCopied] = useState('')
  if (!result) return <p className="notice">Waiting for a successful build…</p>
  const showStyle = !result.js || (css && result.style)
  const text = showStyle ? result.style : result.js
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied('Copied')
    } catch {
      setCopied('Copy unavailable')
    }
    setTimeout(() => setCopied(''), 1500)
  }
  return (
    <div className="output">
      <div className="row">
        {result.js && (
          <button aria-pressed={!showStyle} onClick={() => setCss(false)}>
            bundle.js
          </button>
        )}
        {result.style && (
          <button aria-pressed={!!showStyle} onClick={() => setCss(true)}>
            bundle.css
          </button>
        )}
        <span>{new Blob([text]).size.toLocaleString()} B</span>
        <IconButton label="Copy output" onClick={copy}>
          {copied || <Copy />}
        </IconButton>
      </div>
      <Editor readOnly name={showStyle ? 'bundle.css' : 'bundle.js'} text={text} />
    </div>
  )
}

function Console({ logs, clear, result }) {
  const [open, setOpen] = useState(true)
  const lines = useRef()
  useEffect(() => {
    if (open) lines.current.scrollTop = lines.current.scrollHeight
  }, [logs, open])
  return (
    <section className="console">
      <div className="row">
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          <SquareTerminal />
          Console
          {logs.length > 0 && <span className="count">{logs.length}</span>}
        </button>
        <IconButton label="Clear console" onClick={clear}>
          <Trash2 />
        </IconButton>
        <IconButton label={open ? 'Collapse console' : 'Expand console'} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown /> : <ChevronUp />}
        </IconButton>
      </div>
      {open && (
        <div ref={lines} role="log">
          {result && (
            <div className="success">
              <CircleCheck />
              Compiled in {result.time} ms
            </div>
          )}
          {logs.map((l, i) => (
            <div key={i} data-level={l.level}>
              <ChevronRight />
              <span>{l.text}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function Divider({ width, setWidth }) {
  const limit = (n) => setWidth(Math.max(29, Math.min(60, n)))
  return (
    <div
      role="separator"
      aria-label="Resize preview"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      aria-valuemin={29}
      aria-valuemax={60}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') limit(width + 2)
        if (e.key === 'ArrowRight') limit(width - 2)
      }}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) limit(100 - (e.clientX / innerWidth) * 100)
      }}
      onDoubleClick={() => setWidth(43)}
    />
  )
}

function Workspace({ template, select, reset }) {
  const { entry } = template
  const [files, setFiles] = useState(() => drafts.get(template) || template.files)
  const [file, setFile] = useState(entry)
  const [tabs, setTabs] = useState(() => Object.keys(files).slice(0, 2))
  const [cache] = useState(() => new Map())
  const [cursor, position] = useState([1, 1])
  const [sidebar, showSidebar] = useState(() => innerWidth > 1020)
  const [width, setWidth] = useState(43)
  const [phone, setPhone] = useState(false)
  const [full, setFull] = useState(false)
  const [preview, setPreview] = useState(!!template.live)
  const [screen, setScreen] = useState('code')
  const [auto, setAuto] = useState(true)
  const [options, setOptions] = useState({
    target: template.target || (template.live ? 'es2022' : 'esnext'),
    compact: false,
    syntax: false,
    browser: '',
    jsx: 'transform',
  })
  const build = useBuild(files, entry, options, auto)
  const preserve = options.jsx === 'preserve'
  const output = !preview || preserve
  const failed = build.error && !['Modified', 'Compiling'].includes(build.status)

  function edit(changed) {
    drafts.set(template, changed)
    setFiles(changed)
  }
  function choose(name) {
    if (!tabs.includes(name)) setTabs([...tabs, name])
    setFile(name)
    if (innerWidth <= 1020) showSidebar(false)
  }
  function close(name) {
    const remaining = tabs.filter((t) => t !== name)
    setTabs(remaining.length ? remaining : [entry])
    if (name === file) setFile(remaining.at(-1) || entry)
  }
  function remove(name) {
    if (!confirm('Delete ' + name + ' from this template?')) return
    const next = { ...files }
    delete next[name]
    cache.delete(name)
    close(name)
    edit(next)
  }
  function run() {
    build.run()
    setScreen('preview')
    if (template.live) setPreview(true)
  }
  useEffect(() => {
    function key(e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        run()
      }
      if (e.key === 'Escape') {
        setFull(false)
        if (innerWidth <= 1020) showSidebar(false)
      }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })
  useEffect(() => {
    document.querySelector('.tabs .current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [file, screen])
  return (
    <div
      className={'app ' + (full ? 'full ' : '') + (sidebar ? 'expanded ' : '') + screen}
      style={{ '--width': width + '%' }}
    >
      <Header template={template} select={select} run={run}>
        <Settings {...{ options, setOptions, auto, setAuto, reset, entry }} />
      </Header>
      <div className="switcher">
        <button aria-pressed={screen === 'code'} onClick={() => setScreen('code')}>
          <FileCode2 />
          Code
        </button>
        <button aria-pressed={screen === 'preview'} onClick={() => setScreen('preview')}>
          <Monitor />
          {output ? 'Output' : 'Preview'}
        </button>
      </div>
      <main>
        {sidebar && (
          <>
            <button aria-label="Hide files" className="backdrop" onClick={() => showSidebar(false)} />
            <Explorer
              {...{ files, file, entry, choose, remove }}
              add={(name) => {
                cache.delete(name)
                edit({ ...files, [name]: '' })
                choose(name)
              }}
            />
          </>
        )}
        <section className="editor">
          <div className="bar">
            <IconButton label="Toggle files" className="panel" onClick={() => showSidebar(!sidebar)}>
              <PanelLeft />
            </IconButton>
            <div className="tabs">
              {tabs.map((name) => (
                <div key={name} className={file === name ? 'current' : ''}>
                  <button onClick={() => choose(name)}>
                    <FileIcon name={name} />
                    {name}
                  </button>
                  {(tabs.length > 1 || name !== entry) && (
                    <button aria-label={'Close ' + name} onClick={() => close(name)}>
                      <X />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
          <Editor
            name={file}
            text={files[file]}
            change={(text) => edit({ ...files, [file]: text })}
            position={position}
            cache={cache}
          />
        </section>
        <Divider width={width} setWidth={setWidth} />
        <section className="viewer">
          <div className="bar viewbar">
            <button
              className="mode"
              aria-pressed={!output}
              disabled={preserve}
              onClick={() => setPreview(true)}
            >
              <Monitor />
              Preview
            </button>
            <button className="mode" aria-pressed={output} onClick={() => setPreview(false)}>
              <Braces />
              Output
            </button>
            <div className="tools">
              {!output && (
                <IconButton
                  label={phone ? 'Fit preview' : 'Mobile preview'}
                  aria-pressed={phone}
                  onClick={() => setPhone(!phone)}
                >
                  <Smartphone />
                </IconButton>
              )}
              <IconButton label="Rebuild" onClick={build.run}>
                <RefreshCw />
              </IconButton>
              <IconButton
                className="maximize"
                label={full ? 'Exit full screen' : 'Full screen'}
                onClick={() => setFull(!full)}
              >
                {full ? <Minimize /> : <Maximize />}
              </IconButton>
            </div>
          </div>
          <div className={'canvas ' + (phone ? 'phone' : '')}>
            {output ? (
              <Output result={build.result} />
            ) : (
              <Preview result={build.result} onMessage={build.message} />
            )}
            {!build.result && !build.error && <div className="loading">Compiling…</div>}
            {build.error && (!output || !build.result) && (
              <div className="failure" role="alert">
                <strong>{build.result ? 'Runtime error' : 'Build error'}</strong>
                <pre>{build.error}</pre>
              </div>
            )}
          </div>
          <Console {...build} />
        </section>
      </main>
      <footer>
        <span className={failed ? 'failed' : 'healthy'}>
          <i />
          {failed ? 'Error' : build.status}
        </span>
        <span className="local">
          <Zap />
          Local WASM
        </span>
        <span className="cursor">
          Ln {cursor[0]}, Col {cursor[1]}
        </span>
        <span className="language">{languages[file.split('.').pop()]}</span>
        <span>{build.result && 'v' + build.result.version}</span>
      </footer>
    </div>
  )
}

function App() {
  const [template, select] = useState(templates[0])
  const [revision, bump] = useState(0)
  return (
    <Tooltip.Provider delayDuration={450}>
      <Workspace
        key={template.name + revision}
        template={template}
        select={select}
        reset={() => {
          drafts.delete(template)
          bump(revision + 1)
        }}
      />
    </Tooltip.Provider>
  )
}
createRoot(document.getElementById('root')).render(<App />)
