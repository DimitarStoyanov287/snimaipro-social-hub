// ffmpeg argument builders of the staged render (pure, unit tested). Spec: ARCHITECTURE "v5 phase 0+1 > Render".
//
// Stages: (1) normalise a used range of each clip (tonemap if HDR, cover crop to the target size, LUT, CFR 30),
// (2) one segment per timeline item (voice chain, zoom and punch, hold for a pause), (3) join: concat copy for cuts,
// pairwise xfade/acrossfade only at transitions, (4) mix sfx, (5) two pass loudnorm, caption/text overlay and encode.
import type { Timeline, TimelineVideoItem } from '../../web/src/lib/montage/timeline';
import { framesToMs, msToFrames, TL_FPS } from '../../web/src/lib/montage/timeline';
import { AUDIO_RATE, sourceCrop } from './ffmpeg';

export interface Profile {
  kind: 'preview' | 'final';
  width: number;
  height: number;
}
export const PREVIEW_PROFILE: Profile = { kind: 'preview', width: 540, height: 960 };
export const FINAL_PROFILE: Profile = { kind: 'final', width: 1080, height: 1920 };

export const HDR_TONEMAP =
  'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
export const VOICE_CHAIN = 'highpass=f=80,afftdn=nf=-25,acompressor=threshold=-18dB:ratio=3:attack=5:release=120';
export const LOUDNORM = 'I=-14:TP=-1.5:LRA=11';
export const COLOR_TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

/** Slack before and after the used part of a clip when it is normalised. */
export const NORM_SLACK_MS = 1000;
/** Used ranges of a clip closer than this are normalised as one piece. */
export const NORM_MERGE_GAP_MS = 15_000;

const BASE = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-progress', 'pipe:1', '-nostats'];
/** Intermediate files: near lossless, cheap to decode. */
const INTERMEDIATE_V = ['-c:v', 'libx264', '-preset', 'superfast', '-crf', '12', '-pix_fmt', 'yuv420p', ...COLOR_TAGS];
const INTERMEDIATE_A = ['-c:a', 'pcm_s16le', '-ar', String(AUDIO_RATE), '-ac', '2'];

const sec = (ms: number): string => (ms / 1000).toFixed(6);
const secF = (frames: number): string => (frames / TL_FPS).toFixed(6);
const n6 = (x: number): string => String(Math.round(x * 1e6) / 1e6);

/** A path as an ffmpeg filter option value. */
export function filterPath(p: string): string {
  return p.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

// ---------- stage 1: normalise ----------

export interface NormaliseJob {
  src: string;
  /** Start and length of the used piece in the source, ms. */
  startMs: number;
  durMs: number;
  width: number;
  height: number;
  hasAudio: boolean;
  hdr: boolean;
  profile: Profile;
  lutFile?: string | null;
  out: string;
}

/** Video filter chain of the normalise stage: crop to the frame aspect, scale, tonemap if HDR, then the LUT. */
export function normaliseFilter(j: Pick<NormaliseJob, 'width' | 'height' | 'hdr' | 'profile' | 'lutFile'>): string {
  const { width: W, height: H } = j.profile;
  const c = sourceCrop(j.width, j.height, W, H);
  const f = [
    `fps=${TL_FPS}:round=near`,
    `crop=${c.cropW}:${c.cropH}:${c.cropX}:${c.cropY}`,
    `scale=${W}:${H}:flags=bicubic`,
    'setsar=1',
    j.hdr ? HDR_TONEMAP : 'format=yuv420p',
  ];
  if (j.lutFile) {
    // lut3d works on RGB: convert with the bt709 matrix both ways so colours do not shift.
    f.push(
      'scale=in_color_matrix=bt709:in_range=tv:flags=bicubic+accurate_rnd+full_chroma_int',
      'format=gbrp',
      `lut3d=file=${filterPath(j.lutFile)}:interp=tetrahedral`,
      'scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int',
      'format=yuv420p',
    );
  }
  return f.join(',');
}

export function normaliseArgs(j: NormaliseJob): string[] {
  const args = [...BASE, '-ss', sec(j.startMs), '-t', sec(j.durMs), '-i', j.src, '-map', '0:v:0', '-vf', normaliseFilter(j)];
  if (j.hasAudio) args.push('-map', '0:a:0', '-af', `aresample=${AUDIO_RATE},aformat=channel_layouts=stereo`);
  args.push(...INTERMEDIATE_V, '-fps_mode', 'cfr', '-r', String(TL_FPS));
  if (j.hasAudio) args.push(...INTERMEDIATE_A);
  args.push('-y', j.out);
  return args;
}

/** A used range of a clip, ms, to normalise. */
export interface Range { startMs: number; endMs: number }

/**
 * Ranges of one clip to normalise: every used span with slack, clamped to the clip, spans closer than
 * NORM_MERGE_GAP_MS merged. `clipDurMs` null = unknown (no clamp at the end).
 */
export function normaliseRanges(spans: Array<{ srcInMs: number; srcOutMs: number }>, clipDurMs: number | null): Range[] {
  const sorted = spans
    .map((s) => ({
      startMs: Math.max(0, Math.floor((s.srcInMs - NORM_SLACK_MS) / 1000) * 1000),
      endMs: Math.ceil((s.srcOutMs + NORM_SLACK_MS) / 1000) * 1000,
    }))
    .sort((a, b) => a.startMs - b.startMs);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.startMs - last.endMs <= NORM_MERGE_GAP_MS) last.endMs = Math.max(last.endMs, r.endMs);
    else out.push({ ...r });
  }
  return out.map((r) => ({ startMs: r.startMs, endMs: clipDurMs != null ? Math.max(r.startMs + 1000, Math.min(r.endMs, Math.ceil(clipDurMs / 1000) * 1000)) : r.endMs }));
}

// ---------- stage 2: segments ----------

/** Smoothstep of x (an expression), as text. */
const smooth = (x: string) => `(${x})*(${x})*(3-2*(${x}))`;
/** Ramps of a punch window: in (not at the very start of an item) and out, seconds. */
export const PUNCH_IN_S = 0.1;
export const PUNCH_OUT_S = 0.15;

/** Zoom factor at item time `tS` (seconds): the numeric twin of zoomExpr, used by tests and documentation. */
export function zoomAt(base: number, punches: Array<{ atMs: number; durMs: number; scale: number }>, tS: number): number {
  let z = base;
  for (const p of punches) {
    const a = p.atMs / 1000;
    const c = (p.atMs + p.durMs) / 1000;
    const out = (c - tS) / PUNCH_OUT_S;
    const x = Math.min(1, Math.max(0, p.atMs <= 0 ? out : Math.min((tS - a) / PUNCH_IN_S, out)));
    z += (p.scale - base) * x * x * (3 - 2 * x);
  }
  return z;
}

/** Zoom factor as an ffmpeg expression of `t` (the item time in seconds). Null when the item never zooms. */
export function zoomExpr(base: number, punches: Array<{ atMs: number; durMs: number; scale: number }>): string | null {
  const wins = punches.filter((p) => p.scale > base + 1e-6 && p.durMs > 0);
  if (!wins.length) return base > 1 + 1e-6 ? n6(base) : null;
  const terms = wins.map((p) => {
    const a = n6(p.atMs / 1000);
    const c = n6((p.atMs + p.durMs) / 1000);
    const out = `(${c}-t)/${PUNCH_OUT_S}`;
    const x = `clip(${p.atMs <= 0 ? out : `min((t-${a})/${PUNCH_IN_S},${out})`},0,1)`;
    return `${n6(p.scale - base)}*${smooth(x)}`;
  });
  return `${n6(base)}+${terms.join('+')}`;
}

export interface SegmentJob {
  item: TimelineVideoItem;
  /** The normalised piece the item reads from, and where that piece starts in the source, ms. */
  pieceFile: string;
  pieceStartMs: number;
  pieceHasAudio: boolean;
  profile: Profile;
  voiceGainDb: number;
  out: string;
}

/** Video part of a segment: zoom, hold, exact length. */
export function segmentVideoFilter(item: TimelineVideoItem, profile: Profile): string {
  const { width: W, height: H } = profile;
  const durF = msToFrames(item.durMs);
  const holdF = msToFrames(item.holdMs ?? 0);
  const f = ['setpts=PTS-STARTPTS'];
  const z = zoomExpr(item.scale, item.punch);
  if (z) {
    const moving = /\bt\b/.test(z);
    const size = (d: number) => (moving ? `2*trunc(${d}*(${z})/2)` : `${2 * Math.trunc((d * Number(z)) / 2)}`);
    f.push(moving
      ? `scale=w='${size(W)}':h='${size(H)}':eval=frame:flags=bicubic`
      : `scale=${size(W)}:${size(H)}:flags=bicubic`);
    f.push(`crop=${W}:${H}`);
  }
  // Clone the last frame: for the pause, and a few frames of safety when the source ends a hair early.
  f.push(`tpad=stop_mode=clone:stop=${holdF + 4}`, `trim=end_frame=${durF}`, 'setpts=PTS-STARTPTS', 'setsar=1', 'format=yuv420p');
  return f.join(',');
}

export function segmentAudioFilter(item: TimelineVideoItem, hasAudio: boolean, voiceGainDb: number): string {
  const d = sec(item.durMs);
  if (!hasAudio) return `anullsrc=r=${AUDIO_RATE}:cl=stereo:d=${d},aformat=sample_fmts=s16:channel_layouts=stereo,asetpts=PTS-STARTPTS`;
  const gain = voiceGainDb ? `,volume=${n6(voiceGainDb)}dB` : '';
  return `aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,${VOICE_CHAIN}${gain},apad=whole_dur=${d},atrim=end=${d},asetpts=PTS-STARTPTS`;
}

export function segmentArgs(j: SegmentJob): string[] {
  const { item } = j;
  const srcMs = item.srcOutMs - item.srcInMs;
  const offMs = Math.max(0, item.srcInMs - j.pieceStartMs);
  const args = [...BASE, '-ss', sec(offMs), '-t', sec(srcMs), '-i', j.pieceFile];
  const f = [`[0:v]${segmentVideoFilter(item, j.profile)}[v]`];
  f.push(j.pieceHasAudio ? `[0:a]${segmentAudioFilter(item, true, j.voiceGainDb)}[a]` : `${segmentAudioFilter(item, false, 0)}[a]`);
  args.push('-filter_complex', f.join(';'), '-map', '[v]', '-map', '[a]', ...INTERMEDIATE_V, '-r', String(TL_FPS), '-c:a', 'pcm_s16le', '-ar', String(AUDIO_RATE), '-ac', '2', '-t', sec(item.durMs), '-y', j.out);
  return args;
}

// ---------- stage 3: join ----------

export interface JoinPlan {
  /** Item indices of each run; items inside a run are joined by a plain concat (copy). */
  runs: number[][];
  /** xfades[k] joins the result so far with runs[k + 1]. */
  xfades: Array<{ type: 'fade' | 'whip'; xfade: 'fade' | 'slideleft'; durMs: number; offsetMs: number }>;
}

/**
 * A new run starts wherever a transition overlaps (fade, whip). The xfade offset is `atMs` of the first item of the
 * new run: the result so far is atMs + duration long at that point and the transition starts `duration` before its end.
 */
export function planJoin(video: TimelineVideoItem[]): JoinPlan {
  const runs: number[][] = [];
  const xfades: JoinPlan['xfades'] = [];
  video.forEach((v, i) => {
    const t = v.transitionIn;
    const overlap = i > 0 && t.durMs > 0 && (t.type === 'fade' || t.type === 'whip');
    if (i === 0 || overlap) {
      runs.push([i]);
      if (overlap) xfades.push({ type: t.type as 'fade' | 'whip', xfade: t.type === 'fade' ? 'fade' : 'slideleft', durMs: t.durMs, offsetMs: v.atMs });
    } else {
      runs[runs.length - 1].push(i);
    }
  });
  return { runs, xfades };
}

export function concatListText(files: string[]): string {
  return `ffconcat version 1.0\n${files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n')}\n`;
}

export function concatCopyArgs(list: string, out: string): string[] {
  return [...BASE, '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-y', out];
}

export function xfadeArgs(a: string, b: string, x: JoinPlan['xfades'][number], out: string): string[] {
  const d = sec(x.durMs);
  const f = [
    `[0:v]settb=AVTB,fps=${TL_FPS},format=yuv420p[va]`,
    `[1:v]settb=AVTB,fps=${TL_FPS},format=yuv420p[vb]`,
    `[va][vb]xfade=transition=${x.xfade}:duration=${d}:offset=${sec(x.offsetMs)},format=yuv420p[v]`,
    `[0:a][1:a]acrossfade=d=${d}:c1=tri:c2=tri,aformat=sample_fmts=s16:channel_layouts=stereo[a]`,
  ];
  return [...BASE, '-i', a, '-i', b, '-filter_complex', f.join(';'), '-map', '[v]', '-map', '[a]', ...INTERMEDIATE_V, '-r', String(TL_FPS), '-c:a', 'pcm_s16le', '-ar', String(AUDIO_RATE), '-y', out];
}

// ---------- stage 4: sfx mix ----------

export interface SfxPlacement { file: string; atMs: number; gainDb: number }

/** Voice track from `base` mixed with sfx at their times; `amix` with normalize=0 so levels stay as given. Audio only. */
export function sfxMixArgs(base: string, sfx: SfxPlacement[], out: string): string[] {
  const args = [...BASE, '-i', base];
  for (const s of sfx) args.push('-i', s.file);
  const f = [`[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo[m0]`];
  sfx.forEach((s, i) => {
    const at = Math.max(0, Math.round(s.atMs));
    f.push(`[${i + 1}:a]aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${n6(s.gainDb)}dB,adelay=${at}|${at}[s${i + 1}]`);
  });
  const labels = ['[m0]', ...sfx.map((_, i) => `[s${i + 1}]`)].join('');
  f.push(`${labels}amix=inputs=${sfx.length + 1}:normalize=0:duration=first:dropout_transition=0,aformat=sample_fmts=fltp:channel_layouts=stereo[am]`);
  args.push('-filter_complex', f.join(';'), '-map', '[am]', '-vn', '-c:a', 'pcm_f32le', '-ar', String(AUDIO_RATE), '-y', out);
  return args;
}

// ---------- stage 5: loudness, overlays, encode ----------

export function loudnormMeasureArgs(audio: string): string[] {
  return ['-hide_banner', '-nostdin', '-nostats', '-i', audio, '-vn', '-af', `loudnorm=${LOUDNORM}:print_format=json`, '-f', 'null', '-'];
}

export interface Loudness { input_i: number; input_tp: number; input_lra: number; input_thresh: number; target_offset: number }

/** The JSON block loudnorm prints at the end of its pass 1. Null when it is missing or the audio is silent. */
export function parseLoudnorm(stderr: string): Loudness | null {
  const end = stderr.lastIndexOf('}');
  const start = stderr.lastIndexOf('{', end);
  if (start < 0 || end < start) return null;
  let raw: Record<string, string>;
  try { raw = JSON.parse(stderr.slice(start, end + 1)); } catch { return null; }
  const g = (k: string) => Number(raw[k]);
  const out: Loudness = { input_i: g('input_i'), input_tp: g('input_tp'), input_lra: g('input_lra'), input_thresh: g('input_thresh'), target_offset: g('target_offset') };
  return Object.values(out).every((v) => Number.isFinite(v)) ? out : null;
}

/** Pass 2: linear loudnorm with the measured values, then back to 48 kHz (loudnorm runs at 192 kHz inside). */
export function loudnormApply(m: Loudness | null): string {
  const tail = `aresample=${AUDIO_RATE},aformat=channel_layouts=stereo`;
  if (!m) return tail;
  return `loudnorm=${LOUDNORM}:measured_I=${n6(m.input_i)}:measured_TP=${n6(m.input_tp)}:measured_LRA=${n6(m.input_lra)}:measured_thresh=${n6(m.input_thresh)}:offset=${n6(m.target_offset)}:linear=true,${tail}`;
}

export interface FinalEncodeJob {
  /** The joined video (and, without sfx, the audio). */
  joined: string;
  /** Voice+sfx mix; when null the audio of `joined` is used. */
  audio: string | null;
  /** ffconcat lists of the transparent tracks: captions, then text overlays. */
  tracks: string[];
  loudness: Loudness | null;
  profile: Profile;
  durationFrames: number;
  out: string;
}

export const encodeArgs = (p: Profile): string[] =>
  p.kind === 'final'
    ? ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(TL_FPS), ...COLOR_TAGS,
      '-c:a', 'aac', '-b:a', '192k', '-ar', String(AUDIO_RATE), '-ac', '2', '-movflags', '+faststart']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-r', String(TL_FPS), ...COLOR_TAGS,
      '-c:a', 'aac', '-b:a', '96k', '-ar', String(AUDIO_RATE), '-ac', '2', '-movflags', '+faststart'];

export function finalEncodeArgs(j: FinalEncodeJob): string[] {
  const { width: W, height: H } = j.profile;
  const args = [...BASE, '-i', j.joined];
  let next = 1;
  let aIn = '0:a';
  if (j.audio) { args.push('-i', j.audio); aIn = `${next}:a`; next++; }
  const f: string[] = ['[0:v]format=yuv420p[b0]'];
  let last = 'b0';
  j.tracks.forEach((list, i) => {
    args.push('-f', 'concat', '-safe', '0', '-i', list);
    const k = next++;
    const scale = W === 1080 && H === 1920 ? '' : `scale=${W}:${H}:flags=lanczos,`;
    f.push(`[${k}:v:0]${scale}format=rgba,fps=${TL_FPS}[t${i}]`);
    f.push(`[${last}][t${i}]overlay=0:0:format=auto:eof_action=pass:shortest=0[b${i + 1}]`);
    last = `b${i + 1}`;
  });
  f.push(`[${last}]format=yuv420p[vo]`);
  f.push(`[${aIn}]${loudnormApply(j.loudness)}[ao]`);
  args.push('-filter_complex', f.join(';'), '-map', '[vo]', '-map', '[ao]', ...encodeArgs(j.profile), '-t', secF(j.durationFrames), '-y', j.out);
  return args;
}

/** Sfx of a timeline placed on local files; names without a file are dropped (the caller logs the count). */
export function placeSfx(t: Pick<Timeline, 'audio'>, files: Map<string, string>): { placed: SfxPlacement[]; missing: number } {
  const placed: SfxPlacement[] = [];
  let missing = 0;
  for (const s of t.audio.sfx) {
    const file = files.get(s.name.toLowerCase());
    if (file) placed.push({ file, atMs: s.atMs, gainDb: s.gainDb }); else missing++;
  }
  return { placed, missing };
}

export { framesToMs };
