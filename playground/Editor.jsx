import React, { useLayoutEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
} from '@codemirror/view'
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { css } from '@codemirror/lang-css'
import { json } from '@codemirror/lang-json'
import { tags as t } from '@lezer/highlight'

const theme = EditorView.theme(
  {
    '&': { height: '100%', background: '#15171a', color: '#dee2e9', fontSize: '13px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: '"JetBrains Mono",monospace', lineHeight: '1.86', overflow: 'auto' },
    '.cm-content': { padding: '15px 0 55px', caretColor: '#78e8ba' },
    '.cm-gutters': { color: '#686d78', border: 'none', background: '#15171a', padding: '0 12px 0 10px' },
    '.cm-lineNumbers .cm-gutterElement': { minWidth: '30px', paddingRight: '6px', fontSize: '12px' },
    '.cm-line': { padding: '0 14px 0 2px' },
    '.cm-activeLine,.cm-activeLineGutter': { background: '#ffffff06', color: '#b7bcc4' },
    '.cm-activeLine': { color: 'inherit' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: '#304761',
    },
    '.cm-cursor': { borderLeftColor: '#83f7c5' },
  },
  { dark: true }
)
const colors = HighlightStyle.define([
  { tag: [t.keyword, t.moduleKeyword, t.controlKeyword, t.operatorKeyword], color: '#c79af5' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#b1d98d' },
  { tag: [t.number, t.bool, t.atom, t.null], color: '#f3b079' },
  { tag: [t.typeName, t.className, t.tagName, t.labelName], color: '#f0cc84' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))],
    color: '#80bcff',
  },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: '#a3cff4' },
  { tag: [t.operator, t.angleBracket], color: '#85d4da' },
  { tag: t.comment, color: '#878e9a', fontStyle: 'italic' },
])
export function Editor({ name, text, change, position, readOnly = false, cache }) {
  const node = useRef()
  const current = useRef({})
  current.current = { change, position }
  useLayoutEffect(() => {
    const language = name.endsWith('.css')
      ? css()
      : name.endsWith('.json')
        ? json()
        : javascript({ typescript: /\.tsx?$/.test(name), jsx: true })
    function update(state, changed) {
      const pos = state.selection.main.head
      const line = state.doc.lineAt(pos)
      current.current.position?.([line.number, pos - line.from + 1])
      if (changed) current.current.change?.(state.doc.toString())
    }
    const state =
      cache?.get(name) ??
      EditorState.create({
        doc: text,
        extensions: [
          theme,
          language,
          syntaxHighlighting(colors),
          lineNumbers(),
          bracketMatching(),
          drawSelection(),
          EditorView.contentAttributes.of({
            'aria-label': (readOnly ? 'Compiled ' : 'Edit ') + name,
            spellcheck: 'false',
          }),
          EditorState.tabSize.of(2),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          ...(readOnly
            ? []
            : [
                history(),
                indentOnInput(),
                highlightActiveLine(),
                highlightActiveLineGutter(),
                keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
              ]),
        ],
      })
    const view = new EditorView({
      parent: node.current,
      state,
      dispatchTransactions(tr, view) {
        view.update(tr)
        update(
          view.state,
          tr.some((t) => t.docChanged)
        )
      },
    })
    update(view.state, false)
    return () => {
      cache?.set(name, view.state)
      view.destroy()
    }
  }, [name, cache, readOnly, readOnly ? text : null])
  return <div className="code" ref={node} />
}
