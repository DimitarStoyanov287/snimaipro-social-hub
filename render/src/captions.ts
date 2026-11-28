// Caption track for ffmpeg: PNGs from the shared canvas code plus an ffconcat list that lays them on the timeline.
import { createCanvas } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { animCaptionFile, animFrameCount, type CaptionCue, planStills, staticCaptionFile } from '../../web/src/lib/montage/captions';
import { type CanvasFactory, CaptionRenderer, type PngEncoder } from '../../web/src/lib/montage/captionRender';
import { type CaptionStyle, FRAME_H, FRAME_W } from '../../web/src/lib/montage/captionStyles';
import type { FpsInfo } from '../../web/src/lib/montage/timecode';

export const BLANK_FILE = 'captions/blank.png';

export interface ConcatEntry {
  file: string;
  startFrame: number;
  frames: number;
  /** Duration in whole microseconds; cumulative rounding keeps the sum exact to the frame grid. */
  durUs: number;
}

/** Entries covering frames [0, totalFrames): transparent blanks between the cue stills. */
export function planTrack(cues: CaptionCue[], style: CaptionStyle, fps: FpsInfo, totalFrames: number): ConcatEntry[] {
  const raw: Array<{ file: string; startFrame: number; frames: number }> = [];
  let pos = 0;
  const blank = (to: number) => { if (to > pos) { raw.push({ file: BLANK_FILE, startFrame: pos, frames: to - pos }); pos = to; } };
  for (const s of planStills(cues, style, fps)) {
    const start = Math.max(s.startFrame, pos);
    const end = Math.min(s.startFrame + s.durFrames, totalFrames);
    if (end <= start) continue;
    blank(start);
    raw.push({ file: s.file, startFrame: start, frames: end - start });
    pos = end;
  }
  blank(totalFrames);
  const us = (frames: number) => Math.round((frames * fps.num * 1e6) / fps.den);
  return raw.map((e) => ({ ...e, durUs: us(e.startFrame + e.frames) - us(e.startFrame) }));
}

const secs = (us: number) => (us / 1e6).toFixed(6);

/**
 * ffconcat text. The concat demuxer ignores the duration of the last file, so the last file is listed once more
 * without a duration; `-t` on the output (the timeline length) cuts the extra frame.
 */
export function buildConcatList(entries: ConcatEntry[]): string {
  if (!entries.length) return 'ffconcat version 1.0\n';
  const lines = ['ffconcat version 1.0'];
  for (const e of entries) lines.push(`file '${e.file}'`, `duration ${secs(e.durUs)}`);
  lines.push(`file '${entries[entries.length - 1].file}'`);
  return `${lines.join('\n')}\n`;
}

export const totalSeconds = (entries: ConcatEntry[]): number => entries.reduce((n, e) => n + e.durUs, 0) / 1e6;

/** Canvas factory and PNG encoder backed by @napi-rs/canvas. */
export const napiEnv: { createCanvas: CanvasFactory; encodePng: PngEncoder } = {
  createCanvas: ((w: number, h: number) => createCanvas(w, h)) as unknown as CanvasFactory,
  encodePng: async (c) => new Uint8Array(await (c as unknown as { encode(f: 'png'): Promise<Buffer> }).encode('png')),
};

export interface CaptionTrack {
  /** Absolute path of the ffconcat list. */
  listFile: string;
  entries: ConcatEntry[];
  /** PNG files written (blank included). */
  pngCount: number;
}

/** Renders every PNG of the cues (plus the blank) into `dir` and writes `captions.ffconcat` there. Null when there are no cues. */
export async function renderCaptionTrack(
  cues: CaptionCue[], style: CaptionStyle, fps: FpsInfo, totalFrames: number, dir: string,
  onProgress?: (done: number, total: number) => void, env = napiEnv,
): Promise<CaptionTrack | null> {
  if (!cues.length) return null;
  const entries = planTrack(cues, style, fps, totalFrames);
  const r = new CaptionRenderer(style, env);
  const n = animFrameCount(style, fps);
  const total = cues.length * (1 + n) + 1;
  let done = 0;
  const put = async (rel: string, bytes: Uint8Array) => {
    const p = join(dir, rel);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bytes);
    onProgress?.(++done, total);
  };
  // Only render what the list uses (a cue shorter than the animation never shows its last frames).
  const used = new Set(entries.map((e) => e.file));
  const blankCanvas = env.createCanvas(FRAME_W, FRAME_H);
  await put(BLANK_FILE, await env.encodePng(blankCanvas));
  for (const cue of cues) {
    if (used.has(staticCaptionFile(cue))) await put(staticCaptionFile(cue), await r.renderBytes(cue.text));
    else onProgress?.(++done, total);
    for (let k = 0; k < n; k++) {
      if (used.has(animCaptionFile(cue, k))) await put(animCaptionFile(cue, k), await r.renderBytes(cue.text, { frame: k, frames: n }));
      else onProgress?.(++done, total);
    }
  }
  const listFile = join(dir, 'captions.ffconcat');
  await writeFile(listFile, buildConcatList(entries));
  return { listFile, entries, pngCount: used.size + (used.has(BLANK_FILE) ? 0 : 1) };
}
