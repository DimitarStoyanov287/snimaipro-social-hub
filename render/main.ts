// Renderer entry: housekeeping, default variants, then render queued variants one by one.
// Privacy: the repo and the Actions logs are public. Log ids, counts and timings only.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServiceClient, SupabasePreviewStorage, SupabaseStore } from './src/db';
import { GoogleDrive } from './src/drive';
import { bucketFonts } from './src/fonts';
import { createDefaultVariants, housekeeping, STALE_HOURS } from './src/jobs';
import { ClipCache, processVariant, realTools } from './src/render';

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
    const created = await createDefaultVariants(store);
    if (created.variants) log(`created ${created.variants} variants for ${created.jobs} jobs`);

    const cache = new ClipCache(work, new GoogleDrive());
    const deps = { store, storage, fonts: bucketFonts(sb), cache, tools: realTools, workDir: join(work, 'out'), log };
    let ok = 0;
    let failed = 0;
    while ((Date.now() - started) / 60_000 < BUDGET_MIN) {
      const v = await store.claimNext();
      if (!v) break;
      if (await processVariant(deps, v)) ok++; else failed++;
    }
    await cache.release();
    log(`done: ${ok} ready, ${failed} failed, ${Math.round((Date.now() - started) / 1000)} s`);
    return 0;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

main().then((code) => process.exit(code), (e) => {
  console.error(`render run failed: ${e instanceof Error ? e.message : 'unknown'}`);
  process.exit(1);
});
