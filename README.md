# vscode-js-profile-visualizer

A custom editor for viewing `.cpuprofile` files in VS Code. Pairs well with our new [JavaScript debugger](https://github.com/microsoft/vscode-js-debug).

![](./table.png)
![](./flame.png)

## Format of .cpuprofile
- **Vscode-js-profile-visualizer**  works for any .cpuprofile file.
- Definition of .cpuprofile format :- _https://chromedevtools.github.io/devtools-protocol/tot/Profiler/#type-Profile_



## Contributing

This is an npm workspace with two extensions (table and flame graph) and a core package that shares the model host, webview client library and some UI between them. Profiles are parsed by the `@vscode/v8-profile-wasm` package from [vscode-v8-heap-tools](https://github.com/microsoft/vscode-v8-heap-tools), which is expected to be checked out (and built with `node v8-profile-wasm/build.mjs`) next to this repo. The models run in a worker owned by the extension host; webviews issue small paged queries over the protocol in `packages/vscode-js-profile-core/src/model/protocol.ts`.

- Everything is bundled with esbuild via `scripts/build.mjs`. `npm run compile` creates production builds of both extensions; `npm run compile:flame` / `compile:table` build only one.
- You can use `npm run watch` to watch _everything_, or, for example, `npm run watch:flame`, to only watch changes to the flame graph extension.
- There's a launch config that runs all extensions, on desktop or in the web extension host.
- `npm run playground` serves a dev page at http://localhost:5199 that runs the same views outside of VS Code against the model worker, with profiles from a file picker, drag and drop, or the fixtures in `../vscode-v8-heap-tools/fixtures` (override with `PROFILE_FIXTURES`). Use e.g. `?fixture=small.cpuprofile&view=table` to open a fixture directly.
- `npm test` runs type checking, lint, format checks and unit tests; `npm run test:e2e` runs Playwright smoke tests against the playground (run `npx playwright install chromium` once first).
- Integration tests run in real VS Code against the built extensions (run `npm run compile` first) and copies of the fixtures (`PROFILE_FIXTURES`, as above). The first run downloads VS Code into `.vscode-test`/`.vscode-test-web`.
  - `npm run test:integration` runs the mocha suite in `test/vscode/suite` inside desktop VS Code (`@vscode/test-electron`), with both extensions loaded: model sharing between editors, worker release, code lenses, corrupt profiles and virtual file systems.
  - `npm run test:web` runs Playwright tests in `test/vscode/web` against VS Code for the web (`@vscode/test-web`), reaching into the webviews to check that the views render, the model runs in a Web Worker, and there are no CSP or console errors. `node test/vscode/web/server.mjs` serves the same setup at http://localhost:3123 for manual testing.
- `npm run pack` builds and packages both extensions as `.vsix` files.
