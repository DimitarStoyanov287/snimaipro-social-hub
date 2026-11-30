// One variant, start to finish: timeline, clips, staged render, upload. Preview and final share the pipeline.
// Logs counts and timings only, never text, names or script.
import { mkdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { captionStyleOf } from '../../web/src/lib/montage/captionStyles';
import { buildTimeline, type Timeline } from '../../web/src/lib/montage/timeline';
import { type BrandAssets } from './brand';
import { probeFile, type ProbeResult, runFfmpeg, runFfmpegCapture, type SourceInfo } from './ffmpeg';
import { NormCache, renderTimeline } from './pipeline';
import { FINAL_PROFILE, PREVIEW_PROFILE, type Profile } from './stages';
import {
  type Drive, type DriveUploader, type EditClip, type FontProvider, type PreviewStorage, RenderError, type Store, type VariantRow,
} from './types';

export const PREVIEW_DAYS = 7;
export const previewPath = (v: Pick<VariantRow, 'id' | 'job_id'>) => `${v.job_id}/${v.id}.mp4`;
export const NO_OUTPUT_FOLDER_MSG = 'Няма зададена папка за готовите видеа';

export interface Tools {
  probe: (file: string) => Promise<ProbeResult>;
  ffmpeg: (args: string[], onProgress?: (outSeconds: number) => void) => Promise<void>;
  capture: (args: string[]) => Promise<string>;
}
export const realTools: Tools = { probe: probeFile, ffmpeg: runFfmpeg, capture: runFfmpegCapture };

type Source = SourceInfo & { durationS?: number };

/** Downloaded clips of the job being rendered, reused across its variants; only one job is kept on disk. */
export class ClipCache {
  private jobId: string | null = null;
  private files = new Map<number, Source>();
  downloads = 0;
  readonly norm: NormCache;

  constructor(private root: string, private drive: Drive, private tools: Pick<Tools, 'probe'> = realTools) {
    this.norm = new NormCache(join(root, 'norm'));
  }

  async switchTo(jobId: string): Promise<void> {
    if (this.jobId === jobId) return;
    await this.release();
    this.jobId = jobId;
  }

  async release(): Promise<void> {
    if (this.jobId) await rm(join(this.root, 'clips', this.jobId), { recursive: true, force: true });
    await this.norm.clear();
    this.jobId = null;
    this.files.clear();
  }

  async ensure(jobId: string, clip: EditClip): Promise<Source> {
    await this.switchTo(jobId);
    const have = this.files.get(clip.id);
    if (have) return have;
    const ext = /^\.[a-z0-9]{1,5}$/i.test(extname(clip.name)) ? extname(clip.name).toLowerCase() : '.mp4';
    const dir = join(this.root, 'clips', jobId);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `clip_${clip.id}${ext}`);
    await this.drive.download(clip.drive_file_id, file);
    this.downloads++;
    const p = await this.tools.probe(file);
    const info: Source = { file, width: p.width, height: p.height, hasAudio: p.hasAudio, hdr: p.hdr, durationS: p.durationS };
    this.files.set(clip.id, info);
    return info;
  }
}

export interface RenderDeps {
  store: Store;
  storage: PreviewStorage;
  fonts: FontProvider;
  cache: ClipCache;
  tools: Tools;
  brand: BrandAssets;
  /** Final upload target; without it a final fails with a clear message. */
  uploader?: DriveUploader;
  /** DRIVE_OUTPUT_FOLDER_ID */
  outputFolderId?: string | null;
  /** Scratch directory for captions and output. */
  workDir: string;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** Progress writer: at most one write every few seconds unless the stage changes. */
function reporter(write: (pct: number, msg: string) => Promise<void>, now: () => number) {
  let lastAt = 0;
  let lastPct = -1;
  return async (pct: number, msg: string, force = false) => {
    const p = Math.max(1, Math.min(99, Math.round(pct)));
    if (!force && (p === lastPct || now() - lastAt < 4000)) return;
    lastAt = now();
    lastPct = p;
    try { await write(p, msg); } catch { /* progress is best effort */ }
  };
}

interface Rendered { file: string; timeline: Timeline; work: string; jobTitle: string }

/**
 * The shared part: fresh timeline from the variant's items and the script, clips from Drive, brand assets, pipeline.
 * The caller removes `work`.
 */
async function buildAndRender(
  deps: RenderDeps, v: VariantRow, profile: Profile, report: (pct: number, msg: string, force?: boolean) => Promise<void>,
): Promise<Rendered> {
  const log = deps.log ?? (() => {});
  if (!Array.isArray(v.items) || !v.items.length) throw new RenderError('Вариантът е празен.', 'empty');
  const style = captionStyleOf(v.caption_style);
  await deps.fonts.ensure(style.id); // fail before any download

  const clipIds = [...new Set(v.items.map((i) => i.clip_id))];
  const data = await deps.store.loadJobData(v.job_id, clipIds);
  const brand = await deps.brand.load();
  const timeline = buildTimeline(data.job, data.clips, data.segments, data.takes, v.items, {
    style: v.caption_style, sfxNames: brand.sfxNames, defaultLut: brand.defaultLut, lutNames: brand.lutNames,
  });
  if (!timeline.video.length || timeline.video.length !== v.items.length) {
    throw new RenderError('Част от клиповете липсва. Пусни заданието отново.', 'missing_clip');
  }
  try { await deps.store.saveTimeline(v.id, timeline); } catch { log(`variant ${v.id}: timeline not saved (migration 0006?)`); }
  log(`variant ${v.id}: ${profile.kind}, ${timeline.video.length} items, ${clipIds.length} clips, ${timeline.overlays.length} overlays, ${timeline.durationMs} ms`);

  // clips
  const sources = new Map<number, Source>();
  const clipById = new Map(data.clips.map((c) => [c.id, c]));
  const t1 = Date.now();
  const used = [...new Set(timeline.video.map((x) => x.clipId))];
  for (const [n, id] of used.entries()) {
    await report(2 + (6 * n) / used.length, `Изтегляне на клип ${n + 1} от ${used.length}.`, true);
    sources.set(id, await deps.cache.ensure(v.job_id, clipById.get(id) as EditClip));
  }
  log(`variant ${v.id}: clips ready in ${Date.now() - t1} ms (${deps.cache.downloads} downloads so far)`);

  // brand assets, downloaded once per run
  const lut = await deps.brand.lutFile(timeline.grade.lut);
  const sfxFiles = await deps.brand.sfxFiles([...new Set(timeline.audio.sfx.map((s) => s.name))]);

  const work = join(deps.workDir, `${v.id}-${profile.kind}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const out = join(work, `${profile.kind}.mp4`);
  try {
    const res = await renderTimeline({
      timeline, profile, sources, norm: deps.cache.norm, lutFile: lut, sfxFiles, dir: join(work, 'tmp'), out, tools: deps.tools, log,
      report: (frac, msg) => report(8 + 86 * frac, msg),
    });
    log(`variant ${v.id}: ${profile.kind} stages ${JSON.stringify(res.timings)} frames ${res.durationFrames}`);
    return { file: out, timeline, work, jobTitle: data.job.title };
  } catch (e) {
    await rm(work, { recursive: true, force: true });
    throw e;
  }
}

/** Renders one claimed variant to a preview and marks it ready. Throws RenderError (user message) on failure. */
export async function renderVariant(deps: RenderDeps, v: VariantRow): Promise<{ durationS: number; bytes: number }> {
  const log = deps.log ?? (() => {});
  const clock = deps.now ?? (() => new Date());
  const t0 = Date.now();
  const report = reporter((p, m) => deps.store.progress(v.id, p, m), Date.now);
  const r = await buildAndRender(deps, v, PREVIEW_PROFILE, report);
  try {
    const bytes = (await stat(r.file)).size;
    await report(96, 'Качване на прегледа.', true);
    const path = previewPath(v);
    try {
      await deps.storage.upload(path, r.file);
    } catch {
      throw new RenderError('Прегледът не се качи. Опитай пак след малко.', 'upload');
    }
    const durationS = Math.round(r.timeline.durationMs) / 1000;
    await deps.store.markReady(v.id, {
      preview_path: path,
      preview_expires_at: new Date(clock().getTime() + PREVIEW_DAYS * 86_400_000).toISOString(),
      duration_s: durationS,
    });
    log(`variant ${v.id}: preview ready in ${Date.now() - t0} ms, ${bytes} bytes`);
    return { durationS, bytes };
  } finally {
    await rm(r.work, { recursive: true, force: true });
  }
}

/** `YYYY-MM-DD {job title} {variant name}.mp4`, date in Sofia time. */
export function finalFileName(jobTitle: string, variantName: string, now: Date): string {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const clean = (s: string) => s.replace(/[\u0000-\u001f\\/]+/g, '-').replace(/\s+/g, ' ').trim();
  const name = `${date} ${clean(jobTitle)} ${clean(variantName)}`.replace(/\s+/g, ' ').trim().slice(0, 200).trim();
  return `${name}.mp4`;
}

/** Renders one claimed final (1080x1920) and uploads it to the Drive output folder. Throws RenderError on failure. */
export async function renderFinal(deps: RenderDeps, v: VariantRow): Promise<{ bytes: number }> {
  const log = deps.log ?? (() => {});
  const clock = deps.now ?? (() => new Date());
  const t0 = Date.now();
  const folder = (deps.outputFolderId ?? '').trim();
  if (!folder || !deps.uploader) throw new RenderError(NO_OUTPUT_FOLDER_MSG, 'no_output_folder');
  const report = reporter((p, m) => deps.store.finalProgress(v.id, p, m), Date.now);
  const r = await buildAndRender(deps, v, FINAL_PROFILE, report);
  try {
    const bytes = (await stat(r.file)).size;
    await report(95, 'Качване в Google Drive.', true);
    const name = finalFileName(r.jobTitle, v.name, clock());
    const tUp = Date.now();
    let up;
    try {
      up = await deps.uploader.upload(r.file, name, folder, (sent, total) => void report(95 + (4 * sent) / Math.max(1, total), 'Качване в Google Drive.'));
    } catch (e) {
      if (e instanceof RenderError) throw e;
      throw new RenderError('Качването в Google Drive не успя. Опитай пак след малко.', 'drive_upload');
    }
    log(`variant ${v.id}: upload ${Date.now() - tUp} ms, ${bytes} bytes`);
    await deps.store.markFinalReady(v.id, { drive_file_id: up.id, drive_url: up.webViewLink, size_bytes: up.size || bytes });
    log(`variant ${v.id}: final ready in ${Date.now() - t0} ms`);
    return { bytes };
  } finally {
    await rm(r.work, { recursive: true, force: true });
  }
}

function failure(deps: RenderDeps, id: string, kind: string, e: unknown): string {
  const user = e instanceof RenderError ? e.userMessage : 'Рендерирането не успя. Опитай пак.';
  const code = e instanceof RenderError ? e.code : e instanceof Error ? e.constructor.name : 'unknown';
  (deps.log ?? (() => {}))(`variant ${id}: ${kind} failed (${code})`);
  return user;
}

/** Claimed variant in, final status out: errors become a Bulgarian message on the row. */
export async function processVariant(deps: RenderDeps, v: VariantRow): Promise<boolean> {
  try {
    await renderVariant(deps, v);
    return true;
  } catch (e) {
    const user = failure(deps, v.id, 'preview', e);
    try { await deps.store.markError(v.id, user); } catch { /* the stale re-queue will pick it up */ }
    return false;
  }
}

/** Claimed final in, final_status out. */
export async function processFinal(deps: RenderDeps, v: VariantRow): Promise<boolean> {
  try {
    await renderFinal(deps, v);
    return true;
  } catch (e) {
    const user = failure(deps, v.id, 'final', e);
    try { await deps.store.markFinalError(v.id, user); } catch { /* the stale re-queue will pick it up */ }
    return false;
  }
}
