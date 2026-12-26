# Contributing

Run `npm ci --ignore-scripts` with Node.js 20 or newer. The checked-in module lets you work on the host and tests without a compiler. See the [source build](docs/guide.md#build-from-source) for Rattle changes.

For a parser fix, add a failing example first. Assert the expected string or runtime result directly. Add a case that should fail cleanly. Only execute hand-written, trusted fixtures in tests. Use fictional input and omit private data from reports.

Run `npm test`, `npm run demo` and `npm run size` before opening a pull request. Include a regenerated module for compiler changes. Report any change to the size budget and explain the tradeoff.

Open a [discussion](https://github.com/renaesop/rattlebuild/discussions) for broader syntax or API proposals. Contributions to the original code are under MIT.
