// Renderer entry: housekeeping, default variants, then render queued previews and queued finals one by one.
// Privacy: the repo and the Actions logs are public. Log ids, counts and timings only.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrandAssets } from './src/brand';
import { createServiceClient, SupabaseAssetStorage, SupabasePreviewStorage, SupabaseStore } from './src/db';
import { GoogleDrive, GoogleDriveUploader } from './src/drive';
import { bucketFonts } from './src/fonts';
import { createDefaultVariants, housekeeping, STALE_HOURS } from './src/jobs';
import { ClipCache, processFinal, processVariant, realTools } from './src/render';

const BUDGET_MIN = Number(process.env.RENDER_BUDGET_MIN ?? 200);
const log = (m: string) => console.log(m);

async function main(): Promise<number> {
  const started = Date.now();
  const sb = createServiceClient();
  const store = new SupabaseStore(sb);
  const storage = new SupabasePreviewStorage(sb);
  const work = await mkdtemp(join(tmpdir(), 'render-'));
  try {
    try {
      const h = await housekeeping(store, storage);
      log(`housekeeping: ${h.expired} expired, ${h.orphans} orphans removed`);
    } catch {
      log('housekeeping failed, continuing');
    }
    const stale = await store.requeueStale(STALE_HOURS);
    if (stale) log(`re-queued ${stale} stale variants`);
    let finalsAvailable = true;
    try {
      const staleFinal = await store.requeueStaleFinal(STALE_HOURS);
      if (staleFinal) log(`re-queued ${staleFinal} stale finals`);
    } catch {
      finalsAvailable = false;
      log('finals not available (migration 0006 missing?), previews only');
    }
    const brand = new BrandAssets(store, new SupabaseAssetStorage(sb), join(work, 'brand'), log);
    const created = await createDefaultVariants(store, brand);
    if (created.variants) log(`created ${created.variants} variants for ${created.jobs} jobs`);

    let uploader: GoogleDriveUploader | undefined;
    const outputFolderId = (process.env.DRIVE_OUTPUT_FOLDER_ID ?? '').trim() || null;
    const cache = new ClipCache(work, new GoogleDrive());
    const deps = {
      store, storage, fonts: bucketFonts(sb), cache, tools: realTools, brand, outputFolderId, workDir: join(work, 'out'), log,
      // created lazily: only a final needs write access to Drive
      get uploader() { return uploader ??= GoogleDriveUploader.fromEnvironment(); },
    };
    let ok = 0;
    let failed = 0;
    let finals = 0;
    while ((Date.now() - started) / 60_000 < BUDGET_MIN) {
      // previews first (the team is waiting at the page), then finals
      const v = await store.claimNext();
      if (v) { if (await processVariant(deps, v)) ok++; else failed++; continue; }
      if (!finalsAvailable) break;
      let f = null;
      try { f = await store.claimNextFinal(); } catch { finalsAvailable = false; log('finals not available (migration 0006 missing?)'); }
      if (!f) break;
      if (await processFinal(deps, f)) finals++; else failed++;
    }
    await cache.release();
    log(`done: ${ok} previews, ${finals} finals, ${failed} failed, ${Math.round((Date.now() - started) / 1000)} s`);
    return 0;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

main().then((code) => process.exit(code), (e) => {
  console.error(`render run failed: ${e instanceof Error ? e.message : 'unknown'}`);
  process.exit(1);
});
