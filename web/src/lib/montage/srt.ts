import { isHesitation } from './text';
import { srtTime } from './timecode';

export interface TimedWord { text: string; start: number; end: number }
export interface Cue { start: number; end: number; lines: string[] }

export const SRT_MAX_CHARS = 42;
export const SRT_MAX_LINES = 2;
export const SRT_MIN_DUR = 1;
export const SRT_MAX_DUR = 6;
export const SRT_PAUSE = 0.4;
/** A comma only ends a cue once it has this many characters, to avoid choppy one-word cues. */
const COMMA_MIN_CHARS = 28;

const len = (s: string) => Array.from(s).length;
const SENTENCE_END = /[.!?…]["'”’»)]*$/u;
const CLAUSE_END = /[,;:]["'”’»)]*$/u;
const ANY_PUNCT_END = /[.!?…,;:]["'”’»)]*$/u;

/** Break words into at most two lines of at most 42 characters, balanced. Null if it does not fit. */
export function wrapLines(words: string[]): string[] | null {
  if (words.length === 0) return [];
  const one = words.join(' ');
  if (len(one) <= SRT_MAX_CHARS || words.length === 1) return [one];
  let best: { cost: number; lines: string[] } | null = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
    if (len(a) > SRT_MAX_CHARS || len(b) > SRT_MAX_CHARS) continue;
    // balanced lines, with a small bonus for breaking after punctuation
    const cost = Math.max(len(a), len(b)) - (ANY_PUNCT_END.test(words[i - 1]) ? 4 : 0);
    if (!best || cost < best.cost) best = { cost, lines: [a, b] };
  }
  return best ? best.lines : null;
}

const fits = (words: string[]) => wrapLines(words) !== null;

export interface SrtOptions {
  /** Drop pure hesitation sounds (ъъ, ммм ...) from subtitles. Default true. */
  dropHesitations?: boolean;
}

/**
 * Build cues from groups of timed words. Each group (a take, a transcript segment) ends a cue.
 * A cue holds 2 lines x 42 characters at most, lasts 1 to 6 seconds, and is split at sentence ends,
 * at pauses longer than 0.4 s and at commas once it is long enough.
 */
export function buildCues(groups: TimedWord[][], opts: SrtOptions = {}): Cue[] {
  const drop = opts.dropHesitations ?? true;
  const cues: Cue[] = [];
  const groupStart: number[] = []; // index of the first cue of each group, for the duration fix-up

  for (const raw of groups) {
    const words = raw
      .map((w) => ({ ...w, text: w.text.trim() }))
      .filter((w) => w.text && !(drop && isHesitation(w.text.replace(/[,.]+$/, ''))));
    if (!words.length) continue;
    groupStart.push(cues.length);
    let cur: TimedWord[] = [];
    const flush = () => {
      if (!cur.length) return;
      const lines = wrapLines(cur.map((w) => w.text)) ?? [cur.map((w) => w.text).join(' ')];
      cues.push({ start: cur[0].start, end: Math.max(cur[cur.length - 1].end, cur[0].start + 0.05), lines });
      cur = [];
    };
    for (const w of words) {
      if (cur.length) {
        const prev = cur[cur.length - 1];
        const curDur = prev.end - cur[0].start;
        let split = !fits([...cur.map((x) => x.text), w.text]) || w.end - cur[0].start > SRT_MAX_DUR;
        if (!split && curDur >= SRT_MIN_DUR) {
          const chars = len(cur.map((x) => x.text).join(' '));
          if (SENTENCE_END.test(prev.text) || w.start - prev.end > SRT_PAUSE) split = true;
          else if (CLAUSE_END.test(prev.text) && chars >= COMMA_MIN_CHARS) split = true;
        }
        if (split) flush();
      }
      cur.push(w);
    }
    flush();
  }

  // Order, no overlaps, minimum duration (extended only into free time before the next cue).
  cues.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const prevEnd = i > 0 ? cues[i - 1].end : 0;
    if (c.start < prevEnd) c.start = prevEnd;
    const next = cues[i + 1];
    if (c.end - c.start < SRT_MIN_DUR) {
      const limit = next ? Math.max(next.start, c.start + 0.05) : Infinity;
      c.end = Math.min(c.start + SRT_MIN_DUR, limit);
    }
    if (c.end - c.start > SRT_MAX_DUR) c.end = c.start + SRT_MAX_DUR;
  }
  return cues;
}

/** SRT text, UTF-8, CRLF line endings. Empty string when there is nothing to show. */
export function buildSrt(groups: TimedWord[][], opts: SrtOptions = {}): string {
  return buildCues(groups, opts)
    .map((c, i) => `${i + 1}\r\n${srtTime(c.start)} --> ${srtTime(c.end)}\r\n${c.lines.join('\r\n')}\r\n`)
    .join('\r\n');
}
