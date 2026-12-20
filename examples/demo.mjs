import { build, transform } from '../index.mjs'

const result = await transform('const greet = (name: string) => "Hello, " + name;', {
  loader: 'ts',
  minify: true,
})
console.log(result.code)

const { outputFiles } = await build({
  entryPoints: ['main.ts'],
  files: {
    'main.ts': 'import { twice } from "./math.ts"; export const answer = twice(21);',
    'math.ts': 'export function twice(n: number): number { return n * 2 }',
  },
  minify: true,
})
console.log(outputFiles[0].text)
const { answer } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))
console.log('answer =', answer)
