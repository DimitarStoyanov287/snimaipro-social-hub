// Canvas renderer for caption PNGs: transparent 1080x1920, one still per cue, plus the entry animation frames for style B.
// The font family of the style must already be registered (see fonts.ts).
import { animCaptionFile, animFrameCount, type CaptionCue, staticCaptionFile } from './captions';
import { type CaptionStyle, FRAME_H, FRAME_W, fontCss } from './captionStyles';
import type { FpsInfo } from './timecode';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

/**
 * Makes a canvas. The default uses OffscreenCanvas or a DOM canvas (browser). Node passes one backed by @napi-rs/canvas
 * (a cast is needed there, the shapes match at runtime) and a `toPng` encoder for it.
 */
export type CanvasFactory = (w: number, h: number) => AnyCanvas;
export type PngEncoder = (canvas: AnyCanvas) => Promise<Uint8Array>;
export interface RenderEnv { createCanvas?: CanvasFactory; encodePng?: PngEncoder }

/** Position inside the entry animation: which frame of how many (0 based). */
export interface AnimPos { frame: number; frames: number }

export function makeCanvas(w = FRAME_W, h = FRAME_H): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Per character blur on a full frame canvas is very slow, so animated text is drawn on a band and copied. */
const scratches = new WeakMap<CanvasFactory, AnyCanvas>();
function scratchBand(h: number, create: CanvasFactory): { canvas: AnyCanvas; ctx: Ctx } {
  let scratch = scratches.get(create);
  if (!scratch || scratch.height < h) { scratch = create(FRAME_W, h); scratches.set(create, scratch); }
  const ctx = scratch.getContext('2d') as Ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, scratch.width, scratch.height);
  return { canvas: scratch, ctx };
}

function canvasToBlob(c: AnyCanvas): Promise<Blob> {
  if ('convertToBlob' in c) return c.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG не се получи.'))), 'image/png'));
}

const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

/** Width of text with per character advance plus tracking (no kerning, as measured on the reference). */
export function measureTracked(ctx: Ctx, text: string, spacing: number): number {
  const chars = Array.from(text);
  let w = 0;
  for (const ch of chars) w += ctx.measureText(ch).width;
  return w + spacing * Math.max(0, chars.length - 1);
}

/** Greedy wrap by measured width. */
export function wrapTracked(ctx: Ctx, text: string, maxW: number, spacing: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const w of text.split(' ').filter(Boolean)) {
    const t = cur ? `${cur} ${w}` : w;
    if (cur && measureTracked(ctx, t, spacing) > maxW) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

export interface Layout { size: number; spacing: number; lines: string[] }

/** Lines at the style size; if the text needs more lines than allowed, the size shrinks a little (down to 80%). */
export function layoutText(ctx: Ctx, style: CaptionStyle, text: string): Layout {
  const min = Math.floor(style.size * 0.8);
  for (let size = style.size; ; size -= 1) {
    ctx.font = fontCss(style, size);
    const spacing = style.tracking * size;
    const lines = wrapTracked(ctx, text, style.maxWidth, spacing);
    if (lines.length <= style.maxLines || size <= min) return { size, spacing, lines };
  }
}

/** Draw one cue onto a context (already cleared). Exposed for tests and previews. */
export function drawCue(target: Ctx, style: CaptionStyle, text: string, anim?: AnimPos, createCanvas: CanvasFactory = makeCanvas): void {
  const lay = layoutText(target, style, text);
  const { size, spacing, lines } = lay;
  const a = style.animation;
  const useAnim = !!anim && !!a;
  let t = 1;
  let alpha = 1;
  let dy = 0;
  if (useAnim && a && anim) {
    t = (anim.frame + 1) / (anim.frames + 1);
    alpha = Math.min(1, (anim.frame + 1) / Math.max(1, a.fadeFrames));
    dy = a.slidePx * (1 - easeOut(t));
  }
  const canBlur = useAnim && 'filter' in target;
  const lh = size * style.lineHeight;
  const y0 = style.centerY - ((lines.length - 1) * lh) / 2 + dy;

  // Band around the text for animated frames: draw there, then copy onto the frame.
  const pad = Math.ceil(size * 0.9 + (style.animation?.blurPx ?? 0) * 3);
  const top = Math.max(0, Math.floor(y0 - lh / 2 - pad));
  const bandH = Math.min(FRAME_H - top, Math.ceil((lines.length - 1) * lh + lh + 2 * pad));
  const band = canBlur ? scratchBand(bandH, createCanvas) : null;
  const ctx: Ctx = band ? band.ctx : target;
  if (band) ctx.translate(0, -top);

  ctx.font = fontCss(style, size);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = style.color;
  ctx.strokeStyle = style.color;
  ctx.lineJoin = 'round';
  ctx.lineWidth = style.strokePx;
  if (style.shadow) { ctx.shadowColor = style.shadow.color; ctx.shadowBlur = style.shadow.blur; }
  if (!band) ctx.globalAlpha = alpha;

  let charNo = 0;
  const total = lines.reduce((n, l) => n + Array.from(l).length, 0);
  lines.forEach((line, li) => {
    const y = y0 + li * lh;
    let x = FRAME_W / 2 - measureTracked(ctx, line, spacing) / 2;
    for (const ch of Array.from(line)) {
      if (canBlur && a) {
        const delay = total > 1 ? (a.stagger * charNo) / (total - 1) : 0;
        const blur = a.blurPx * (1 - easeOut((t - delay) / (1 - a.stagger)));
        (ctx as CanvasRenderingContext2D).filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : 'none';
      }
      if (style.strokePx > 0) ctx.strokeText(ch, x, y);
      ctx.fillText(ch, x, y);
      x += ctx.measureText(ch).width + spacing;
      charNo++;
    }
  });
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  if (band) {
    (ctx as CanvasRenderingContext2D).filter = 'none';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    target.globalAlpha = alpha;
    (target as CanvasRenderingContext2D).drawImage(band.canvas as CanvasImageSource, 0, 0, FRAME_W, bandH, 0, top, FRAME_W, bandH);
  }
  target.globalAlpha = 1;
}

/** Reusable renderer: one canvas, cleared between frames. */
export class CaptionRenderer {
  private createCanvas: CanvasFactory;
  private canvas: AnyCanvas;
  private ctx: Ctx;

  constructor(readonly style: CaptionStyle, private env: RenderEnv = {}) {
    this.createCanvas = env.createCanvas ?? makeCanvas;
    this.canvas = this.createCanvas(FRAME_W, FRAME_H);
    this.ctx = this.canvas.getContext('2d') as Ctx;
  }

  private draw(text: string, anim?: AnimPos): void {
    this.ctx.clearRect(0, 0, FRAME_W, FRAME_H);
    drawCue(this.ctx, this.style, text, anim, this.createCanvas);
  }

  async render(text: string, anim?: AnimPos): Promise<Blob> {
    this.draw(text, anim);
    return canvasToBlob(this.canvas);
  }

  /** PNG bytes (needs `encodePng` in the environment, for Node). */
  async renderBytes(text: string, anim?: AnimPos): Promise<Uint8Array> {
    if (!this.env.encodePng) throw new Error('encodePng is not set');
    this.draw(text, anim);
    return this.env.encodePng(this.canvas);
  }
}

export interface RenderedPng { path: string; blob: Blob }

/**
 * PNGs for all cues: static per cue, plus for style B the entry animation frames. Yields to the browser between
 * images so the page stays responsive; `onProgress(done, total)` fires after every image.
 */
export async function renderCaptionSet(
  cues: CaptionCue[], style: CaptionStyle, fps: FpsInfo, onProgress?: (done: number, total: number) => void,
): Promise<RenderedPng[]> {
  const r = new CaptionRenderer(style);
  const n = animFrameCount(style, fps);
  const total = cues.length * (1 + n);
  const out: RenderedPng[] = [];
  let done = 0;
  const tick = async () => {
    onProgress?.(++done, total);
    await new Promise<void>((res) => setTimeout(res, 0));
  };
  for (const cue of cues) {
    out.push({ path: staticCaptionFile(cue), blob: await r.render(cue.text) });
    await tick();
    for (let k = 0; k < n; k++) {
      out.push({ path: animCaptionFile(cue, k), blob: await r.render(cue.text, { frame: k, frames: n }) });
      await tick();
    }
  }
  return out;
}
