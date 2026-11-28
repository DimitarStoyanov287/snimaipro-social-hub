// Caption cues for the cut timeline: chunking, text cleanup, timing, gap fill. Pure (no canvas, no DOM).
import type { EditSegment } from '../../types/db';
import type { CaptionStyleId } from '../../types/db';
import { type CaptionStyle, captionStyleOf } from './captionStyles';
import { type CutPlan, cutSubtitleGroups } from './cut';
import type { TimedWord } from './srt';
import { isHesitation } from './text';
import { type FpsInfo, srtTime } from './timecode';

export interface CaptionCue {
  /** 1 based, used for file names. */
  index: number;
  /** Timeline frames: start inclusive, end exclusive. */
  startFrame: number;
  endFrame: number;
  /** Seconds on the frame grid. */
  start: number;
  end: number;
  text: string;
}

const len = (s: string) => Array.from(s).length;
const SENTENCE_END = /[.!?…]["'”’»)]*$/u;
const COMMA_END = /[,;:]["'”’»)]*$/u;

/** Greedy wrap by character count, an estimate until the real font is measured at render time. */
export function estimateLines(text: string, style: CaptionStyle): string[] {
  const words = text.split(' ').filter(Boolean);
  if (style.maxLines === 1 && len(text) <= style.chunk.lineChars) return [text];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && len(next) > style.chunk.lineChars) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Cue text: words joined, whitespace collapsed, a final period dropped. Case, `?`, `!` and commas stay. */
export function cleanCueText(words: Array<{ text: string }>): string {
  let t = words.map((w) => w.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/\.+(["'”’»)]*)$/u, '$1');
  return t.trim();
}

/** Split the words of one group (a take) into cue sized chunks for a style. */
export function chunkWords(words: TimedWord[], style: CaptionStyle): TimedWord[][] {
  const c = style.chunk;
  const out: TimedWord[][] = [];
  let cur: TimedWord[] = [];
  const textOf = (ws: TimedWord[]) => ws.map((w) => w.text).join(' ');
  const fitsLines = (ws: TimedWord[]) => estimateLines(textOf(ws), style).length <= style.maxLines;
  for (const w of words) {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const overflow = cur.length + 1 > c.maxWords
        || len(textOf([...cur, w])) > c.maxChars
        || (style.maxLines > 1 && !fitsLines([...cur, w]));
      let split = overflow;
      if (!split && SENTENCE_END.test(prev.text)) split = true;
      else if (!split && COMMA_END.test(prev.text) && cur.length >= c.commaMinWords) split = true;
      else if (!split && w.start - prev.end > c.pause && cur.length >= c.pauseMinWords) split = true;
      if (split) { out.push(cur); cur = []; }
    }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  // A lone word at the end joins the previous chunk when the style allows it.
  if (out.length > 1 && out[out.length - 1].length < c.minWords) {
    const last = out[out.length - 1];
    const prev = out[out.length - 2];
    const merged = [...prev, ...last];
    const prevEndsSentence = SENTENCE_END.test(prev[prev.length - 1].text);
    const okLen = style.maxLines > 1 ? fitsLines(merged) : len(textOf(merged)) <= c.maxChars + 6;
    if (!prevEndsSentence && merged.length <= c.hardMaxWords && okLen) out.splice(out.length - 2, 2, merged);
  }
  return out;
}

/**
 * Cues from timeline word groups (seconds on the cut timeline): chunk, clean, offset in/out, minimum
 * duration, gap fill, snap to frames, never overlap, never past the end of the timeline.
 */
export function buildCaptionCuesFromGroups(
  groups: TimedWord[][], style: CaptionStyle, fps: FpsInfo, totalFrames: number,
): CaptionCue[] {
  const chunks: TimedWord[][] = [];
  for (const g of groups) {
    const words = g
      .map((w) => ({ ...w, text: w.text.trim() }))
      .filter((w) => w.text && !isHesitation(w.text.replace(/[,.]+$/, '')));
    chunks.push(...chunkWords(words, style));
  }
  chunks.sort((a, b) => a[0].start - b[0].start);

  const f = fps.fps;
  const minFrames = Math.max(1, Math.round(style.minDuration * f));
  const gapFrames = style.gapFill * f;
  // Starts first: on the frame grid, strictly increasing, inside the timeline.
  const items: Array<{ words: TimedWord[]; inF: number; rawOutF: number; text: string }> = [];
  let prevIn = -1;
  for (const ch of chunks) {
    const text = cleanCueText(ch);
    if (!text) continue;
    const inF = Math.max(Math.round((ch[0].start + style.inOffset) * f), prevIn + 1, 0);
    if (inF >= totalFrames) break;
    items.push({ words: ch, inF, rawOutF: Math.round((ch[ch.length - 1].end + style.outOffset) * f), text });
    prevIn = inF;
  }

  const cues: CaptionCue[] = [];
  items.forEach((it, i) => {
    const nextIn = i + 1 < items.length ? items[i + 1].inF : totalFrames;
    let outF = Math.min(it.rawOutF, nextIn);
    outF = Math.min(Math.max(outF, it.inF + minFrames), nextIn);
    outF = Math.max(outF, it.inF + 1);
    if (i + 1 < items.length && nextIn - outF < gapFrames - 1e-9) outF = nextIn;
    cues.push({ index: i + 1, startFrame: it.inF, endFrame: outF, start: it.inF / f, end: outF / f, text: it.text });
  });
  return cues;
}

/** Cues for the chosen takes of a cut plan, for a caption style. */
export function buildCaptionCues(plan: CutPlan, segments: EditSegment[], styleId: CaptionStyleId | CaptionStyle): CaptionCue[] {
  const style = typeof styleId === 'string' ? captionStyleOf(styleId) : styleId;
  if (!plan.items.length) return [];
  return buildCaptionCuesFromGroups(cutSubtitleGroups(plan, segments), style, plan.fps, plan.totalFrames);
}

/** SRT for a cue list: numbered from 1, CRLF, A in up to 2 lines, B in one. */
export function buildCaptionSrt(cues: CaptionCue[], style: CaptionStyle): string {
  return cues
    .map((c, i) => `${i + 1}\r\n${srtTime(c.start)} --> ${srtTime(c.end)}\r\n${estimateLines(c.text, style).join('\r\n')}\r\n`)
    .join('\r\n');
}

// ---------- stills (what the PNG files represent on the timeline) ----------

export interface CaptionStill {
  /** Path inside the export, e.g. captions/cap_0001_in_01.png */
  file: string;
  startFrame: number;
  durFrames: number;
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');
export const staticCaptionFile = (cue: { index: number }) => `captions/cap_${pad(cue.index, 4)}.png`;
export const animCaptionFile = (cue: { index: number }, k: number) => `captions/cap_${pad(cue.index, 4)}_in_${pad(k + 1, 2)}.png`;

/** Frames of the entry animation for a style at a frame rate (0 when the style has none). */
export const animFrameCount = (style: CaptionStyle, fps: FpsInfo): number =>
  style.animation ? Math.max(1, Math.round(style.animation.duration * fps.fps)) : 0;

/** Stills covering each cue exactly: per frame animation stills (style B) then one static still for the rest. */
export function planStills(cues: CaptionCue[], style: CaptionStyle, fps: FpsInfo): CaptionStill[] {
  const out: CaptionStill[] = [];
  const n = animFrameCount(style, fps);
  for (const cue of cues) {
    const dur = cue.endFrame - cue.startFrame;
    const anim = Math.min(n, dur);
    for (let k = 0; k < anim; k++) out.push({ file: animCaptionFile(cue, k), startFrame: cue.startFrame + k, durFrames: 1 });
    if (dur - anim > 0) out.push({ file: staticCaptionFile(cue), startFrame: cue.startFrame + anim, durFrames: dur - anim });
  }
  return out;
}
