# Parser references and regression tests

Rattlebuild uses the [ECMA-262 draft](https://tc39.es/ecma262/) for JavaScript grammar, static semantics and evaluation order. CSS rules are split across W3C modules. TypeScript and JSX add separate syntax. The [pinned esbuild corpus](../test/upstream/) checks observable compatibility, including formatting, error recovery and diagnostic text. The links below identify the rules used in the implementation. They do not certify full conformance.

## ECMAScript

| Rule | What to check | Implementation |
| --- | --- | --- |
| [Lexical grammar](https://tc39.es/ecma262/multipage/ecmascript-language-lexical-grammar.html#sec-ecmascript-language-lexical-grammar) | A slash after a control head can start a regular expression. A slash after a call can be division. | [lexer.rt](../src/lexer.rt) `walk`, `regex` |
| [Line terminators](https://tc39.es/ecma262/multipage/ecmascript-language-lexical-grammar.html#sec-line-terminators) and [automatic semicolon insertion](https://tc39.es/ecma262/multipage/ecmascript-language-lexical-grammar.html#sec-rules-of-automatic-semicolon-insertion) | Keep line breaks inside block comments. Check restricted productions, EOF and the special [do-while](https://tc39.es/ecma262/multipage/ecmascript-language-statements-and-declarations.html#sec-do-while-statement) terminator. | [lexer.rt](../src/lexer.rt) `walk`, [parser.rt](../src/parser.rt) `end`, `statement` |
| [Return](https://tc39.es/ecma262/multipage/ecmascript-language-statements-and-declarations.html#sec-return-statement) and [throw](https://tc39.es/ecma262/multipage/ecmascript-language-statements-and-declarations.html#sec-throw-statement) | A newline can terminate a return. A throw requires an expression on the same line. | `statement` |
| [Updates](https://tc39.es/ecma262/multipage/ecmascript-language-expressions.html#sec-update-expressions) and [exponentiation](https://tc39.es/ecma262/multipage/ecmascript-language-expressions.html#sec-exp-operator) | Check the line break before a postfix update, the left operand category and right associativity. | `expr_in` |
| [Logical and coalescing expressions](https://tc39.es/ecma262/multipage/ecmascript-language-expressions.html#sec-binary-logical-operators) | A coalescing expression and a logical expression need grouping when mixed. Preserve short-circuit evaluation. | `expr_in`, [fold.rt](../src/fold.rt) `binary` |
| [Left-hand sides](https://tc39.es/ecma262/multipage/ecmascript-language-expressions.html#sec-left-hand-side-expressions) and [assignment operators](https://tc39.es/ecma262/multipage/ecmascript-language-expressions.html#sec-assignment-operators) | Track the assignment target across calls, grouping and optional chains. Check tags and updates before folding. | `Target`, `expr_in` |
| [Arrows](https://tc39.es/ecma262/multipage/ecmascript-language-functions-and-classes.html#sec-arrow-function-definitions) and [async arrows](https://tc39.es/ecma262/multipage/ecmascript-language-functions-and-classes.html#sec-async-arrow-function-definitions) | Check the assignment expression position, bindings, rest arguments and restricted line breaks. | `arrow_at`, `arrow_body`, `parameter_list` |
| [Functions](https://tc39.es/ecma262/multipage/ecmascript-language-functions-and-classes.html#sec-function-definitions) and [classes](https://tc39.es/ecma262/multipage/ecmascript-language-functions-and-classes.html#sec-class-definitions) | Distinguish `super()`, property access through `super` and `new.target`. Arrows inherit the surrounding context. | `Context`, `class_body`, `expr_in` |

[ECMAScript tests](../test/ecma262.test.mjs) use hand-written inputs and literal expected values. They also check the fixtures with Node's JavaScript engine. The engine runs only in tests. The fixtures use the FunctionBody grammar where indicated by `new Function`. Module semantics have separate [tests](../test/semantics.test.mjs).

Known gaps include binding checks in nested patterns, strict mode, script versus module restrictions, escaped identifiers and lexical goal selection in complex statement contexts. The compiler is not a general-purpose syntax validator.

## CSS

| Module | What to check | Implementation |
| --- | --- | --- |
| CSS Syntax 3 [tokenization](https://www.w3.org/TR/css-syntax-3/#tokenization), [escapes](https://www.w3.org/TR/css-syntax-3/#consume-escaped-code-point) and [URL tokens](https://www.w3.org/TR/css-syntax-3/#consume-url-token) | Keep quoted text, escaped characters and URL contents separate from rule delimiters. | [css.rt](../src/css.rt) `scan`, [css_text.rt](../src/css_text.rt) `escape`, `decode` |
| CSS Syntax 3 [simple blocks](https://www.w3.org/TR/css-syntax-3/#consume-simple-block) and [functions](https://www.w3.org/TR/css-syntax-3/#consume-function) | At EOF, return accumulated values. Rattlebuild pairs delimiters for printing and reports a warning at the original byte position with a note at the opener. | `scan`, [css_warn.rt](../src/css_warn.rt) `unbalanced` |
| CSS Syntax 3 [serialization](https://www.w3.org/TR/css-syntax-3/#serialization) | Preserve required token boundaries. Dropping a comment between a number and a percent sign can produce a percentage. | `separator`, `values` |
| Selectors 4 [grammar](https://www.w3.org/TR/selectors-4/#grammar), [attributes](https://www.w3.org/TR/selectors-4/#attribute-selectors) and [descendants](https://www.w3.org/TR/selectors-4/#descendant-combinators) | Preserve descendant whitespace and check namespace separators, matchers and attribute modifiers. | `values`, `attribute` |
| CSS Values 4 [calculation syntax](https://www.w3.org/TR/css-values-4/#calc-syntax) | Binary addition and subtraction require whitespace on both sides. | `values`, `calc` |
| CSS Variables 1 [custom properties](https://www.w3.org/TR/css-variables-1/#defining-variables) and [substitution](https://www.w3.org/TR/css-variables-1/#using-variables) | Preserve component values and the comma in an empty fallback such as `var(--x,)`. | `declaration`, `values` |
| CSS Nesting 1 [nested rules](https://www.w3.org/TR/css-nesting-1/#nesting) and [nesting selector](https://www.w3.org/TR/css-nesting-1/#nesting-selector) | Keep nested selectors and interleaved declarations in source order. | `rules`, `values` |
| CSS Cascade 5 [imports](https://www.w3.org/TR/css-cascade-5/#at-import) and [layers](https://www.w3.org/TR/css-cascade-5/#at-layer) | Check import placement, layer names and block versus statement forms. | `rules`, `layer` |
| [Media Queries 4](https://www.w3.org/TR/mediaqueries-4/#mq-syntax), [Conditional Rules 3](https://www.w3.org/TR/css-conditional-3/#at-supports) and [Animations 1](https://www.w3.org/TR/css-animations-1/#keyframes) | Check media conditions, support queries and keyframe selectors separately. | `values`, `media`, `keyframes` |

[CSS tests](../test/css.test.mjs) cover formatted output, compression, diagnostic offsets and recovery. CSS support remains partial. In particular, mismatched delimiters and some malformed strings still raise a syntax error. W3C parsing rules do not prescribe esbuild warning text. An output mismatch stays visible in the compatibility report even when both outputs parse.

## TypeScript and JSX

[Instantiation expressions](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html#instantiation-expressions), [parameter properties](https://www.typescriptlang.org/docs/handbook/2/classes.html#parameter-properties) and [JSX in TypeScript](https://www.typescriptlang.org/docs/handbook/jsx.html) have additional rules. [types.rt](../src/types.rt) reads type syntax without modifying JavaScript tokens. The parser commits erasure only after successful lookahead. [jsx.rt](../src/jsx.rt) handles classic JSX lowering. [TypeScript tests](../test/types.test.mjs) cover ambiguous angles, adjacent right shifts, typed arrows, class properties, overloads and TSX.

Parameter properties in derived constructors currently require a direct `super()` statement. Type checking, complete JSX recovery and all class lowering modes remain open.

## Verification

Run the focused tests with `node --test test/ecma262.test.mjs test/css.test.mjs test/types.test.mjs`. Run `npm test` for the project suite. Use the [isolated upstream runner](../test/upstream/README.md) for the separate esbuild compatibility check.
