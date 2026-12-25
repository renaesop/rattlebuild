import React, { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  Atom,
  Check,
  ChevronDown,
  FileCode2,
  Hash,
  LayoutGrid,
  Plus,
  RotateCcw,
  Settings2,
  X,
} from 'lucide-react'
import { templates } from './templates'

export function IconButton({ label, children, ...props }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" aria-label={label} {...props}>
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tip" sideOffset={6}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function FileIcon({ name }) {
  if (/\.[jt]sx$/.test(name)) return <Atom className="atom" />
  if (name.endsWith('.css')) return <Hash className="css" />
  if (name.endsWith('.ts'))
    return (
      <span aria-hidden="true" className="ts">
        TS
      </span>
    )
  if (name.endsWith('.js'))
    return (
      <span aria-hidden="true" className="js">
        JS
      </span>
    )
  return <FileCode2 />
}

export function Templates({ current, select }) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger className="templates" aria-label="Templates">
        <LayoutGrid />
        <span>Templates</span>
        <ChevronDown size={14} />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content align="end" sideOffset={8} className="menu">
          {templates.map((t) => (
            <Dropdown.Item aria-label={t.name} key={t.name} onSelect={() => select(t)}>
              <FileIcon name={t.entry} />
              {t.name}
              {t === current && <Check className="checked" />}
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  )
}

function Modal({ title, trigger, children, ...props }) {
  return (
    <Dialog.Root {...props}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <div className="row">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label="Close">
              <X />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Settings({ options, setOptions, auto, setAuto, reset, entry }) {
  const [open, setOpen] = useState(false)
  function option(label, key, choices) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={options[key]}
          onChange={(e) => setOptions({ ...options, [key]: e.target.value })}
        >
          {choices.map((item) => (
            <option key={item} value={item}>
              {item || 'Default'}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <Modal
      title="Playground settings"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button aria-label="Settings" title="Settings">
          <Settings2 />
        </button>
      }
    >
      <label>
        Run automatically
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
      </label>
      {entry.endsWith('.css')
        ? option('CSS target', 'browser', [
            '',
            'chrome120',
            'chrome100',
            'chrome80',
            'chrome55',
            'safari17.2',
            'safari16',
            'safari13',
            'firefox90',
          ])
        : option('JavaScript target', 'target', [
            'esnext',
            'es2022',
            'es2020',
            'es2019',
            'es2018',
            'es2017',
            'es2015',
            'es5',
          ])}
      {/\.[jt]sx$/.test(entry) && option('JSX', 'jsx', ['transform', 'automatic', 'preserve'])}
      <label>
        Minify syntax
        <input
          type="checkbox"
          checked={options.syntax}
          onChange={(e) => setOptions({ ...options, syntax: e.target.checked })}
        />
      </label>
      <label>
        Minify whitespace
        <input
          type="checkbox"
          checked={options.compact}
          onChange={(e) => setOptions({ ...options, compact: e.target.checked })}
        />
      </label>
      <button
        className="reset"
        onClick={() => {
          if (confirm('Discard your edits and restore this template?')) {
            setOpen(false)
            reset()
          }
        }}
      >
        <RotateCcw />
        Reset this template
      </button>
    </Modal>
  )
}

export function NewFile({ files, add }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const valid = /^[a-zA-Z0-9_-][\w.-]{0,63}\.(?:[jt]sx?|json|css)$/.test(name)
  const exists = Object.hasOwn(files, name)
  return (
    <Modal
      title="New file"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button aria-label="New file" title="New file">
          <Plus />
        </button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || exists) return
          add(name)
          setName('')
          setOpen(false)
        }}
      >
        <input
          placeholder="Button.tsx"
          aria-label="File name"
          value={name}
          onChange={(e) => setName(e.target.value.trim())}
        />
        <p>
          {exists ? 'This file already exists.' : 'Use a local .js, .jsx, .ts, .tsx, .css or .json file.'}
        </p>
        <button className="primary" disabled={!valid || exists}>
          Create file
        </button>
      </form>
    </Modal>
  )
}
