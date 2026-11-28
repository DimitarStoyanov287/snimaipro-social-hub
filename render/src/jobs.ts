// Run level steps around the render loop: default variants, stale re-queue, housekeeping of previews.
import { buildDefaultVariants } from '../../web/src/lib/montage/variants';
import type { PreviewStorage, Store } from './types';

export const STALE_HOURS = 2;

/** Default variants (main, short, hook) for done jobs with a script that have no variants yet. Once per job. */
export async function createDefaultVariants(store: Store): Promise<{ jobs: number; variants: number }> {
  const jobs = await store.doneJobsWithScript();
  if (!jobs.length) return { jobs: 0, variants: 0 };
  const have = await store.jobIdsWithVariants(jobs.map((j) => j.id));
  let nJobs = 0;
  let nVariants = 0;
  for (const j of jobs) {
    if (have.has(j.id)) continue;
    const takes = await store.takesOf(j.id);
    const drafts = buildDefaultVariants(takes, j.script_lines);
    if (!drafts.length) continue;
    if (await store.insertVariantsIfNone(j.id, j.caption_style ?? 'A', drafts)) { nJobs++; nVariants += drafts.length; }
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
