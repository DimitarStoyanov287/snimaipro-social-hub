// The staged render of one timeline into one MP4 (preview and final share this code; only the profile differs).
// Logs: stage names, counts and milliseconds only.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CaptionCue } from '../../web/src/lib/montage/captions';
import { captionStyleOf, textOverlayStyle } from '../../web/src/lib/montage/captionStyles';
import { msToFrames, type Timeline, type TimelineOverlay, TL_FPS } from '../../web/src/lib/montage/timeline';
import { fpsInfo } from '../../web/src/lib/montage/timecode';
import { renderCaptionTrack } from './captions';
import type { SourceInfo } from './ffmpeg';
import {
  concatCopyArgs, concatListText, finalEncodeArgs, loudnormMeasureArgs, normaliseArgs, normaliseRanges, parseLoudnorm, placeSfx,
  type Profile, planJoin, segmentArgs, sfxMixArgs, xfadeArgs,
} from './stages';
import { RenderError } from './types';

export interface PipelineTools {
  ffmpeg: (args: string[], onProgress?: (outSeconds: number) => void) => Promise<void>;
  /** Runs ffmpeg and returns stderr (loudnorm measurement). */
  capture: (args: string[]) => Promise<string>;
}

export interface NormPiece { file: string; startMs: number; endMs: number; hasAudio: boolean }

/** Normalised pieces of the clips of one job, reused across the variants (and the final) rendered in the same run. */
export class NormCache {
  private pieces = new Map<string, NormPiece[]>();
  private n = 0;
  constructor(readonly dir: string) {}

  private key = (clipId: number, p: Profile, lut: string | null) => `${clipId}|${p.width}x${p.height}|${lut ?? ''}`;

  /** A piece that holds the range from its start to at least `endMs` (or to the end of the clip). */
  find(clipId: number, p: Profile, lut: string | null, startMs: number, endMs: number, clipEndMs: number | null): NormPiece | null {
    for (const piece of this.pieces.get(this.key(clipId, p, lut)) ?? []) {
      const clipEnd = clipEndMs != null && piece.endMs >= clipEndMs;
      if (piece.startMs <= startMs && (piece.endMs >= endMs || clipEnd)) return piece;
    }
    return null;
  }

  /** A piece that contains the moment `ms`. */
  at(clipId: number, p: Profile, lut: string | null, ms: number): NormPiece | null {
    return (this.pieces.get(this.key(clipId, p, lut)) ?? []).find((x) => x.startMs <= ms && ms < x.endMs) ?? null;
  }

  nextFile(clipId: number): string { return join(this.dir, `n${clipId}_${++this.n}.mkv`); }

  add(clipId: number, p: Profile, lut: string | null, piece: NormPiece): void {
    const k = this.key(clipId, p, lut);
    this.pieces.set(k, [...(this.pieces.get(k) ?? []), piece]);
  }

  async clear(): Promise<void> {
    this.pieces.clear();
    await rm(this.dir, { recursive: true, force: true });
  }

  get count(): number { return [...this.pieces.values()].reduce((s, a) => s + a.length, 0); }
}

export interface PipelineInput {
  timeline: Timeline;
  profile: Profile;
  sources: Map<number, SourceInfo & { durationS?: number }>;
  norm: NormCache;
  lutFile: string | null;
  /** Local sfx files by lower case name. */
  sfxFiles: Map<string, string>;
  /** Scratch directory of this render (the caller removes it). */
  dir: string;
  out: string;
  tools: PipelineTools;
  log: (msg: string) => void;
  /** Overall progress 0..1 with a message. */
  report: (fraction: number, msg: string) => void | Promise<void>;
}

export interface PipelineResult {
  durationFrames: number;
  /** Milliseconds per stage. */
  timings: Record<string, number>;
  counts: Record<string, number>;
  loudness: { input_i: number } | null;
}

const FPS = fpsInfo(TL_FPS);

/** Caption cues of the timeline overlays of one kind, on the frame grid. */
export function overlayCues(overlays: TimelineOverlay[], kind: 'caption' | 'text'): CaptionCue[] {
  return overlays
    .filter((o) => o.kind === kind)
    .sort((a, b) => a.atMs - b.atMs)
    .map((o, i) => {
      const startFrame = msToFrames(o.atMs);
      const endFrame = Math.max(startFrame + 1, msToFrames(o.atMs + o.durMs));
      return { index: i + 1, startFrame, endFrame, start: startFrame / TL_FPS, end: endFrame / TL_FPS, text: o.text };
    });
}

export async function renderTimeline(inp: PipelineInput): Promise<PipelineResult> {
  const { timeline: tl, profile, tools, log } = inp;
  if (!tl.video.length) throw new RenderError('Вариантът е празен.', 'empty');
  const totalFrames = msToFrames(tl.durationMs);
  const timings: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const stage = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    try { return await fn(); } finally { timings[name] = (timings[name] ?? 0) + (Date.now() - t0); }
  };
  const span = (from: number, to: number) => (frac: number, msg: string) => inp.report(from + (to - from) * Math.min(1, Math.max(0, frac)), msg);
  const lut = inp.lutFile;
  await mkdir(inp.dir, { recursive: true });
  await mkdir(inp.norm.dir, { recursive: true });

  // 1. Normalise the used ranges of every clip.
  const byClip = new Map<number, Array<{ srcInMs: number; srcOutMs: number }>>();
  for (const v of tl.video) byClip.set(v.clipId, [...(byClip.get(v.clipId) ?? []), v]);
  await stage('normalise', async () => {
    const rep = span(0, 0.3);
    let done = 0;
    const work: Array<{ clipId: number; r: { startMs: number; endMs: number } }> = [];
    for (const [clipId, spans] of byClip) {
      const src = inp.sources.get(clipId);
      if (!src) throw new RenderError('Част от клиповете липсва. Пусни заданието отново.', 'no_source');
      const clipEnd = src.durationS ? Math.round(src.durationS * 1000) : null;
      for (const r of normaliseRanges(spans, clipEnd)) {
        if (!inp.norm.find(clipId, profile, lut, r.startMs, r.endMs, clipEnd)) work.push({ clipId, r });
      }
    }
    for (const { clipId, r } of work) {
      const src = inp.sources.get(clipId) as SourceInfo;
      await rep(done / work.length, 'Подготовка на клиповете.');
      const out = inp.norm.nextFile(clipId);
      await tools.ffmpeg(normaliseArgs({
        src: src.file, startMs: r.startMs, durMs: r.endMs - r.startMs, width: src.width, height: src.height, hasAudio: src.hasAudio,
        hdr: !!src.hdr, profile, lutFile: lut, out,
      }), (s) => void rep((done + Math.min(1, s / ((r.endMs - r.startMs) / 1000))) / work.length, 'Подготовка на клиповете.'));
      inp.norm.add(clipId, profile, lut, { file: out, startMs: r.startMs, endMs: r.endMs, hasAudio: src.hasAudio });
      done++;
    }
    counts.normPieces = work.length;
    counts.hdrClips = [...byClip.keys()].filter((id) => inp.sources.get(id)?.hdr).length;
  });

  // 2. Captions and text overlays as transparent tracks.
  const trackLists: string[] = [];
  await stage('captions', async () => {
    const rep = span(0.3, 0.38);
    const styleId = tl.overlays[0]?.style ?? 'A';
    const style = captionStyleOf(styleId);
    const cap = overlayCues(tl.overlays, 'caption');
    const txt = overlayCues(tl.overlays, 'text');
    counts.captions = cap.length;
    counts.texts = txt.length;
    const capTrack = await renderCaptionTrack(cap, style, FPS, totalFrames, join(inp.dir, 'captrack'), (d, t) => void rep((d / t) * 0.8, 'Субтитри.'));
    if (capTrack) trackLists.push(capTrack.listFile);
    const txtTrack = await renderCaptionTrack(txt, textOverlayStyle(style), FPS, totalFrames, join(inp.dir, 'txttrack'), (d, t) => void rep(0.8 + (d / t) * 0.2, 'Текстове.'));
    if (txtTrack) trackLists.push(txtTrack.listFile);
  });

  // 3. One segment per item.
  const segFiles: string[] = [];
  await stage('segments', async () => {
    const rep = span(0.38, 0.58);
    for (const [i, v] of tl.video.entries()) {
      const piece = inp.norm.at(v.clipId, profile, lut, v.srcInMs);
      if (!piece) throw new RenderError('Част от клиповете не се подготви. Опитай пак.', 'no_piece');
      const out = join(inp.dir, `seg_${i}.mkv`);
      await rep(i / tl.video.length, 'Сглобяване на кадрите.');
      await tools.ffmpeg(segmentArgs({
        item: v, pieceFile: piece.file, pieceStartMs: piece.startMs, pieceHasAudio: piece.hasAudio, profile, voiceGainDb: tl.audio.voiceGainDb, out,
      }));
      segFiles.push(out);
    }
    counts.segments = segFiles.length;
  });

  // 4. Join: concat copy inside runs, xfade/acrossfade between runs.
  let joined = '';
  await stage('join', async () => {
    const rep = span(0.58, 0.66);
    const plan = planJoin(tl.video);
    const runFiles: string[] = [];
    for (const [k, run] of plan.runs.entries()) {
      if (run.length === 1) { runFiles.push(segFiles[run[0]]); continue; }
      const list = join(inp.dir, `run_${k}.ffconcat`);
      const out = join(inp.dir, `run_${k}.mkv`);
      await writeFile(list, concatListText(run.map((i) => segFiles[i])));
      await tools.ffmpeg(concatCopyArgs(list, out));
      runFiles.push(out);
    }
    let acc = runFiles[0];
    for (const [k, x] of plan.xfades.entries()) {
      await rep(k / Math.max(1, plan.xfades.length), 'Преходи.');
      const out = join(inp.dir, `acc_${k}.mkv`);
      await tools.ffmpeg(xfadeArgs(acc, runFiles[k + 1], x, out));
      acc = out;
    }
    joined = acc;
    counts.runs = plan.runs.length;
    counts.transitions = plan.xfades.length;
  });

  // 5. Sfx mix and loudness measurement (pass 1).
  let audioFile: string | null = null;
  let loud: ReturnType<typeof parseLoudnorm> = null;
  await stage('audio', async () => {
    const rep = span(0.66, 0.72);
    const { placed, missing } = placeSfx(tl, inp.sfxFiles);
    counts.sfx = placed.length;
    counts.sfxMissing = missing;
    if (placed.length) {
      audioFile = join(inp.dir, 'mix.wav');
      await tools.ffmpeg(sfxMixArgs(joined, placed, audioFile));
    }
    await rep(0.5, 'Звук.');
    loud = parseLoudnorm(await tools.capture(loudnormMeasureArgs(audioFile ?? joined)));
  });

  // 6. Overlay, loudnorm pass 2 and encode.
  await stage('encode', async () => {
    const rep = span(0.72, 1);
    const total = totalFrames / TL_FPS;
    await tools.ffmpeg(
      finalEncodeArgs({ joined, audio: audioFile, tracks: trackLists, loudness: loud, profile, durationFrames: totalFrames, out: inp.out }),
      (s) => void rep(Math.min(1, s / total), 'Кодиране.'),
    );
  });

  log(`stages ms ${Object.entries(timings).map(([k, v]) => `${k}=${v}`).join(' ')}; counts ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  const l = loud as { input_i: number } | null;
  return { durationFrames: totalFrames, timings, counts, loudness: l ? { input_i: l.input_i } : null };
}
