// Supabase access with the service role. Never logs row data; errors carry only table, operation and status.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AssetStorage, BrandAssetRow, CaptionStyleId, EditTake, FinalResult, JobData, JobHead, PreviewStorage, Store, Timeline, VariantDraft, VariantRow } from './types';

export const PREVIEW_BUCKET = 'previews';
export const FONT_BUCKET = 'brand-fonts';
export const BRAND_BUCKET = 'brand-assets';
const PAGE = 1000;

export class DbError extends Error {
  constructor(where: string, status?: number) {
    super(`db ${where} failed${status ? ` (${status})` : ''}`);
  }
}

export function createServiceClient(url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY): SupabaseClient {
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs a PostgREST call, retrying network errors and 5xx/429 a few times. */
async function must<T>(where: string, run: () => PromiseLike<{ data: T | null; error: { code?: string } | null; status: number }>): Promise<T> {
  let last: DbError | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await run();
      if (!r.error) return r.data as T;
      last = new DbError(where, r.status);
      if (r.status > 0 && r.status < 500 && r.status !== 429) break;
    } catch {
      last = new DbError(where);
    }
    await sleep(Math.min(2 ** attempt * 500, 4000));
  }
  throw last ?? new DbError(where);
}

const chunk = <T,>(a: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

export class SupabaseStore implements Store {
  constructor(readonly sb: SupabaseClient = createServiceClient()) {}

  async doneJobsWithScript(): Promise<JobHead[]> {
    const q = (cols: string) => () =>
      this.sb.from('edit_jobs').select(cols)
        .eq('status', 'done').not('script', 'is', null).order('created_at', { ascending: false }).limit(200);
    let rows: JobHead[];
    try {
      rows = await must<JobHead[]>('jobs.done', q('id,title,script,script_lines,caption_style,timeline_fps,script_doc') as never);
    } catch {
      // migration 0006 not applied yet: no script_doc column
      rows = await must<JobHead[]>('jobs.done', q('id,title,script,script_lines,caption_style,timeline_fps') as never);
    }
    return rows.filter((j) => (j.script ?? '').trim().length > 0);
  }

  async jobIdsWithVariants(jobIds: string[]): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const part of chunk(jobIds, 100)) {
      const rows = await must<Array<{ job_id: string }>>('variants.byJob', () => this.sb.from('edit_variants').select('job_id').in('job_id', part));
      for (const r of rows) ids.add(r.job_id);
    }
    return ids;
  }

  async takesOf(jobId: string): Promise<EditTake[]> {
    return this.paged<EditTake>('takes', (from, to) =>
      this.sb.from('edit_takes').select('*').eq('job_id', jobId).order('id').range(from, to));
  }

  async insertVariantsIfNone(jobId: string, style: CaptionStyleId, drafts: VariantDraft[], timelines?: Timeline[]): Promise<boolean> {
    if (!drafts.length) return false;
    const have = await must<Array<{ id: string }>>('variants.exists', () => this.sb.from('edit_variants').select('id').eq('job_id', jobId).limit(1));
    if (have.length) return false;
    const rows = drafts.map((d, i) => ({
      job_id: jobId, kind: d.kind, name: d.name, caption_style: style, items: d.items, duration_s: d.duration_s, status: 'queued',
      ...(timelines?.[i] ? { timeline: timelines[i] } : {}),
    }));
    try {
      await must('variants.insert', () => this.sb.from('edit_variants').insert(rows));
    } catch (e) {
      if (!timelines) throw e;
      // no timeline column yet (migration 0006): insert without it
      await must('variants.insert', () => this.sb.from('edit_variants').insert(rows.map(({ timeline: _t, ...r }: Record<string, unknown>) => r)));
    }
    return true;
  }

  async saveTimeline(id: string, timeline: Timeline): Promise<void> {
    await must('variants.timeline', () => this.sb.from('edit_variants').update({ timeline }).eq('id', id));
  }

  async claimNextFinal(): Promise<VariantRow | null> {
    for (let i = 0; i < 3; i++) {
      const head = await must<Array<{ id: string }>>('final.next', () =>
        this.sb.from('edit_variants').select('id').eq('final_status', 'queued').order('final_requested_at', { ascending: true }).limit(1));
      if (!head.length) return null;
      const claimed = await must<VariantRow[]>('final.claim', () =>
        this.sb.from('edit_variants')
          .update({ final_status: 'rendering', final_progress: 1, final_message: 'Рендерирането започна.' })
          .eq('id', head[0].id).eq('final_status', 'queued').select('*'));
      if (claimed.length) return claimed[0];
    }
    return null;
  }

  async finalProgress(id: string, progress: number, message: string): Promise<void> {
    await must('final.progress', () =>
      this.sb.from('edit_variants').update({ final_progress: Math.max(0, Math.min(100, Math.round(progress))), final_message: message }).eq('id', id));
  }

  async markFinalReady(id: string, r: FinalResult): Promise<void> {
    await must('final.ready', () =>
      this.sb.from('edit_variants').update({
        final_status: 'ready', final_progress: 100, final_message: null, final_drive_file_id: r.drive_file_id, final_drive_url: r.drive_url,
        final_size_bytes: r.size_bytes, final_finished_at: new Date().toISOString(),
      }).eq('id', id));
  }

  async markFinalError(id: string, message: string): Promise<void> {
    await must('final.error', () => this.sb.from('edit_variants').update({ final_status: 'error', final_message: message }).eq('id', id));
  }

  async requeueStaleFinal(hours: number): Promise<number> {
    const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
    const rows = await must<Array<{ id: string }>>('final.stale', () =>
      this.sb.from('edit_variants')
        .update({ final_status: 'queued', final_progress: 0, final_message: 'Предишното рендериране прекъсна, пускам го отново.' })
        .eq('final_status', 'rendering').lt('updated_at', cutoff).select('id'));
    return rows.length;
  }

  async brandAssets(): Promise<BrandAssetRow[]> {
    return must<BrandAssetRow[]>('brand_assets', () => this.sb.from('brand_assets').select('id,kind,name,storage_path,is_default').in('kind', ['lut', 'sfx']).order('name'));
  }

  async requeueStale(hours: number): Promise<number> {
    const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
    const rows = await must<Array<{ id: string }>>('variants.stale', () =>
      this.sb.from('edit_variants')
        .update({ status: 'queued', progress: 0, message: 'Предишното рендериране прекъсна, пускам го отново.' })
        .eq('status', 'rendering').lt('updated_at', cutoff).select('id'));
    return rows.length;
  }

  async claimNext(): Promise<VariantRow | null> {
    for (let i = 0; i < 3; i++) {
      const head = await must<Array<{ id: string }>>('variants.next', () =>
        this.sb.from('edit_variants').select('id').eq('status', 'queued').order('created_at', { ascending: true }).limit(1));
      if (!head.length) return null;
      const claimed = await must<VariantRow[]>('variants.claim', () =>
        this.sb.from('edit_variants')
          .update({ status: 'rendering', progress: 1, message: 'Рендерирането започна.', preview_path: null, preview_expires_at: null })
          .eq('id', head[0].id).eq('status', 'queued').select('*'));
      if (claimed.length) return claimed[0];
    }
    return null;
  }

  async progress(id: string, progress: number, message: string): Promise<void> {
    await must('variants.progress', () =>
      this.sb.from('edit_variants').update({ progress: Math.max(0, Math.min(100, Math.round(progress))), message }).eq('id', id));
  }

  async markReady(id: string, v: { preview_path: string; preview_expires_at: string; duration_s: number }): Promise<void> {
    await must('variants.ready', () =>
      this.sb.from('edit_variants').update({ ...v, status: 'ready', progress: 100, message: null }).eq('id', id));
  }

  async markError(id: string, message: string): Promise<void> {
    await must('variants.error', () => this.sb.from('edit_variants').update({ status: 'error', message }).eq('id', id));
  }

  async loadJobData(jobId: string, clipIds: number[]): Promise<JobData> {
    const job = await must<JobData['job'][]>('job', () => this.sb.from('edit_jobs').select('*').eq('id', jobId).limit(1));
    if (!job.length) throw new DbError('job.missing');
    const clips = await must<JobData['clips']>('clips', () => this.sb.from('edit_clips').select('*').eq('job_id', jobId).order('sort_order'));
    const takes = await this.takesOf(jobId);
    const segments: JobData['segments'] = [];
    for (const id of clipIds) {
      segments.push(...(await this.paged<JobData['segments'][number]>('segments', (from, to) =>
        this.sb.from('edit_segments').select('*').eq('job_id', jobId).eq('clip_id', id).order('idx').range(from, to))));
    }
    return { job: job[0], clips, segments, takes };
  }

  async expiredPreviews(nowIso: string) {
    return must<Array<{ id: string; preview_path: string }>>('variants.expired', () =>
      this.sb.from('edit_variants').select('id,preview_path').not('preview_path', 'is', null).lt('preview_expires_at', nowIso).limit(200));
  }

  async clearPreview(id: string): Promise<void> {
    await must('variants.clear', () => this.sb.from('edit_variants').update({ preview_path: null }).eq('id', id));
  }

  async existingVariantIds(ids: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const part of chunk(ids, 100)) {
      const rows = await must<Array<{ id: string }>>('variants.ids', () => this.sb.from('edit_variants').select('id').in('id', part));
      for (const r of rows) out.add(r.id);
    }
    return out;
  }

  private async paged<T>(where: string, q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string } | null; status: number }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const rows = await must<T[]>(where, () => q(from, from + PAGE - 1));
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }
}

export class SupabasePreviewStorage implements PreviewStorage {
  constructor(private sb: SupabaseClient) {}

  async upload(path: string, localFile: string): Promise<void> {
    const body = await readFile(localFile);
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await this.sb.storage.from(PREVIEW_BUCKET).upload(path, body, { upsert: true, contentType: 'video/mp4' });
      if (!r.error) return;
      last = r.error;
      await sleep(1000 * (attempt + 1));
    }
    void last;
    throw new DbError('storage.upload');
  }

  async remove(paths: string[]): Promise<void> {
    for (const part of chunk(paths, 100)) {
      const r = await this.sb.storage.from(PREVIEW_BUCKET).remove(part);
      if (r.error) throw new DbError('storage.remove');
    }
  }

  async listAll(limit: number): Promise<string[]> {
    const out: string[] = [];
    const top = await this.sb.storage.from(PREVIEW_BUCKET).list('', { limit });
    if (top.error) throw new DbError('storage.list');
    for (const folder of top.data ?? []) {
      if (folder.id) continue; // a file at the root, not a job folder
      const inner = await this.sb.storage.from(PREVIEW_BUCKET).list(folder.name, { limit: 200 });
      if (inner.error) throw new DbError('storage.list');
      for (const f of inner.data ?? []) if (f.id) out.push(`${folder.name}/${f.name}`);
      if (out.length >= limit) break;
    }
    return out;
  }
}

/** Bucket `brand-assets` (LUTs and sound effects), read with the service role. */
export class SupabaseAssetStorage implements AssetStorage {
  constructor(private sb: SupabaseClient) {}

  async download(storagePath: string, dest: string): Promise<void> {
    const r = await this.sb.storage.from(BRAND_BUCKET).download(storagePath);
    if (r.error || !r.data) throw new DbError('assets.download');
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, new Uint8Array(await r.data.arrayBuffer()));
  }
}
