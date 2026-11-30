import type { EditClip, EditSegment, EditTake, EditWord } from '../../types/db';
import { type FpsInfo, toFrames, toFramesFloor } from './timecode';
import { stripMarkerWords } from './markers';
import type { TimedWord } from './srt';

/** Handles added before and after each take so cuts do not clip the first and last syllable. */
export const HANDLE_S = 0.12;

export interface CutItem {
  lineIdx: number;
  take: EditTake;
  clip: EditClip;
  /** Source in point and duration, in timeline frames counted from the clip start (not timecode). */
  inFrames: number;
  durFrames: number;
  /** Position on the timeline in frames. */
  offsetFrames: number;
}

export interface CutPlan {
  fps: FpsInfo;
  items: CutItem[];
  totalFrames: number;
}

/** In and out of a take with handles, clamped to the clip, snapped to timeline frames. */
export function takeRange(take: Pick<EditTake, 'start_s' | 'end_s'>, clipDuration: number, fps: FpsInfo) {
  const inFrames = Math.max(0, toFrames(Math.max(0, take.start_s - HANDLE_S), fps));
  const maxOut = Math.max(inFrames + 1, toFramesFloor(clipDuration, fps));
  let outFrames = Math.min(maxOut, toFrames(Math.min(clipDuration, take.end_s + HANDLE_S), fps));
  if (outFrames <= inFrames) outFrames = inFrames + 1;
  return { inFrames, outFrames, durFrames: outFrames - inFrames };
}

/** The chosen takes in script line order laid out back to back. */
export function buildCut(clips: EditClip[], takes: EditTake[], fps: FpsInfo): CutPlan {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const perLine = new Map<number, EditTake>();
  for (const t of [...takes].sort((a, b) => a.rank - b.rank)) {
    if (t.chosen && !perLine.has(t.line_idx)) perLine.set(t.line_idx, t);
  }
  const items: CutItem[] = [];
  let offset = 0;
  for (const lineIdx of [...perLine.keys()].sort((a, b) => a - b)) {
    const take = perLine.get(lineIdx)!;
    const clip = byId.get(take.clip_id);
    if (!clip) continue;
    const r = takeRange(take, clip.duration_s, fps);
    items.push({ lineIdx, take, clip, inFrames: r.inFrames, durFrames: r.durFrames, offsetFrames: offset });
    offset += r.durFrames;
  }
  return { fps, items, totalFrames: offset };
}

const toTimed = (w: EditWord): TimedWord => ({ text: w.w, start: w.s, end: w.e });

/** Words of a clip that fall inside [start, end] (by word midpoint). */
export function wordsInRange(segments: EditSegment[], clipId: number, start: number, end: number): EditWord[] {
  const out: EditWord[] = [];
  for (const seg of segments) {
    if (seg.clip_id !== clipId || seg.end_s < start - 1 || seg.start_s > end + 1) continue;
    for (const w of seg.words ?? []) {
      const mid = (w.s + w.e) / 2;
      if (mid >= start - 0.02 && mid <= end + 0.02) out.push(w);
    }
  }
  return out.sort((a, b) => a.s - b.s);
}

/** The spoken words of a take in clip time (marker phrases at its edges dropped); without word timings the text is spread over the take. */
export function takeTimedWords(segments: EditSegment[], clipId: number, take: Pick<EditTake, 'start_s' | 'end_s' | 'text'>): TimedWord[] {
  const words = stripMarkerWords(wordsInRange(segments, clipId, take.start_s, take.end_s).map(toTimed));
  if (words.length) return words;
  const parts = take.text.split(/\s+/).filter(Boolean).map((text) => ({ text }));
  return stripMarkerWords(parts).map((p, i, all) => {
    const span = take.end_s - take.start_s;
    return { text: p.text, start: take.start_s + (span * i) / all.length, end: take.start_s + (span * (i + 1)) / all.length };
  });
}

/** Subtitle word groups for the cut, one group per take, shifted to timeline positions. */
export function cutSubtitleGroups(plan: CutPlan, segments: EditSegment[]): TimedWord[][] {
  const { fps } = plan;
  return plan.items.map((it) => {
    const offsetS = it.offsetFrames / fps.fps;
    const durS = it.durFrames / fps.fps;
    const inS = it.inFrames / fps.fps;
    const timed = takeTimedWords(segments, it.clip.id, it.take);
    return timed.map((w) => {
      const start = Math.min(Math.max(offsetS + (w.start - inS), offsetS), offsetS + durS);
      const end = Math.min(Math.max(offsetS + (w.end - inS), start), offsetS + durS);
      return { text: w.text, start, end };
    });
  });
}

/** Subtitle groups for one clip, one group per transcript segment (clip time, starting at 0). */
export function clipSubtitleGroups(segments: EditSegment[], clipId: number): TimedWord[][] {
  return segments
    .filter((s) => s.clip_id === clipId)
    .sort((a, b) => a.idx - b.idx)
    .map((s) => {
      if (s.words?.length) return s.words.map(toTimed);
      const parts = s.text.split(/\s+/).filter(Boolean);
      const span = s.end_s - s.start_s;
      return parts.map((text, i) => ({ text, start: s.start_s + (span * i) / parts.length, end: s.start_s + (span * (i + 1)) / parts.length }));
    });
}
