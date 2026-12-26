// A second graph exercises TS erasure, JSX, shared imports, optional
// chaining, nullish coalescing and partially used export lists. The JSX
// factory computes a checksum, so the runner needs neither a DOM nor React.
export const frontendOptions = { target: 'es2019', jsxFactory: 'view' }

export function frontend(edit = 0) {
  const all = edit === 2
  const offset = all ? 2 : 0
  const files = {
    'view.ts': [
      'type Props = { weight: number }',
      'export function view(tag: string, props: Props, value: number) {',
      '  return tag.length + value * props.weight + ' + offset,
      '}',
      'export const unused = 12345',
    ].join('\n'),
  }
  const imports = [], calls = []
  let expected = offset
  for (let i = 1; i <= 63; i++) {
    const name = 'Card' + i
    const weight = i + offset + (i === 1 && edit === 1 ? 1 : 0)
    files[name + '.tsx'] = [
      'import { view } from "./view"',
      'type Order = { item?: { qty?: number } }',
      'const weight = ' + weight,
      'export function ' + name + '(order: Order) {',
      '  const qty = order.item?.qty ?? 3',
      '  return <span weight={weight}>{qty}</span>',
      '}',
      'export const unused = 7',
    ].join('\n')
    imports.push('import { ' + name + ' } from "./' + name + '"')
    calls.push(name + (i % 2 ? '({})' : '({ item: { qty: ' + i + ' } })'))
    expected += 4 + (i % 2 ? 3 : i) * weight + offset
  }
  files['entry.js'] = imports.join('\n') + '\nglobalThis.bundleResult = ' + offset + ' + ' + calls.join(' + ') + '\n'
  return { files, expected }
}
