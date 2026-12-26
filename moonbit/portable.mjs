// Run the same adapter as build.mjs with the checked-in JS target and lexer.
import { transform } from '../index.mjs'
import { compiler } from './frontend.mjs'
import { newSession } from './portable/linker.mjs'
import { parse, init } from './portable/lexer.mjs'

await init()
export const context = () => compiler(parse, newSession, transform)
export const build = input => context()(input)
