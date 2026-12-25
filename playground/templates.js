import app from './example/App.tsx?raw'
import view from './example/Landscape.tsx?raw'
import data from './example/trails.ts?raw'
import style from './example/styles.css?raw'

const labels = [
  'Typed functions',
  'Arrays and arrows',
  'Two modules',
  'TSX component',
  'Style sheet',
  'JSON data',
  'Conditional calls',
  'Resource disposal',
  'Target ES2015',
  'Enum and namespace',
  'Virtual plugin',
  'CSS Modules',
  'Build constants',
  'CSS nesting',
  'Field decorator',
]
const examples = [
  [
    'main.ts',
    'interface Item {\n  price: number;\n  quantity: number;\n}\n\n// Calculate the line total\nexport function total(item: Item): number {\n  return item.price * item.quantity;\n}',
  ],
  [
    'main.js',
    'const prices = [8, 13, 21];\n\n// Convert dollars to cents\nexport const cents = prices.map(\n  price => price * 100\n);',
  ],
  ['main.ts', 'import { twice } from "./math.ts";\n\nexport const answer: number = twice(21);'],
  [
    'main.tsx',
    'interface Props { name: string }\n\nexport default function Hello({name = "world"}: Props) {\n  return <h1 className="title">Hello, {name}!</h1>\n}',
  ],
  [
    'main.css',
    '.card {\n  padding: 1rem 2rem 1rem 2rem;\n  width: calc(100% - 2rem);\n  gap: calc(4px + 8px);\n  color: #ff0000;\n}',
  ],
  ['main.json', '{\n  "greeting": "Hello, world!",\n  "count": 42\n}'],
  [
    'main.js',
    'const ready = Boolean(Date.now())\nconst send = value => console.log(value)\nconst retry = () => console.warn("Retry")\n\nif (ready) {\n  send(6 * 7);\n} else {\n  retry(false);\n}',
  ],
  [
    'main.ts',
    'interface FileHandle {\n  read(): string;\n  [Symbol.dispose](): void;\n}\n\nexport function readText(open: () => FileHandle) {\n  using file = open();\n  return file.read();\n}',
  ],
  [
    'main.ts',
    'export class Score {\n  #base = 6;\n\n  async compute(options?: { boost?: number }) {\n    const boost = (await options)?.boost ?? 1;\n    return this.#base ** 2 + boost;\n  }\n}',
    'es2015',
  ],
  [
    'main.ts',
    'export enum Status { Ready = 1, Done }\n\nexport namespace Status {\n  export function label(value: Status) {\n    return Status[value];\n  }\n}\n\nexport const message = Status.label(Status.Done);',
  ],
  ['main.ts', 'import { factor } from "virtual:settings";\n\nexport const answer: number = 21 * factor;'],
  [
    'card.module.css',
    ':global(.theme) .title {\n  color: #ff0000;\n  margin: 8px 8px 8px 8px;\n  animation: 1s ease fade;\n}\n\n@keyframes fade {\n  from { opacity: 0 }\n  to { opacity: 1 }\n}\n\n.card:hover .icon {\n  transform: scale(1.1);\n}',
  ],
  [
    'build.ts',
    'if (DEBUG) console.log("debug mode");\n\nexport const mode = process.env.NODE_ENV;\n\nexport function local(DEBUG: boolean) {\n  return DEBUG;\n}',
  ],
  [
    'nested.css',
    '.card {\n  color: #1f7c;\n\n  & > .label {\n    color: rebeccapurple;\n  }\n\n  @media (width >= 36rem) {\n    inset: 8px 12px;\n  }\n}',
  ],
  [
    'field.ts',
    'function twice() {\n  return function (value: number) {\n    return value * 2;\n  };\n}\n\nclass Score {\n  @twice points: number = 21;\n}\n\nexport const answer = new Score().points;',
    'es2022',
  ],
]

export const templates = [
  {
    name: 'React starter',
    entry: 'App.tsx',
    files: { 'App.tsx': app, 'styles.css': style, 'trails.ts': data, 'Landscape.tsx': view },
    live: true,
  },
  ...examples.map(([entry, source, target], index) => ({
    name: labels[index],
    entry,
    target,
    files:
      entry === 'main.ts' && source.includes('./math.ts')
        ? { [entry]: source, 'math.ts': 'export function twice(n: number): number { return n * 2 }' }
        : { [entry]: source },
  })),
]
