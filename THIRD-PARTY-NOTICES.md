# Third-party notices

This extension bundles the following third-party software in its shipped
build output (`ui/main.js`, `ui/block.js`, and `ui/d2-worker.js` when the
optional worker tier is built).

## @terrastruct/d2 (D2.js) 0.3.0

- Licence: Mozilla Public License 2.0 (MPL-2.0)
- Source: https://github.com/terrastruct/d2 and https://www.npmjs.com/package/@terrastruct/d2
- Licence text: https://www.mozilla.org/en-US/MPL/2.0/ (also shipped inside the npm package as `LICENSE.txt`)
- What is bundled: the D2 compiler and layout engine compiled to WebAssembly,
  inlined in the browser bundles. The package's browser worker is only copied
  to `ui/d2-worker.js` when the optional `wasm-worker` tier is built.
- The D2 source code is available from the repository above. This extension does not
  modify D2 itself; the MPL-2.0 applies to the D2 files only, and the rest of this
  extension remains under the MIT licence (see `LICENSE`).
- The npm package's own `THIRD_PARTY_NOTICES.txt` lists the notices for the
  components compiled into the WebAssembly binary.

## Other runtime dependencies

None. `@openchamber/sdk` and the build tools (TypeScript, esbuild, vitest,
happy-dom) are development dependencies. The SDK is bundled into the UI build
when the UI imports it; the others are not shipped.
