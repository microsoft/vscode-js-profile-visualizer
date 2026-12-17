/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { AnyLayer, IBoxLayer } from './boxes';
import { rowRange } from './boxes';
import type { IRange } from './viewport';

/** One layer of boxes to draw, clipped to the given CSS-pixel x ranges. */
export interface ILayerDraw<L extends AnyLayer = IBoxLayer> {
  layer: L;
  /** RGBA bytes per box. */
  colors: Uint8Array;
  /** Bumped whenever `colors` changes. */
  colorsVersion: number;
  clips: [number, number][];
  /** Overrides {@link IFrame.top} for this layer, e.g. for one track of a timeline. */
  top?: number;
  /** Vertical clip in CSS px; defaults to [frame.clipTop, frame.height]. */
  clipY?: [number, number];
}

export interface IFrame {
  /** CSS pixels. */
  width: number;
  height: number;
  dpr: number;
  view: IRange;
  rowHeight: number;
  /** Y (CSS px) of the top of depth 0; negative when scrolled. */
  top: number;
  /** Nothing is drawn above this y (the axis header). */
  clipTop: number;
}

export interface IBoxRenderer {
  readonly kind: 'webgl' | 'canvas2d';
  readonly canvas: HTMLCanvasElement;
  resize(width: number, height: number, dpr: number): void;
  draw(frame: IFrame, layers: ILayerDraw<AnyLayer>[]): void;
  release(layerId: number): void;
  dispose(): void;
}

const vertexShader = `#version 300 es
in vec3 a_box;   // x1, x2 (relative to the layer origin), depth
in vec4 a_color;
uniform vec2 u_view;   // visible start/end relative to the layer origin
uniform vec2 u_canvas; // canvas size in CSS px
uniform vec3 u_rows;   // row height, top of depth 0, device pixel ratio
out vec4 v_color;

float snap(float px) {
  return floor(px * u_rows.z + 0.5) / u_rows.z;
}

void main() {
  float scale = u_canvas.x / (u_view.y - u_view.x);
  float px1 = clamp((a_box.x - u_view.x) * scale, -4.0, u_canvas.x + 4.0);
  float px2 = clamp((a_box.y - u_view.x) * scale, -4.0, u_canvas.x + 4.0);
  float onePx = 1.0 / u_rows.z;
  px1 = snap(px1);
  px2 = snap(px2);
  if (px2 - px1 > 3.0) {
    px2 -= onePx;
  } else {
    px2 = max(px2, px1 + onePx);
  }
  float py1 = u_rows.y + a_box.z * u_rows.x;
  float py2 = py1 + u_rows.x - onePx;
  float x = (gl_VertexID & 1) == 0 ? px1 : px2;
  float y = (gl_VertexID & 2) == 0 ? py1 : py2;
  gl_Position = vec4(x / u_canvas.x * 2.0 - 1.0, 1.0 - y / u_canvas.y * 2.0, 0.0, 1.0);
  v_color = a_color;
}
`;

const fragmentShader = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;
void main() {
  outColor = v_color;
}
`;

const compile = (gl: WebGL2RenderingContext, type: GLenum, source: string) => {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to create shader');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed: ${log}`);
  }
  return shader;
};

interface IGpuLayer {
  vao: WebGLVertexArrayObject;
  boxBuffer: WebGLBuffer;
  colorBuffer: WebGLBuffer;
  colorsVersion: number;
  count: number;
}

class WebGlRenderer implements IBoxRenderer {
  public readonly kind = 'webgl';
  private readonly program: WebGLProgram;
  private readonly uView: WebGLUniformLocation | null;
  private readonly uCanvas: WebGLUniformLocation | null;
  private readonly uRows: WebGLUniformLocation | null;
  private readonly aBox: number;
  private readonly aColor: number;
  private readonly gpu = new Map<number, IGpuLayer>();

  constructor(
    public readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGL2RenderingContext,
  ) {
    const program = gl.createProgram();
    if (!program) {
      throw new Error('Failed to create program');
    }
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertexShader));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragmentShader));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    this.uView = gl.getUniformLocation(program, 'u_view');
    this.uCanvas = gl.getUniformLocation(program, 'u_canvas');
    this.uRows = gl.getUniformLocation(program, 'u_rows');
    this.aBox = gl.getAttribLocation(program, 'a_box');
    this.aColor = gl.getAttribLocation(program, 'a_color');
    gl.clearColor(0, 0, 0, 0);
    gl.disable(gl.DEPTH_TEST);
  }

  public resize(width: number, height: number, dpr: number) {
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
  }

  private upload(draw: ILayerDraw<AnyLayer>) {
    const { gl } = this;
    let entry = this.gpu.get(draw.layer.id);
    if (!entry) {
      const { x1, x2, depth } = draw.layer.boxes;
      const origin = draw.layer.query.start;
      const data = new Float32Array(x1.length * 3);
      for (let i = 0; i < x1.length; i++) {
        data[i * 3] = x1[i] - origin;
        data[i * 3 + 1] = x2[i] - origin;
        data[i * 3 + 2] = depth[i];
      }

      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const boxBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, boxBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(this.aBox);
      gl.vertexAttribPointer(this.aBox, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(this.aBox, 1);

      const colorBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, draw.colors, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(this.aColor);
      gl.vertexAttribPointer(this.aColor, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.vertexAttribDivisor(this.aColor, 1);
      gl.bindVertexArray(null);

      entry = { vao, boxBuffer, colorBuffer, colorsVersion: draw.colorsVersion, count: x1.length };
      this.gpu.set(draw.layer.id, entry);
    } else if (entry.colorsVersion !== draw.colorsVersion) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.colorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, draw.colors, gl.DYNAMIC_DRAW);
      entry.colorsVersion = draw.colorsVersion;
    }
    return entry;
  }

  public draw(frame: IFrame, layers: ILayerDraw<AnyLayer>[]) {
    const { gl } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniform2f(this.uCanvas, frame.width, frame.height);
    gl.enable(gl.SCISSOR_TEST);

    const { dpr } = frame;
    for (const draw of layers) {
      if (!draw.layer.boxes.x1.length) {
        continue;
      }
      const [clipTop, clipBottom] = draw.clipY ?? [frame.clipTop, frame.height];
      const scissorY = Math.max(0, Math.round((frame.height - clipBottom) * dpr));
      const scissorH = Math.max(0, Math.round((clipBottom - clipTop) * dpr));
      if (scissorH <= 0) {
        continue;
      }
      gl.uniform3f(this.uRows, frame.rowHeight, draw.top ?? frame.top, frame.dpr);
      const entry = this.upload(draw);
      const origin = draw.layer.query.start;
      gl.uniform2f(this.uView, frame.view.start - origin, frame.view.end - origin);
      gl.bindVertexArray(entry.vao);
      for (const [a, b] of draw.clips) {
        const x = Math.max(0, Math.floor(a * dpr));
        const w = Math.min(this.canvas.width, Math.ceil(b * dpr)) - x;
        if (w <= 0) {
          continue;
        }
        gl.scissor(x, scissorY, w, scissorH);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, entry.count);
      }
    }
    gl.bindVertexArray(null);
  }

  public release(layerId: number) {
    const entry = this.gpu.get(layerId);
    if (entry) {
      this.gl.deleteVertexArray(entry.vao);
      this.gl.deleteBuffer(entry.boxBuffer);
      this.gl.deleteBuffer(entry.colorBuffer);
      this.gpu.delete(layerId);
    }
  }

  public dispose() {
    for (const id of [...this.gpu.keys()]) {
      this.release(id);
    }
    this.gl.deleteProgram(this.program);
  }
}

class Canvas2dRenderer implements IBoxRenderer {
  public readonly kind = 'canvas2d';
  private readonly ctx: CanvasRenderingContext2D;

  constructor(public readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: true })!;
  }

  public resize(width: number, height: number, dpr: number) {
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
  }

  public draw(frame: IFrame, layers: ILayerDraw<AnyLayer>[]) {
    const { ctx } = this;
    const { dpr, view, width, rowHeight } = frame;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const scale = width / (view.end - view.start);
    const onePx = 1 / dpr;
    for (const { layer, colors, clips, top = frame.top, clipY } of layers) {
      const { x1, x2 } = layer.boxes;
      const [clipTop, clipBottom] = clipY ?? [frame.clipTop, frame.height];
      if (clipBottom <= clipTop) {
        continue;
      }
      const firstRow = Math.max(0, Math.floor((clipTop - top) / rowHeight));
      const lastRow = Math.ceil((clipBottom - top) / rowHeight);
      for (const [a, b] of clips) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(a, clipTop, b - a, clipBottom - clipTop);
        ctx.clip();
        const start = view.start + a / scale;
        const end = view.start + b / scale;
        let lastColor = -1;
        for (let d = firstRow; d <= lastRow; d++) {
          const [from, to] = rowRange(layer, d, start, end);
          const y = top + d * rowHeight;
          for (let i = from; i < to; i++) {
            if (colors[i * 4 + 3] === 0) {
              continue; // transparent, e.g. idle
            }
            const color = (colors[i * 4] << 16) | (colors[i * 4 + 1] << 8) | colors[i * 4 + 2];
            if (color !== lastColor) {
              ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
              lastColor = color;
            }
            const px1 = (x1[i] - view.start) * scale;
            let w = (x2[i] - x1[i]) * scale;
            w = w > 3 ? w - onePx : Math.max(w, onePx);
            ctx.fillRect(px1, y, w, rowHeight - onePx);
          }
        }
        ctx.restore();
      }
    }
  }

  public release() {
    // nothing to release
  }

  public dispose() {
    // nothing to dispose
  }
}

const isSoftwareGl = (gl: WebGL2RenderingContext) => {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer);
  } catch {
    return false;
  }
};

/**
 * Creates the box renderer. 'auto' uses WebGL2 on hardware-accelerated GPUs
 * and Canvas2D otherwise: with software GL (SwiftShader, WARP, llvmpipe),
 * WebGL frames cost ~100ms+ while Canvas2D, which only draws the visible
 * rows, stays well under a millisecond.
 */
export const createRenderer = (prefer: 'auto' | 'webgl' | 'canvas2d' = 'auto'): IBoxRenderer => {
  if (prefer !== 'canvas2d') {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (gl && (prefer === 'webgl' || !isSoftwareGl(gl))) {
      try {
        return new WebGlRenderer(canvas, gl);
      } catch (e) {
        console.warn('WebGL flame renderer unavailable, falling back to canvas', e);
      }
    }
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return new Canvas2dRenderer(document.createElement('canvas'));
};
