// Timeline v1: the edit decision list a variant renders from (preview and final use the same one).
// Pure, no DOM. Spec: docs/ARCHITECTURE.md, "v5 phase 0+1 > Timeline v1".
//
// Conventions (the renderer relies on them):
// - fps is 30. Every time is an integer number of ms that is the rounded time of a whole frame, so ms <-> frames is exact.
// - Video items are laid out back to back; a transition (fade, whip) overlaps the incoming item with the end of the
//   previous one, so atMs(i) = atMs(i-1) + durMs(i-1) - transitionIn(i).durMs. The xfade offset of item i is atMs(i).
// - `durMs` of an item is the length of its own segment: the source span (srcOutMs - srcInMs) plus `holdMs`, the frames
//   frozen on the last picture for a [пауза]. The segment of item i includes its transition overlaps.
// - `punch[].atMs` is relative to the start of the item. Overlay and sfx times are absolute on the timeline.
import type { CaptionStyleId, EditClip, EditSegment, EditTake } from '../../types/db';
import { buildCaptionCuesFromGroups } from './captions';
import { captionStyleOf } from './captionStyles';
import { takeRange, takeTimedWords } from './cut';
import { isHesitation, normalizeText } from './text';
import { parseScriptDoc, type ScriptDoc, type ScriptLine, type ScriptTransition } from './scriptdoc';
import type { TimedWord } from './srt';
import { fpsInfo } from './timecode';
import type { VariantItem } from './variants';

export const TL_FPS = 30;
export const TL_WIDTH = 1080;
export const TL_HEIGHT = 1920;
const FPS = fpsInfo(TL_FPS);

export const TRANSITION_MS: Record<ScriptTransition, number> = { cut: 0, fade: 200, whip: 250, punch: 0 };
export const SCALE_ALT = 1.08;
export const SCALE_ZOOM = 1.12;
export const SCALE_PUNCH = 1.12;
export const PUNCH_MIN_MS = 600;
/** The window of a `punch` transition: the incoming item starts zoomed in for this long. */
export const PUNCH_TRANSITION_MS = 600;
export const SFX_GAIN_DB = -6;
export const WHOOSH_GAIN_DB = -8;
/** An sfx starts this long before the boundary so its attack lands on the cut. */
export const SFX_LEAD_MS = 100;
export const WHOOSH_NAME = 'whoosh';

export const framesToMs = (f: number): number => Math.round((f * 1000) / TL_FPS);
export const msToFrames = (ms: number): number => Math.round((ms * TL_FPS) / 1000);

export interface TimelinePunch { atMs: number; durMs: number; scale: number }
export interface TimelineTransition { type: ScriptTransition; durMs: number }

export interface TimelineVideoItem {
  id: string;
  clipId: number;
  srcInMs: number;
  srcOutMs: number;
  atMs: number;
  durMs: number;
  /** Frozen last-frame time at the end of the item (included in durMs); only set when there is a pause. */
  holdMs?: number;
  scale: number;
  punch: TimelinePunch[];
  transitionIn: TimelineTransition;
  /** Script line of the item (informational). */
  lineIdx?: number;
}

export interface TimelineOverlay {
  kind: 'caption' | 'text';
  atMs: number;
  durMs: number;
  text: string;
  style: CaptionStyleId;
}

export interface TimelineSfx { name: string; atMs: number; gainDb: number }

export interface Timeline {
  version: 1;
  fps: 30;
  width: number;
  height: number;
  durationMs: number;
  video: TimelineVideoItem[];
  overlays: TimelineOverlay[];
  audio: { voiceGainDb: number; sfx: TimelineSfx[]; music: null };
  grade: { lut: string | null };
}

/** What buildTimeline needs from the job row. `script_doc` is the parsed script stored by the web (migration 0006). */
export interface TimelineJob {
  script?: string | null;
  script_doc?: ScriptDoc | null;
  caption_style?: CaptionStyleId | null;
}

export interface BuildTimelineOpts {
  /** Parsed script; defaults to job.script_doc, then to parsing job.script. */
  doc?: ScriptDoc | null;
  /** Caption style of the variant; defaults to the script front matter, then the job, then A. */
  style?: CaptionStyleId | null;
  /** Names of sfx in brand_assets. The automatic whoosh of a `whip` is added only if "whoosh" is here. */
  sfxNames?: Iterable<string>;
  /** Name of the default LUT (brand_assets is_default). */
  defaultLut?: string | null;
  /** Names of all LUTs; a script `лут:` that is not among them falls back to the default. Not checked when omitted. */
  lutNames?: Iterable<string>;
}

type TakeLite = Pick<EditTake, 'id' | 'text'>;

/** Word index in the transcript words for each emphasised script word index. */
function emphasisWords(line: ScriptLine, tw: TimedWord[]): TimedWord[] {
  const script = line.text.split(' ').filter(Boolean);
  const m = tw.length;
  const n = script.length;
  if (!m || !n) return [];
  const out: TimedWord[] = [];
  for (const idx of line.emphasis) {
    const want = normalizeText(script[idx] ?? '');
    let pos = n === m ? idx : Math.round((idx * (m - 1)) / Math.max(1, n - 1));
    pos = Math.min(m - 1, Math.max(0, pos));
    if (n !== m && want) {
      let best = -1;
      for (let d = 0; d <= 3 && best < 0; d++) {
        for (const p of d === 0 ? [pos] : [pos - d, pos + d]) {
          if (p >= 0 && p < m && normalizeText(tw[p].text) === want) { best = p; break; }
        }
      }
      if (best >= 0) pos = best;
    }
    out.push(tw[pos]);
  }
  return out;
}

/** Overlapping or touching windows merged (relative times in frames). */
function mergeWindows(w: Array<{ from: number; to: number }>): Array<{ from: number; to: number }> {
  const s = [...w].sort((a, b) => a.from - b.from);
  const out: Array<{ from: number; to: number }> = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x.from <= last.to) last.to = Math.max(last.to, x.to);
    else out.push({ ...x });
  }
  return out;
}

interface Placed {
  item: VariantItem;
  clip: EditClip;
  line: ScriptLine | undefined;
  srcInF: number;
  srcDurF: number;
  holdF: number;
  scale: number;
  transition: ScriptTransition;
  transF: number;
  atF: number;
  durF: number;
}

/**
 * Builds the timeline of a variant. `variantItems` are in playing order. Items whose clip is missing are skipped.
 * Returns an empty timeline (duration 0) when nothing can be placed.
 */
export function buildTimeline(
  job: TimelineJob, clips: EditClip[], segments: EditSegment[], takes: TakeLite[], variantItems: VariantItem[],
  opts: BuildTimelineOpts = {},
): Timeline {
  const doc = opts.doc ?? job.script_doc ?? parseScriptDoc(job.script ?? '');
  const styleId: CaptionStyleId = opts.style ?? doc.meta.style ?? job.caption_style ?? 'A';
  const style = captionStyleOf(styleId);
  const sfxNames = new Set([...(opts.sfxNames ?? [])].map((s) => s.toLowerCase()));
  const clipById = new Map(clips.map((c) => [c.id, c]));
  const takeById = new Map(takes.map((t) => [t.id, t]));
  const bounds = new Map(doc.boundaries.map((b) => [b.afterLine, b]));

  // 1. Pick up items: source range with handles on the 30 fps grid.
  const placed: Placed[] = [];
  for (const item of variantItems) {
    const clip = clipById.get(item.clip_id);
    if (!clip) continue;
    const r = takeRange({ start_s: item.in_s, end_s: item.out_s }, clip.duration_s, FPS);
    placed.push({
      item, clip, line: doc.lines[item.line_idx], srcInF: r.inFrames, srcDurF: r.durFrames, holdF: 0, scale: 1,
      transition: 'cut', transF: 0, atF: 0, durF: r.durFrames,
    });
  }

  // 2. Boundaries: transition, pause (extends the previous item), zoom.
  const sfxAt: Array<{ name: string; item: number; auto: boolean }> = [];
  let prevScene: number | null = null;
  let posInScene = 0;
  placed.forEach((p, i) => {
    const idx = p.item.line_idx;
    const b = idx > 0 ? bounds.get(idx - 1) : i === 0 ? bounds.get(-1) : undefined;
    if (b) {
      for (const name of b.sfx) sfxAt.push({ name, item: i, auto: false });
      if (i > 0) {
        p.transition = b.transition;
        if (b.pauseS > 0) placed[i - 1].holdF += Math.max(1, Math.round(b.pauseS * TL_FPS));
      }
    }
    const scene = p.line?.scene ?? null;
    posInScene = i > 0 && scene !== null && scene === prevScene ? posInScene + 1 : 0;
    prevScene = scene;
    if (p.line?.zoom) p.scale = SCALE_ZOOM;
    else if (doc.meta.zoom === 'авто' && posInScene % 2 === 1) p.scale = SCALE_ALT;
  });
  for (const p of placed) p.durF = p.srcDurF + p.holdF;

  // 3. Transition lengths (clamped to half the shorter neighbour) and positions.
  let atF = 0;
  placed.forEach((p, i) => {
    if (i > 0) {
      const wantF = msToFrames(TRANSITION_MS[p.transition]);
      p.transF = Math.min(wantF, Math.floor(Math.min(placed[i - 1].durF, p.durF) / 2));
      atF = placed[i - 1].atF + placed[i - 1].durF - p.transF;
    }
    p.atF = atF;
  });
  const totalF = placed.length ? placed[placed.length - 1].atF + placed[placed.length - 1].durF : 0;

  // Automatic whoosh on a whip when there is such an asset and no sfx at that boundary.
  placed.forEach((p, i) => {
    if (i > 0 && p.transition === 'whip' && sfxNames.has(WHOOSH_NAME) && !sfxAt.some((s) => s.item === i)) {
      sfxAt.push({ name: WHOOSH_NAME, item: i, auto: true });
    }
  });

  // 4. Words on the timeline, captions.
  const groups: TimedWord[][] = [];
  const wordsOf: TimedWord[][] = []; // timeline seconds, per placed item
  placed.forEach((p) => {
    const take = takeById.get(p.item.take_id);
    const inS = p.srcInF / TL_FPS;
    const atS = p.atF / TL_FPS;
    const endS = (p.atF + p.srcDurF) / TL_FPS;
    const words = takeTimedWords(segments, p.clip.id, { start_s: p.item.in_s, end_s: p.item.out_s, text: take?.text ?? '' })
      .filter((w) => !isHesitation(w.text.replace(/[,.]+$/, '')));
    const mapped = words.map((w) => {
      const start = Math.min(Math.max(atS + (w.start - inS), atS), endS);
      const end = Math.min(Math.max(atS + (w.end - inS), start), endS);
      return { text: w.text, start, end };
    });
    wordsOf.push(mapped);
    groups.push(mapped);
  });
  const cues = placed.length ? buildCaptionCuesFromGroups(groups, style, FPS, totalF) : [];

  // 5. Punches from emphasised words: from the word start to the end of its caption cue, at least PUNCH_MIN_MS.
  const punchesOf = (p: Placed, wordsTl: TimedWord[]): TimelinePunch[] => {
    const wins: Array<{ from: number; to: number }> = [];
    const minF = msToFrames(PUNCH_MIN_MS);
    if (p.transition === 'punch' && p.scale < SCALE_PUNCH) wins.push({ from: 0, to: msToFrames(PUNCH_TRANSITION_MS) });
    if (p.line?.emphasis.length && p.scale < SCALE_PUNCH) {
      for (const w of emphasisWords(p.line, wordsTl)) {
        const startF = Math.round(w.start * TL_FPS) - p.atF;
        const cue = [...cues].reverse().find((c) => c.start - style.inOffset - 0.02 <= w.start && w.start < c.end - 1e-6);
        const endCueF = cue ? cue.endFrame - p.atF : startF + minF;
        wins.push({ from: Math.max(0, startF), to: Math.max(endCueF, startF + minF) });
      }
    }
    return mergeWindows(wins)
      .map((w) => ({ from: Math.min(w.from, p.durF - 1), to: Math.min(w.to, p.durF) }))
      .filter((w) => w.to > w.from)
      .map((w) => ({ atMs: framesToMs(w.from), durMs: framesToMs(w.to) - framesToMs(w.from), scale: SCALE_PUNCH }));
  };

  const video: TimelineVideoItem[] = placed.map((p, i) => {
    const v: TimelineVideoItem = {
      id: `v${i}`,
      clipId: p.clip.id,
      srcInMs: framesToMs(p.srcInF),
      srcOutMs: framesToMs(p.srcInF + p.srcDurF),
      atMs: framesToMs(p.atF),
      durMs: framesToMs(p.atF + p.durF) - framesToMs(p.atF),
      scale: p.scale,
      punch: punchesOf(p, wordsOf[i]),
      transitionIn: { type: p.transition, durMs: framesToMs(p.transF) },
      lineIdx: p.item.line_idx,
    };
    if (p.holdF > 0) v.holdMs = framesToMs(p.holdF);
    return v;
  });

  // 6. Overlays: captions, then text overlays of the lines.
  const overlays: TimelineOverlay[] = cues.map((c) => ({
    kind: 'caption' as const, atMs: framesToMs(c.startFrame), durMs: framesToMs(c.endFrame) - framesToMs(c.startFrame), text: c.text, style: styleId,
  }));
  placed.forEach((p, i) => {
    const text = p.line?.overlayText;
    if (text) overlays.push({ kind: 'text', atMs: video[i].atMs, durMs: video[i].durMs, text, style: styleId });
  });

  // 7. Sfx at the boundaries.
  const sfx: TimelineSfx[] = sfxAt.map((s) => {
    const at = video[s.item].atMs;
    const startF = Math.max(0, msToFrames(at) - msToFrames(SFX_LEAD_MS));
    return { name: s.name, atMs: framesToMs(startF), gainDb: s.auto ? WHOOSH_GAIN_DB : SFX_GAIN_DB };
  }).sort((a, b) => a.atMs - b.atMs);

  // 8. Grade.
  let lut: string | null = opts.defaultLut ?? null;
  if (doc.meta.lut) {
    const names = opts.lutNames ? new Set([...opts.lutNames].map((n) => n.toLowerCase())) : null;
    if (!names || names.has(doc.meta.lut.toLowerCase())) lut = doc.meta.lut;
  }

  const timeline: Timeline = {
    version: 1, fps: 30, width: TL_WIDTH, height: TL_HEIGHT, durationMs: 0,
    video, overlays, audio: { voiceGainDb: 0, sfx, music: null }, grade: { lut },
  };
  timeline.durationMs = timelineDurationMs(timeline);
  return timeline;
}

/** End of the last video item (transitions already shorten the sum of the items). */
export function timelineDurationMs(t: Pick<Timeline, 'video'>): number {
  return t.video.reduce((m, v) => Math.max(m, v.atMs + v.durMs), 0);
}

/** True if a stored value looks like a v1 timeline (the renderer refuses anything else). */
export function isTimelineV1(x: unknown): x is Timeline {
  const t = x as Partial<Timeline> | null;
  return !!t && t.version === 1 && t.fps === 30 && Array.isArray(t.video) && Array.isArray(t.overlays) && !!t.audio;
}
