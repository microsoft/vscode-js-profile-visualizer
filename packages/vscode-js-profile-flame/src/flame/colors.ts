/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Category, ILocationTable } from 'vscode-js-profile-core/src/model/protocol';

/** Visual category of a location; a superset of the model's {@link Category}. */
export const enum ColorClass {
  System = 0,
  User = 1,
  Module = 2,
  Deemphasized = 3,
  GC = 4,
  /** (program), (idle), (root) */
  Meta = 5,
}

export const colorClassNames: { [K in ColorClass]: string } = {
  [ColorClass.System]: 'Runtime / native',
  [ColorClass.User]: 'Your code',
  [ColorClass.Module]: 'node_modules',
  [ColorClass.Deemphasized]: 'Other',
  [ColorClass.GC]: 'Garbage collection',
  [ColorClass.Meta]: 'Idle / program',
};

const nodeModulesRe = /[\\/]node_modules[\\/]/;

/** Added to a {@link ColorClass} for anonymous functions, which get a muted shade (#88). */
export const ANONYMOUS_FLAG = 0x8;

/** The {@link ColorClass} without flags. */
export const baseClass = (c: number) => (c & 0x7) as ColorClass;

const classify = (locations: ILocationTable, i: number): ColorClass => {
  const name = locations.functionName[i];
  if (name === '(garbage collector)') {
    return ColorClass.GC;
  }
  if (name === '(program)' || name === '(idle)' || name === '(root)') {
    return ColorClass.Meta;
  }
  // the model categorizes by whether a source is known; refine by url
  const url = locations.url[i] || '';
  if (url.startsWith('node:') || url.startsWith('internal/')) {
    return ColorClass.System;
  }
  if (nodeModulesRe.test(url) || nodeModulesRe.test(locations.src[i]?.path ?? '')) {
    return ColorClass.Module;
  }
  switch (locations.category[i] as Category) {
    case Category.User:
      return ColorClass.User;
    case Category.Module:
      return ColorClass.Module;
    case Category.Deemphasized:
      return ColorClass.Deemphasized;
    default:
      return ColorClass.System;
  }
};

/** Computes the {@link ColorClass} (plus {@link ANONYMOUS_FLAG}) of every location. */
export const getColorClasses = (locations: ILocationTable) => {
  const out = new Uint8Array(locations.functionName.length);
  for (let i = 0; i < out.length; i++) {
    const name = locations.functionName[i];
    out[i] = classify(locations, i) | (!name || name === '(anonymous)' ? ANONYMOUS_FLAG : 0);
  }
  return out;
};

type Rgb = [number, number, number];

/** Parses any CSS color to RGB using the browser. */
export const parseCssColor = (color: string, fallback: Rgb): Rgb => {
  const ctx = getScratchContext();
  if (!ctx || !color.trim()) {
    return fallback;
  }
  ctx.fillStyle = '#010203';
  ctx.fillStyle = color.trim();
  const v = String(ctx.fillStyle);
  if (v.startsWith('#') && v.length === 7) {
    return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];
  }
  const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : fallback;
};

let scratch: CanvasRenderingContext2D | null | undefined;
const getScratchContext = () => {
  if (scratch === undefined) {
    scratch =
      typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  }
  return scratch;
};

const luminance = ([r, g, b]: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Base HSL (h in degrees, s/l in 0..1) and hue/lightness jitter per class. */
interface IClassStyle {
  h: number;
  s: number;
  l: number;
  dh: number;
  dl: number;
}

const darkStyles: { [K in ColorClass]: IClassStyle } = {
  [ColorClass.System]: { h: 215, s: 0.18, l: 0.36, dh: 10, dl: 0.04 },
  [ColorClass.User]: { h: 28, s: 0.62, l: 0.36, dh: 16, dl: 0.05 },
  [ColorClass.Module]: { h: 172, s: 0.42, l: 0.3, dh: 18, dl: 0.04 },
  [ColorClass.Deemphasized]: { h: 220, s: 0.06, l: 0.27, dh: 0, dl: 0.02 },
  [ColorClass.GC]: { h: 345, s: 0.55, l: 0.4, dh: 6, dl: 0.03 },
  [ColorClass.Meta]: { h: 220, s: 0.05, l: 0.31, dh: 0, dl: 0 },
};

const lightStyles: { [K in ColorClass]: IClassStyle } = {
  [ColorClass.System]: { h: 215, s: 0.25, l: 0.83, dh: 10, dl: 0.03 },
  [ColorClass.User]: { h: 34, s: 0.85, l: 0.74, dh: 16, dl: 0.04 },
  [ColorClass.Module]: { h: 168, s: 0.45, l: 0.72, dh: 18, dl: 0.04 },
  [ColorClass.Deemphasized]: { h: 220, s: 0.08, l: 0.9, dh: 0, dl: 0.02 },
  [ColorClass.GC]: { h: 350, s: 0.7, l: 0.8, dh: 6, dl: 0.03 },
  [ColorClass.Meta]: { h: 220, s: 0.06, l: 0.86, dh: 0, dl: 0 },
};

const hslToRgb = (h: number, s: number, l: number): Rgb => {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (t < 1 / 6) {
      return p + (q - p) * 6 * t;
    }
    if (t < 1 / 2) {
      return q;
    }
    if (t < 2 / 3) {
      return p + (q - p) * (2 / 3 - t) * 6;
    }
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
};

/** murmur3's 32-bit finalizer */
const hash = (n: number) => {
  n ^= n >>> 16;
  n = Math.imul(n, 0x85ebca6b);
  n ^= n >>> 13;
  n = Math.imul(n, 0xc2b2ae35);
  n ^= n >>> 16;
  return n >>> 0;
};

export interface IFlameTheme {
  dark: boolean;
  background: Rgb;
  foreground: string;
  /** Text drawn on boxes. */
  boxText: string;
  boxTextDim: string;
  grid: string;
  headerBackground: string;
  focus: string;
  selection: string;
  hoverOverlay: string;
  measure: string;
  fontFamily: string;
}

/** Reads the theme from the VS Code CSS variables. */
export const readTheme = (el: HTMLElement = document.body): IFlameTheme => {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const background = parseCssColor(v('--vscode-editor-background', '#1e1e1e'), [30, 30, 30]);
  const dark = luminance(background) < 0.5;
  const foreground = v('--vscode-editor-foreground', dark ? '#cccccc' : '#333333');
  return {
    dark,
    background,
    foreground,
    boxText: dark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.86)',
    boxTextDim: dark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)',
    grid: dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.08)',
    headerBackground: v('--vscode-editor-background', dark ? '#1e1e1e' : '#ffffff'),
    focus: v('--vscode-focusBorder', '#007fd4'),
    selection: v('--vscode-editor-selectionBackground', dark ? '#264f78' : '#add6ff'),
    hoverOverlay: dark ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.45)',
    measure: v('--vscode-charts-blue', '#3794ff'),
    fontFamily: v('--vscode-font-family', 'system-ui, sans-serif'),
  };
};

/** Color of a location, as RGB. `cls` may include {@link ANONYMOUS_FLAG}. */
export const locationColor = (theme: IFlameTheme, cls: number, locationId: number): Rgb => {
  const style =
    (theme.dark ? darkStyles : lightStyles)[baseClass(cls)] ?? darkStyles[ColorClass.System];
  const anonymous = (cls & ANONYMOUS_FLAG) !== 0;
  const hv = hash(locationId + 1);
  const jitterH = ((hv & 0xff) / 255 - 0.5) * 2 * style.dh;
  const jitterL = (((hv >>> 8) & 0xff) / 255 - 0.5) * 2 * style.dl;
  const l = style.l + jitterL + (anonymous ? (theme.dark ? -0.05 : 0.05) : 0);
  return hslToRgb(
    style.h + jitterH,
    anonymous ? style.s * 0.45 : style.s,
    Math.min(1, Math.max(0, l)),
  );
};

/** Swatch for a class, for legends. */
export const classSwatch = (theme: IFlameTheme, cls: number) => {
  const [r, g, b] = locationColor(theme, cls, 0);
  return `rgb(${r},${g},${b})`;
};

/**
 * Fills RGBA (bytes) colors for each box. Boxes that don't match the active
 * filter are blended most of the way into the background.
 */
export const computeBoxColors = (
  theme: IFlameTheme,
  locationIds: ArrayLike<number>,
  classes: Uint8Array,
  matches: ArrayLike<number> | undefined,
  out = new Uint8Array(locationIds.length * 4),
) => {
  const cache = new Map<number, number>();
  const [br, bg, bb] = theme.background;
  const dimAmount = 0.78;
  for (let i = 0; i < locationIds.length; i++) {
    const loc = locationIds[i];
    let packed = cache.get(loc);
    if (packed === undefined) {
      const [r, g, b] = locationColor(theme, classes[loc], loc);
      packed = (r << 16) | (g << 8) | b;
      cache.set(loc, packed);
    }
    let r = (packed >>> 16) & 0xff;
    let g = (packed >>> 8) & 0xff;
    let b = packed & 0xff;
    if (matches && !matches[i]) {
      r = r + (br - r) * dimAmount;
      g = g + (bg - g) * dimAmount;
      b = b + (bb - b) * dimAmount;
    }
    const o = i * 4;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = 255;
  }
  return out;
};
