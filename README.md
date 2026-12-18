# vscode-js-profile-visualizer

VS Code extensions for viewing JavaScript CPU profiles, heap profiles, heap snapshots and performance traces. They pair with the [JavaScript debugger](https://github.com/microsoft/vscode-js-debug), which records the profiles.

- [Table Visualizer for JavaScript Profiles](./packages/vscode-js-profile-table/README.md) (`ms-vscode.vscode-js-profile-table`): bottom-up and top-down tables, callers and callees, heap snapshot summary with retainers, and code lenses.
- [Flame Chart Visualizer for JavaScript Profiles](./packages/vscode-js-profile-flame/README.md) (`ms-vscode.vscode-js-profile-flame`): chronological and left-heavy flame charts, the performance trace timeline, the heap snapshot retainers graph, and the Realtime Performance view.

The rest of this file is for contributors. For how to use the extensions, follow the links above.

## Architecture

Profiles are parsed and queried by Rust models compiled to WebAssembly: the `@vscode/v8-profile-wasm` package from [vscode-v8-heap-tools](https://github.com/microsoft/vscode-v8-heap-tools), built on its `v8-profile-parser` (CPU and heap profiles) and `v8-heap-parser` (heap snapshots) crates. Each open document has one model, in a worker owned by the extension host. The model is shared by every view of the document, in both extensions (through a registry on `globalThis`), and by the code lenses. Webviews never receive the whole profile. They send small, paged queries (tree children, a level-of-detail slice of the flame chart, a page of heap objects) and render the results.

```
 webview (table / flame)          extension host                     model worker
┌───────────────────────┐ postMessage ┌──────────────────────┐ postMessage ┌──────────────────────────┐
│ preact / WebGL views  │────────────▶│ ProfileEditorProvider│────────────▶│ modelWorker.ts           │
│ ModelClient (paged    │◀────────────│ ModelDocument        │◀────────────│  @vscode/v8-profile-wasm │
│ queries, query parser)│  results    │ code lenses          │  results    │  CallTreeModel /         │
└───────────────────────┘             └──────────────────────┘  progress   │  HeapSnapshot            │
                                                                           └──────────────────────────┘
```

- `packages/vscode-js-profile-core/src/model/protocol.ts` is the contract between all three. It defines the methods (`callTree.*`, `heap.*` and `trace.*`), their argument and result shapes, the query AST and the worker messages. Values are microseconds for CPU profiles and bytes for heap profiles, and bulk data is sent as typed arrays.
- On desktop, the model runs in a Node `worker_threads` worker that reads files on disk itself. For other file systems, and on the web, the host reads the file and sends its contents to the worker. On the web, the worker is a Web Worker started from a Blob URL. Heap snapshots are always fed to the parser incrementally. The worker reports load progress to the views. The host forwards each webview's requests with a per-webview client id, so each view has its own filter. A worker is stopped a few seconds after the last view using it closes (code lenses don't keep it alive), and if the file changes on disk, its model is discarded so the next open reparses it.
- Performance traces (`kind: 'trace'`, the `trace.*` methods) are parsed by the wasm `TraceParser`, which also gunzips. The timeline queries tracks, summaries and markers. Call trees come from the CPU samples of one thread: `trace.selectCallTree(threadId, start?, end?)` selects, per client, which thread and time range that client's `callTree.*` requests use (without a selection, the default thread's full call tree). The worker caches these call trees in an LRU cache shared by clients that select the same thread and range, and frees them on eviction or when no client selects them anymore. Filters stay per client on each call tree. This lets the CPU call tree table work on traces unchanged, with a thread picker. The table's trace editor is the default for `Trace-*.json(.gz)`, `*.trace.json(.gz)` and `*.json.gz` (through `workbench.editorAssociations` defaults, since a custom editor's priority can't vary per pattern); the timeline, and other JSON files, are options. The worker sniffs the start of the (decompressed) document and reports files without trace events with `reason: 'notTrace'`; trace editors then reopen them in VS Code's default editor.
- The query language (`@selfTime>1000 foo`) is parsed into a `QueryExpr` AST in the webview (`core/src/ql`) and evaluated in Rust.
- The playground swaps the extension host for a stub host plus a direct Web Worker running the same model worker code.

## Repository layout

| Path | Contents |
| --- | --- |
| `packages/vscode-js-profile-core` | Code shared by both extensions, which is bundled into each of them. `src/model`: protocol, worker, host-side `ModelDocument` and transports. `src/editor`: custom editor provider and webview bridge. `src/client`: webview-side client, host API and shared UI. `src/ql`: query parser. Also code lenses, source locations and opening files. |
| `packages/vscode-js-profile-table` | Table extension: preact views (`src/views`) and the lazy tree table (`src/tree`). |
| `packages/vscode-js-profile-flame` | Flame chart extension: WebGL flame chart (`src/flame`), call tree and retainers views (`src/views`, `src/retainers`), Realtime Performance view (`src/realtime`). |
| `playground` | Dev page that runs the views in a browser against the model worker, with Playwright e2e tests in `playground/e2e`. |
| `test/vscode` | Integration tests in real VS Code: desktop (`suite`, mocha) and web (`web`, Playwright). |
| `scripts/build.mjs` | esbuild configuration for all bundles (extension hosts, webviews, workers). It also copies the wasm binary and codicons into each extension's `out/`. |
| `scripts/bench` | Before/after performance benchmarks. See the header of each script. |

## Building

The extensions use the published `@vscode/v8-profile-wasm` package.

```sh
npm install
npm run compile        # production builds of both extensions (compile:table / compile:flame for one)
```

- `npm run compile:dev` builds without minification, and `npm run watch` rebuilds everything on change (`watch:table` or `watch:flame` for one extension).
- The launch configurations in `.vscode` run both extensions in desktop VS Code or in the web extension host.
- `npm run pack` builds both extensions and packages them as `.vsix` files.

## Playground

`npm run playground` serves http://localhost:5199. It runs the table and flame views outside of VS Code against the model worker, with light and dark themes and a log of host calls. Load profiles from the file picker, by drag and drop, or from the fixtures in `../vscode-v8-heap-tools/fixtures` (set `PROFILE_FIXTURES` to use another folder). Use `?fixture=small.cpuprofile&view=table` (or `view=flame`) to open a fixture directly. Traces (`.json`/`.json.gz` fixtures, served as-is) open with `?fixture=chrome-page.json.gz&view=trace` for the timeline or `view=table` for the call tree table.

## Testing

Tests and the playground use fixtures and fixture-generation scripts from [vscode-v8-heap-tools](https://github.com/microsoft/vscode-v8-heap-tools). Check it out next to this repository:

```sh
git clone https://github.com/microsoft/vscode-v8-heap-tools ../vscode-v8-heap-tools
```

Some tests use large fixtures that aren't committed. Generate them once into `../vscode-v8-heap-tools/fixtures` (tests that need them skip themselves when they're missing):

```sh
node ../vscode-v8-heap-tools/fixtures/generate.mjs --tsc node_modules/typescript/bin/tsc --project packages/vscode-js-profile-core/tsconfig.json
```

This writes `medium.heapsnapshot`, `large.heapprofile`, and `tsc-large.cpuprofile` (a profile of `tsc` type-checking `vscode-js-profile-core`).

| Command | What it runs |
| --- | --- |
| `npm test` | Type checking, lint, format check and unit tests together (`test:types`, `test:lint`, `test:fmt`, `test:unit`). Run `npm run fmt` to fix formatting. |
| `npm run test:unit` | Vitest unit tests (`*.test.ts` under `packages/`), including the model worker against the real wasm. |
| `npm run test:e2e` | Playwright tests against the playground (`playground/e2e`). Run `npx playwright install chromium` once first. |
| `npm run test:integration` | The mocha suite in `test/vscode/suite`, inside desktop VS Code (`@vscode/test-electron`) with both extensions loaded. It covers model sharing between editors, freeing workers, code lenses, corrupt profiles and virtual file systems. |
| `npm run test:web` | Playwright tests in `test/vscode/web`, against VS Code for the web (`@vscode/test-web`). They reach into the webviews to check that the views render, that the model runs in a Web Worker, and that there are no CSP or console errors. `node test/vscode/web/server.mjs` serves the same setup at http://localhost:3123 for manual testing. |

Run `npm run compile` before the integration and web tests, which use the built extensions and copies of the fixtures (`PROFILE_FIXTURES`, as above). The first run downloads VS Code into `.vscode-test` or `.vscode-test-web`. CI (`.github/workflows/ci.yml`) installs the published wasm package, generates fixtures from vscode-v8-heap-tools, and runs every tier.

## Releasing

The extensions bundle the wasm model, so `@vscode/v8-profile-wasm` has to be on npm before you publish them:

1. Publish `@vscode/v8-profile-wasm` from vscode-v8-heap-tools (`npm publish` in `v8-profile-wasm`, whose `prepack` builds the wasm).
2. Update the `@vscode/v8-profile-wasm` version in `packages/vscode-js-profile-core/package.json`, then run `npm install` and commit the lockfile.
3. Bump the extension versions, update `CHANGELOG.md`, then `npm run pack` and publish the `.vsix` files.

## Contributing

This project welcomes contributions and suggestions. Most contributions require you to agree to a Contributor License Agreement (CLA) declaring that you have the right to, and actually do, grant us the rights to use your contribution. For details, visit https://cla.opensource.microsoft.com.

This project has adopted the [Microsoft Open Source Code of Conduct](https://opensource.microsoft.com/codeofconduct/). For more information see the [Code of Conduct FAQ](https://opensource.microsoft.com/codeofconduct/faq/) or contact [opencode@microsoft.com](mailto:opencode@microsoft.com) with any additional questions or comments.
