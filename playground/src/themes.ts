/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

/**
 * VS Code-like theme variables for running views outside of VS Code. VS Code
 * sets these as inline styles on `<html>` (which some components parse), and
 * adds a `vscode-dark`/`vscode-light` class to `<body>`; we do the same.
 */

const common = {
  'font-family': '-apple-system, BlinkMacSystemFont, "Segoe WPC", "Segoe UI", sans-serif',
  'font-size': '13px',
  'font-weight': 'normal',
  'editor-font-family': 'Consolas, "Courier New", monospace',
  'editor-font-size': '14px',
  'editor-font-weight': 'normal',
};

export const themes = {
  dark: {
    ...common,
    foreground: '#cccccc',
    descriptionForeground: '#9d9d9d',
    errorForeground: '#f85149',
    focusBorder: '#0078d4',
    'icon-foreground': '#cccccc',
    'widget-shadow': '#0000005c',
    'editor-background': '#1f1f1f',
    'editor-foreground': '#cccccc',
    'editor-selectionBackground': '#264f78',
    'editor-findMatchHighlightBackground': '#ea5c0055',
    'editorLineNumber-foreground': '#6e7681',
    'editorWidget-background': '#202020',
    'editorWidget-border': '#454545',
    'editorHoverWidget-background': '#202020',
    'editorHoverWidget-border': '#454545',
    'editorHoverWidget-foreground': '#cccccc',
    'input-background': '#313131',
    'input-foreground': '#cccccc',
    'input-border': '#3c3c3c',
    'input-placeholderForeground': '#989898',
    'inputOption-activeBackground': '#2489db82',
    'inputOption-activeBorder': '#2488db',
    'inputOption-activeForeground': '#ffffff',
    'inputValidation-errorBackground': '#5a1d1d',
    'inputValidation-errorBorder': '#be1100',
    'button-background': '#0078d4',
    'button-foreground': '#ffffff',
    'button-hoverBackground': '#026ec1',
    'button-secondaryBackground': '#313131',
    'button-secondaryForeground': '#cccccc',
    'button-secondaryHoverBackground': '#3c3c3c',
    'toolbar-hoverBackground': '#5a5d5e50',
    'list-hoverBackground': '#2a2d2e',
    'list-activeSelectionBackground': '#04395e',
    'list-activeSelectionForeground': '#ffffff',
    'list-inactiveSelectionBackground': '#37373d',
    'list-focusOutline': '#0078d4',
    'list-highlightForeground': '#2aaaff',
    'tree-indentGuidesStroke': '#585858',
    'panel-border': '#2b2b2b',
    'sideBar-background': '#181818',
    'sideBar-foreground': '#cccccc',
    'progressBar-background': '#0078d4',
    'textLink-foreground': '#4daafc',
    'textLink-activeForeground': '#4daafc',
    'badge-background': '#616161',
    'badge-foreground': '#f8f8f8',
    'scrollbarSlider-background': '#79797966',
    'scrollbarSlider-hoverBackground': '#646464b3',
    'scrollbarSlider-activeBackground': '#bfbfbf66',
    'charts-foreground': '#cccccc',
    'charts-lines': '#cccccc80',
    'charts-red': '#f14c4c',
    'charts-blue': '#3794ff',
    'charts-yellow': '#cca700',
    'charts-orange': '#d18616',
    'charts-green': '#89d185',
    'charts-purple': '#b180d7',
  },
  light: {
    ...common,
    foreground: '#3b3b3b',
    descriptionForeground: '#3b3b3b',
    errorForeground: '#f85149',
    focusBorder: '#005fb8',
    'icon-foreground': '#3b3b3b',
    'widget-shadow': '#00000029',
    'editor-background': '#ffffff',
    'editor-foreground': '#3b3b3b',
    'editor-selectionBackground': '#add6ff',
    'editor-findMatchHighlightBackground': '#ea5c0055',
    'editorLineNumber-foreground': '#6e7681',
    'editorWidget-background': '#f8f8f8',
    'editorWidget-border': '#c8c8c8',
    'editorHoverWidget-background': '#f8f8f8',
    'editorHoverWidget-border': '#c8c8c8',
    'editorHoverWidget-foreground': '#3b3b3b',
    'input-background': '#ffffff',
    'input-foreground': '#3b3b3b',
    'input-border': '#cecece',
    'input-placeholderForeground': '#767676',
    'inputOption-activeBackground': '#bed6ed',
    'inputOption-activeBorder': '#005fb8',
    'inputOption-activeForeground': '#000000',
    'inputValidation-errorBackground': '#f2dede',
    'inputValidation-errorBorder': '#be1100',
    'button-background': '#005fb8',
    'button-foreground': '#ffffff',
    'button-hoverBackground': '#0258a8',
    'button-secondaryBackground': '#e5e5e5',
    'button-secondaryForeground': '#3b3b3b',
    'button-secondaryHoverBackground': '#cccccc',
    'toolbar-hoverBackground': '#b8b8b850',
    'list-hoverBackground': '#f2f2f2',
    'list-activeSelectionBackground': '#e8e8e8',
    'list-activeSelectionForeground': '#000000',
    'list-inactiveSelectionBackground': '#e4e6f1',
    'list-focusOutline': '#005fb8',
    'list-highlightForeground': '#0066bf',
    'tree-indentGuidesStroke': '#a9a9a9',
    'panel-border': '#e5e5e5',
    'sideBar-background': '#f8f8f8',
    'sideBar-foreground': '#3b3b3b',
    'progressBar-background': '#005fb8',
    'textLink-foreground': '#005fb8',
    'textLink-activeForeground': '#005fb8',
    'badge-background': '#cccccc',
    'badge-foreground': '#3b3b3b',
    'scrollbarSlider-background': '#64646466',
    'scrollbarSlider-hoverBackground': '#646464b3',
    'scrollbarSlider-activeBackground': '#00000099',
    'charts-foreground': '#3b3b3b',
    'charts-lines': '#3b3b3b80',
    'charts-red': '#e51400',
    'charts-blue': '#1a85ff',
    'charts-yellow': '#bf8803',
    'charts-orange': '#d18616',
    'charts-green': '#388a34',
    'charts-purple': '#652d90',
  },
};

export type ThemeName = keyof typeof themes;

/** Applies a theme to the document the way VS Code does for webviews. */
export const applyTheme = (name: ThemeName) => {
  const html = document.documentElement;
  html.removeAttribute('style');
  for (const [key, value] of Object.entries(themes[name])) {
    html.style.setProperty(`--vscode-${key}`, value);
  }
  document.body.classList.remove('vscode-dark', 'vscode-light');
  document.body.classList.add(`vscode-${name}`);
  document.body.dataset.vscodeThemeKind = `vscode-${name}`;
};
