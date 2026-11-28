// Frame rates, frame snapping, rational time strings and timecode formatting.

export const TIMELINE_FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;

export interface FpsInfo {
  /** Real frames per second, e.g. 24000/1001 for 23.976. */
  fps: number;
  /** One frame lasts num/den seconds. */
  num: number;
  den: number;
  /** Nominal timecode base (24 for 23.976, 30 for 29.97 ...). */
  base: number;
  /** Label as the editor knows it, e.g. 23.976. */
  label: number;
}

const NTSC: Record<string, number> = { '23.976': 24000, '29.97': 30000, '59.94': 60000 };

/** Snap an arbitrary fps value (e.g. 29.970 or 23.98) to a known rate; unknown rates are kept as they are. */
export function fpsInfo(raw: number): FpsInfo {
  let best: number = TIMELINE_FPS_OPTIONS[0];
  for (const o of TIMELINE_FPS_OPTIONS) if (Math.abs(o - raw) < Math.abs(best - raw)) best = o;
  const near = Math.abs(best - raw) < 0.05 ? best : raw;
  const ntsc = NTSC[String(near)];
  if (ntsc) return { fps: ntsc / 1001, num: 1001, den: ntsc, base: Math.round(near), label: near };
  if (Math.abs(near - Math.round(near)) < 0.01) {
    const n = Math.round(near);
    return { fps: n, num: 1, den: n, base: n, label: n };
  }
  const den = Math.round(near * 1000);
  return { fps: near, num: 1000, den, base: Math.round(near), label: near };
}

/** Most common clip fps snapped to a timeline rate; the request wins if given; 25 when nothing is known. */
export function pickTimelineFps(requested: number | null | undefined, clips: Array<{ fps: number | null }>): FpsInfo {
  if (requested && requested > 0) return fpsInfo(requested);
  const counts = new Map<number, number>();
  for (const c of clips) {
    if (!c.fps || c.fps <= 0 || c.fps > 61) continue;
    const label = fpsInfo(c.fps).label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  let best = 25, n = 0;
  for (const [label, cnt] of counts) if (cnt > n || (cnt === n && label < best)) { best = label; n = cnt; }
  return fpsInfo(best);
}

/** Seconds to whole frames (rounded to the nearest frame). */
export const toFrames = (sec: number, f: FpsInfo): number => Math.round(sec * f.fps + 1e-9);
export const toFramesFloor = (sec: number, f: FpsInfo): number => Math.floor(sec * f.fps + 1e-6);
/** Snap seconds to the frame grid. */
export const snapSeconds = (sec: number, f: FpsInfo): number => toFrames(sec, f) / f.fps;

// ---------- rational time ----------
export type Rat = readonly [number, number];

const gcd = (a: number, b: number): number => { a = Math.abs(a); b = Math.abs(b); while (b) { [a, b] = [b, a % b]; } return a || 1; };
export const rat = (n: number, d: number): Rat => { const g = gcd(n, d); return [n / g, d / g]; };
export const ratAdd = (a: Rat, b: Rat): Rat => rat(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
/** Frames of one frame rate as a rational time. */
export const framesRat = (frames: number, f: FpsInfo): Rat => rat(frames * f.num, f.den);
export const ratValue = (r: Rat): number => r[0] / r[1];
/** FCPXML time string: "0s", "5s" or "N/Ds". */
export function ratStr(r: Rat): string {
  if (r[0] === 0) return '0s';
  return r[1] === 1 ? `${r[0]}s` : `${r[0]}/${r[1]}s`;
}
export const framesStr = (frames: number, f: FpsInfo): string => ratStr(framesRat(frames, f));

// ---------- timecode ----------
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Frame count to HH:MM:SS:FF (non drop frame). */
export function framesToTimecode(frames: number, base: number): string {
  const total = Math.max(0, Math.round(frames));
  const ff = total % base;
  const s = Math.floor(total / base);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
}

/** Parse "HH:MM:SS:FF" (":" or ";" separators) into a frame count at the given rate; null if malformed. */
export function parseTimecode(tc: string | null | undefined, f: FpsInfo): number | null {
  if (!tc) return null;
  const m = tc.trim().match(/^(\d{1,3})[:;.](\d{2})[:;.](\d{2})[:;.](\d{2,3})$/);
  if (!m) return null;
  const [h, mi, s, ff] = m.slice(1).map(Number);
  if (mi > 59 || s > 59 || ff >= Math.max(f.base, 1)) return null;
  return ((h * 60 + mi) * 60 + s) * f.base + ff;
}

export interface ClipTimeInfo { fps: number | null; start_tc: string | null }

/** The clip's source timecode start as an exact rational time (0 if the clip has none). */
export function clipStartRat(clip: ClipTimeInfo, fallback: FpsInfo): Rat {
  const f = clip.fps ? fpsInfo(clip.fps) : fallback;
  const frames = parseTimecode(clip.start_tc, f);
  return frames == null ? [0, 1] : framesRat(frames, f);
}

/** Timecode shown to the editor for a position (seconds from the clip start) inside a clip, at the clip's own fps. */
export function clipTimecode(clip: ClipTimeInfo, sec: number, fallback: FpsInfo): string {
  const f = clip.fps ? fpsInfo(clip.fps) : fallback;
  const offset = parseTimecode(clip.start_tc, f) ?? 0;
  return framesToTimecode(offset + toFrames(sec, f), f.base);
}

// ---------- SRT / clock ----------
/** SRT time: HH:MM:SS,mmm. */
export function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** m:ss or h:mm:ss for durations in the UI. */
export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
