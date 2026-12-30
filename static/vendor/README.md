# Vendored libraries

Unmodified browser builds, kept here so the wallet never runs code fetched from
someone else's server. `sha256sum -c SHA256SUMS` checks them.

| File | Source | Licence |
|---|---|---|
| `cashu-ts-4.15.0.js` | [release file `cashu-ts.iife.js`](https://github.com/cashubtc/cashu-ts/releases/tag/v4.15.0) of the Cashu project's TypeScript library | MIT or Apache-2.0 |
| `nostr-tools-2.27.0.js` | `lib/nostr.bundle.js` in the [npm package](https://www.npmjs.com/package/nostr-tools/v/2.27.0) | Unlicense |
| `qrcode-generator-2.0.4.js` | `dist/qrcode.js` in the [npm package](https://www.npmjs.com/package/qrcode-generator/v/2.0.4) | MIT, © 2009 Kazuhiko Arase |

The first two include the `@noble` and `@scure` cryptography libraries
(MIT, © Paul Miller).

To update one, add the new file, change its name in `static/index.html`, rewrite
`SHA256SUMS`, and run both checks in the main README.

## MIT licence

cashu-ts: Copyright (c) 2023 Cashu
@noble and @scure: Copyright (c) 2022 Paul Miller (https://paulmillr.com)
qrcode-generator: Copyright (c) 2009 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
