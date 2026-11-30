// Run level steps around the render loop: default variants, stale re-queue, housekeeping of previews.
import { parseScriptDoc } from '../../web/src/lib/montage/scriptdoc';
import { buildTimeline } from '../../web/src/lib/montage/timeline';
import { buildDefaultVariants } from '../../web/src/lib/montage/variants';
import type { BrandAssets } from './brand';
import type { PreviewStorage, Store, Timeline } from './types';

export const STALE_HOURS = 2;

/** Default variants (main, short, hook) for done jobs with a script that have no variants yet. Once per job. */
export async function createDefaultVariants(store: Store, brand?: Pick<BrandAssets, 'load'>): Promise<{ jobs: number; variants: number }> {
  const jobs = await store.doneJobsWithScript();
  if (!jobs.length) return { jobs: 0, variants: 0 };
  const have = await store.jobIdsWithVariants(jobs.map((j) => j.id));
  let nJobs = 0;
  let nVariants = 0;
  for (const j of jobs) {
    if (have.has(j.id)) continue;
    const takes = await store.takesOf(j.id);
    const doc = j.script_doc ?? parseScriptDoc(j.script);
    const cta = doc.lines.filter((l) => l.cta).map((l) => l.idx);
    const drafts = buildDefaultVariants(takes, j.script_lines, cta);
    if (!drafts.length) continue;
    const style = doc.meta.style ?? j.caption_style ?? 'A';
    // The timeline of each variant is stored with it, so the Hub can show it before anything is rendered.
    let timelines: Timeline[] | undefined;
    try {
      const data = await store.loadJobData(j.id, [...new Set(takes.map((t) => t.clip_id))]);
      const b = brand ? await brand.load() : { sfxNames: [], lutNames: [], defaultLut: null };
      timelines = drafts.map((d) => buildTimeline(data.job, data.clips, data.segments, takes, d.items, {
        doc, style, sfxNames: b.sfxNames, defaultLut: b.defaultLut, lutNames: b.lutNames,
      }));
    } catch { timelines = undefined; } // the renderer builds it again before rendering
    if (await store.insertVariantsIfNone(j.id, style, drafts, timelines)) { nJobs++; nVariants += drafts.length; }
  }
  return { jobs: nJobs, variants: nVariants };
}

/** Deletes expired preview objects (and clears their path), then objects whose variant no longer exists. */
export async function housekeeping(store: Store, storage: PreviewStorage, now = new Date()): Promise<{ expired: number; orphans: number }> {
  const expired = await store.expiredPreviews(now.toISOString());
  if (expired.length) {
    await storage.remove(expired.map((e) => e.preview_path));
    for (const e of expired) await store.clearPreview(e.id);
  }
  let orphans = 0;
  const objects = await storage.listAll(1000);
  const idOf = (p: string) => p.split('/').pop()?.replace(/\.mp4$/, '') ?? '';
  const ids = objects.map(idOf).filter(Boolean);
  if (ids.length) {
    const alive = await store.existingVariantIds(ids);
    const dead = objects.filter((p) => !alive.has(idOf(p)));
    if (dead.length) { await storage.remove(dead); orphans = dead.length; }
  }
  return { expired: expired.length, orphans };
}
