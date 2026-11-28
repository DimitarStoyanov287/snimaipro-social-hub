// One variant, start to finish: plan, clips, captions, ffmpeg, upload. Logs counts and timings only.
import { mkdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { buildCaptionCues } from '../../web/src/lib/montage/captions';
import { captionStyleOf } from '../../web/src/lib/montage/captionStyles';
import { pickTimelineFps } from '../../web/src/lib/montage/timecode';
import { variantCutPlan } from '../../web/src/lib/montage/variants';
import { renderCaptionTrack } from './captions';
import { buildFfmpegArgs, probeFile, type ProbeResult, runFfmpeg, type SourceInfo } from './ffmpeg';
import { type Drive, type EditClip, type FontProvider, type PreviewStorage, RenderError, type Store, type VariantRow } from './types';

export const PREVIEW_DAYS = 7;
export const previewPath = (v: Pick<VariantRow, 'id' | 'job_id'>) => `${v.job_id}/${v.id}.mp4`;

export interface Tools {
  probe: (file: string) => Promise<ProbeResult>;
  ffmpeg: (args: string[], onProgress?: (outSeconds: number) => void) => Promise<void>;
}
export const realTools: Tools = { probe: probeFile, ffmpeg: runFfmpeg };

/** Downloaded clips of the job being rendered, reused across its variants; only one job is kept on disk. */
export class ClipCache {
  private jobId: string | null = null;
  private files = new Map<number, SourceInfo>();
  downloads = 0;

  constructor(private root: string, private drive: Drive, private tools: Pick<Tools, 'probe'> = realTools) {}

  async switchTo(jobId: string): Promise<void> {
    if (this.jobId === jobId) return;
    await this.release();
    this.jobId = jobId;
  }

  async release(): Promise<void> {
    if (this.jobId) await rm(join(this.root, 'clips', this.jobId), { recursive: true, force: true });
    this.jobId = null;
    this.files.clear();
  }

  async ensure(jobId: string, clip: EditClip): Promise<SourceInfo> {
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
    const info: SourceInfo = { file, width: p.width, height: p.height, hasAudio: p.hasAudio };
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
  /** Scratch directory for captions and output. */
  workDir: string;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** Progress writer: at most one write every few seconds unless the stage changes. */
function reporter(store: Store, id: string, now: () => number) {
  let lastAt = 0;
  let lastPct = -1;
  return async (pct: number, msg: string, force = false) => {
    const p = Math.max(1, Math.min(99, Math.round(pct)));
    if (!force && (p === lastPct || now() - lastAt < 4000)) return;
    lastAt = now();
    lastPct = p;
    try { await store.progress(id, p, msg); } catch { /* progress is best effort */ }
  };
}

/** Renders one claimed variant to a preview and marks it ready. Throws RenderError (user message) on failure. */
export async function renderVariant(deps: RenderDeps, v: VariantRow): Promise<{ durationS: number; bytes: number }> {
  const log = deps.log ?? (() => {});
  const clock = deps.now ?? (() => new Date());
  const t0 = Date.now();
  const report = reporter(deps.store, v.id, Date.now);
  if (!Array.isArray(v.items) || !v.items.length) throw new RenderError('Вариантът е празен.', 'empty');

  const style = captionStyleOf(v.caption_style);
  await deps.fonts.ensure(style.id); // fail before any download

  const clipIds = [...new Set(v.items.map((i) => i.clip_id))];
  const data = await deps.store.loadJobData(v.job_id, clipIds);
  const fps = pickTimelineFps(data.job.timeline_fps, data.clips);
  const plan = variantCutPlan(data.clips, data.takes, v.items, fps);
  if (plan.items.length !== v.items.length || plan.totalFrames <= 0) {
    throw new RenderError('Част от клиповете липсва. Пусни заданието отново.', 'missing_clip');
  }
  const cues = buildCaptionCues(plan, data.segments, style);
  log(`variant ${v.id}: ${plan.items.length} items, ${clipIds.length} clips, ${cues.length} cues, ${plan.totalFrames} frames @ ${fps.label}`);

  // 1. clips
  const sources = new Map<number, SourceInfo>();
  const clipById = new Map(data.clips.map((c) => [c.id, c]));
  const t1 = Date.now();
  for (const [n, id] of clipIds.entries()) {
    await report(3 + (32 * n) / clipIds.length, `Изтегляне на клип ${n + 1} от ${clipIds.length}.`, true);
    sources.set(id, await deps.cache.ensure(v.job_id, clipById.get(id) as EditClip));
  }
  log(`variant ${v.id}: clips ready in ${Date.now() - t1} ms (${deps.cache.downloads} downloads so far)`);

  // 2. captions
  const work = join(deps.workDir, v.id);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    await report(36, 'Рендериране на субтитрите.', true);
    const t2 = Date.now();
    const track = await renderCaptionTrack(cues, style, fps, plan.totalFrames, work, (done, total) => void report(36 + (10 * done) / total, 'Рендериране на субтитрите.'));
    log(`variant ${v.id}: captions ${track ? track.pngCount : 0} png in ${Date.now() - t2} ms`);

    // 3. ffmpeg
    const out = join(work, 'preview.mp4');
    const args = buildFfmpegArgs({ items: plan.items, sources, fps, totalFrames: plan.totalFrames, captionList: track?.listFile ?? null, output: out });
    const total = plan.totalFrames / fps.fps;
    await report(47, 'Сглобяване на видеото.', true);
    const t3 = Date.now();
    await deps.tools.ffmpeg(args, (s) => void report(47 + (48 * Math.min(s, total)) / total, 'Сглобяване на видеото.'));
    const bytes = (await stat(out)).size;
    log(`variant ${v.id}: ffmpeg ${Date.now() - t3} ms, ${bytes} bytes`);

    // 4. upload
    await report(96, 'Качване на прегледа.', true);
    const path = previewPath(v);
    try {
      await deps.storage.upload(path, out);
    } catch {
      throw new RenderError('Прегледът не се качи. Опитай пак след малко.', 'upload');
    }
    const durationS = Math.round(total * 1000) / 1000;
    await deps.store.markReady(v.id, {
      preview_path: path,
      preview_expires_at: new Date(clock().getTime() + PREVIEW_DAYS * 86_400_000).toISOString(),
      duration_s: durationS,
    });
    log(`variant ${v.id}: ready in ${Date.now() - t0} ms`);
    return { durationS, bytes };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Claimed variant in, final status out: errors become a Bulgarian message on the row. */
export async function processVariant(deps: RenderDeps, v: VariantRow): Promise<boolean> {
  try {
    await renderVariant(deps, v);
    return true;
  } catch (e) {
    const user = e instanceof RenderError ? e.userMessage : 'Рендерирането не успя. Опитай пак.';
    const code = e instanceof RenderError ? e.code : e instanceof Error ? e.constructor.name : 'unknown';
    (deps.log ?? (() => {}))(`variant ${v.id}: failed (${code})`);
    try { await deps.store.markError(v.id, user); } catch { /* the stale re-queue will pick it up */ }
    return false;
  }
}
