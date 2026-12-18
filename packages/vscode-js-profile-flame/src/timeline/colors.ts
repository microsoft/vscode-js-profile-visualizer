/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import {
  ITrackBoxes,
  TraceBoxKind,
  TraceCategory,
} from 'vscode-js-profile-core/src/model/protocol';
import { ANONYMOUS_FLAG, baseClass, ColorClass, IFlameTheme } from '../flame/colors';

type Rgb = [number, number, number];

export const categoryNames: { [K in TraceCategory]: string } = {
  [TraceCategory.Scripting]: 'Scripting',
  [TraceCategory.Rendering]: 'Rendering',
  [TraceCategory.Painting]: 'Painting',
  [TraceCategory.Loading]: 'Loading',
  [TraceCategory.GC]: 'GC',
  [TraceCategory.System]: 'System',
  [TraceCategory.GPU]: 'GPU',
  [TraceCategory.Idle]: 'Idle',
  [TraceCategory.Other]: 'Other',
};

export const CATEGORY_COUNT = 9;

/** DevTools' timeline category colors (HSL), light theme. */
const lightHsl: { [K in TraceCategory]: [number, number, number] } = {
  [TraceCategory.Scripting]: [43, 0.83, 0.64],
  [TraceCategory.Rendering]: [256, 0.67, 0.7],
  [TraceCategory.Painting]: [109, 0.33, 0.55],
  [TraceCategory.Loading]: [214, 0.67, 0.66],
  [TraceCategory.GC]: [0, 0, 0.7],
  [TraceCategory.System]: [0, 0, 0.82],
  [TraceCategory.GPU]: [109, 0.33, 0.4],
  [TraceCategory.Idle]: [0, 0, 1],
  [TraceCategory.Other]: [0, 0, 0.76],
};

const hslToRgb = (h: number, s: number, l: number): Rgb => {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
};

/** RGB of a trace category in the theme. Idle is transparent. */
export const categoryColor = (theme: IFlameTheme, category: TraceCategory): Rgb => {
  const [h, s, l] = lightHsl[category] ?? lightHsl[TraceCategory.Other];
  return theme.dark ? hslToRgb(h, s * 0.85, l * 0.82) : hslToRgb(h, s, l);
};

export const categoryCss = (theme: IFlameTheme, category: TraceCategory) => {
  const [r, g, b] = categoryColor(theme, category);
  return `rgb(${r},${g},${b})`;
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

/** Base hue/saturation/lightness and hue jitter for JS frames, by code category. */
const jsStyles: { [K in ColorClass]?: [number, number, number, number] } = {
  [ColorClass.User]: [30, 0.8, 0.72, 10],
  [ColorClass.Module]: [176, 0.45, 0.66, 16],
  [ColorClass.System]: [215, 0.22, 0.76, 10],
  [ColorClass.Deemphasized]: [215, 0.08, 0.8, 0],
  [ColorClass.GC]: [0, 0, 0.7, 0],
  [ColorClass.Meta]: [0, 0, 0.82, 0],
};

/**
 * Pastel color of a JS frame: orange for user code, teal for node_modules,
 * blue-grey for native code, varied per function. Distinct from the yellow
 * of Scripting events.
 */
export const jsFrameColor = (theme: IFlameTheme, cls: number, locationId: number): Rgb => {
  const [h, s, l, dh] = jsStyles[baseClass(cls)] ?? jsStyles[ColorClass.System]!;
  const hv = hash(locationId + 1);
  const hue = h + ((hv & 0xff) / 255 - 0.5) * 2 * dh;
  const light = l + (((hv >>> 8) & 0xff) / 255 - 0.5) * 0.08;
  const sat = cls & ANONYMOUS_FLAG ? s * 0.5 : s;
  return theme.dark ? hslToRgb(hue, sat * 0.85, light * 0.82) : hslToRgb(hue, sat, light);
};

/**
 * RGBA per box: events by category, JS frames by function using the call
 * tree categories (user code / node_modules / native) of `locationClasses`.
 * With an active filter, boxes without the match flag are dimmed.
 */
export const computeTrackColors = (
  theme: IFlameTheme,
  boxes: ITrackBoxes,
  locationClasses: Uint8Array | undefined,
  filterActive: boolean,
) => {
  const n = boxes.x1.length;
  const out = new Uint8Array(n * 4);
  const [br, bg, bb] = theme.background;
  const cache = new Map<number, Rgb>();
  for (let i = 0; i < n; i++) {
    const category = boxes.category[i] as TraceCategory;
    if (category === TraceCategory.Idle) {
      continue; // transparent
    }
    let rgb: Rgb;
    const loc = boxes.locationId[i];
    if (boxes.kind[i] === TraceBoxKind.JsFrame && loc !== 0xffffffff) {
      const key = loc;
      let c = cache.get(key);
      if (!c) {
        c = jsFrameColor(theme, locationClasses?.[loc] ?? ColorClass.User, loc);
        cache.set(key, c);
      }
      rgb = c;
    } else {
      rgb = categoryColor(theme, category);
    }
    let [r, g, b] = rgb;
    // aggregates of tiny events are a lighter shade; non-matches are dimmed
    const fade = filterActive && !(boxes.flags[i] & 4) ? 0.75 : boxes.flags[i] & 8 ? 0.3 : 0;
    if (fade) {
      r += (br - r) * fade;
      g += (bg - g) * fade;
      b += (bb - b) * fade;
    }
    const o = i * 4;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = 255;
  }
  return out;
};
