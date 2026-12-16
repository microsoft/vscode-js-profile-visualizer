/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

/**
 * Critical CSS for the loading shell. Inlined in the webview HTML so the
 * first paint (themed background + spinner) happens before any bundle is
 * loaded. The `#shell` element is hidden by the client once the model is
 * ready (see client/shell.ts). Shared with the playground.
 */
export const shellCss = `
html, body { height: 100%; margin: 0; padding: 0; }
body {
  background: var(--vscode-editor-background);
  color: var(--vscode-editor-foreground);
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size, 13px);
  overflow: hidden;
}
#root { height: 100%; }
#shell {
  position: fixed; inset: 0; display: flex; flex-direction: column; gap: 12px;
  align-items: center; justify-content: center; pointer-events: none;
  background: var(--vscode-editor-background); z-index: 1000;
}
#shell[hidden] { display: none; }
#shell .spinner {
  width: 24px; height: 24px; border-radius: 50%;
  border: 2px solid var(--vscode-progressBar-background, #0e70c0);
  border-right-color: transparent;
  animation: shell-spin 0.8s linear infinite;
}
#shell .label { opacity: 0.8; }
#shell .bar { width: 200px; height: 2px; background: var(--vscode-editorWidget-border, #8884); }
#shell .bar > div {
  height: 100%; width: 0; background: var(--vscode-progressBar-background, #0e70c0);
  transition: width 0.1s;
}
#shell.error .spinner, #shell.error .bar { display: none; }
#shell.error .label { color: var(--vscode-errorForeground, #f48771); opacity: 1; }
@keyframes shell-spin { to { transform: rotate(360deg); } }
`;

/** Markup of the loading shell. */
export const shellHtml =
  '<div id="shell" role="status" aria-live="polite"><div class="spinner"></div>' +
  '<div class="label">Loading profile…</div><div class="bar"><div></div></div></div>';
