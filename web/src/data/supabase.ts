import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CaptionStyleId, EditClip, EditJob, EditJobDetail, EditJobInput, EditSegment, EditTake, EditVariant, EditVariantInput,
  AccountDaily, AccountSnapshot, IngestRun, PlannedPost, PlannedPostInput, PlannedPostPatch, PostLatest,
  PostMetric, PostOverview, PostResult, PostResultInput, PostResultPatch,
} from '../types/db';
import type { DataApi } from './types';

interface DbError { message: string; code?: string }

function check<T>(res: { data: T | null; error: DbError | null }): T {
  if (res.error) {
    if (res.error.code === '23505') throw new Error('Тази публикация вече е свързана с друг план.');
    throw new Error(res.error.message);
  }
  return res.data as T;
}

const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

// PostgREST can return numeric columns as strings; the UI always works with numbers.
const asJob = (r: EditJob): EditJob => ({
  ...r, caption_style: r.caption_style === 'B' ? 'B' : 'A', timeline_fps: numOrNull(r.timeline_fps), progress: num(r.progress), script_lines: Array.isArray(r.script_lines) ? r.script_lines : [],
});
const asClip = (r: EditClip): EditClip => ({ ...r, duration_s: num(r.duration_s), fps: numOrNull(r.fps) });
const asSegment = (r: EditSegment): EditSegment => ({
  ...r, start_s: num(r.start_s), end_s: num(r.end_s), words: Array.isArray(r.words) ? r.words : [],
});
const asTake = (r: EditTake): EditTake => ({
  ...r, start_s: num(r.start_s), end_s: num(r.end_s), similarity: num(r.similarity), score: num(r.score), words_per_sec: numOrNull(r.words_per_sec),
});

const asVariant = (r: EditVariant): EditVariant => ({
  ...r, caption_style: r.caption_style === 'B' ? 'B' : 'A', items: Array.isArray(r.items) ? r.items : [],
  duration_s: numOrNull(r.duration_s), progress: num(r.progress),
});
const VARIANT_HINT = 'Вариантите още не са включени в базата данни (липсва миграция 0005).';
const isMissingTable = (e: DbError | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205');

const MIGRATION_HINT = 'Монтажът още не е включен в базата данни (липсва миграция 0003).';

export function createSupabaseApi(sb: SupabaseClient): DataApi {
  let postsCache: Promise<PostOverview[]> | null = null;

  async function loadPosts(): Promise<PostOverview[]> {
    const res = await sb.from('post_overview').select('*').order('posted_at', { ascending: false }).limit(5000);
    if (!res.error) return (res.data as PostOverview[]) ?? [];
    // Migration 0002 not applied yet: fall back to post_latest so v1 pages keep working.
    const fb = await sb.from('post_latest').select('*').order('posted_at', { ascending: false }).limit(5000);
    const rows = check<PostLatest[]>(fb as never) ?? [];
    return rows.map((r) => ({ ...r, rentals: 0, inquiries: 0, signups: 0 }));
  }

  return {
    demo: false,
    async isAllowed(email) {
      const res = await sb.from('allowed_users').select('email').eq('email', email).maybeSingle();
      if (res.error) throw new Error(res.error.message);
      return !!res.data;
    },
    getPosts() {
      if (!postsCache) {
        postsCache = loadPosts();
        postsCache.catch(() => { postsCache = null; });
      }
      return postsCache;
    },
    async getPost(id) {
      const [p, h] = await Promise.all([
        sb.from('post_overview').select('*').eq('id', id).maybeSingle(),
        sb.from('post_metrics').select('*').eq('post_id', id).order('captured_on', { ascending: true }),
      ]);
      let post: PostOverview | null = null;
      if (!p.error) post = p.data as PostOverview | null;
      else {
        const fb = await sb.from('post_latest').select('*').eq('id', id).maybeSingle();
        const row = check<PostLatest | null>(fb as never);
        post = row ? { ...row, rentals: 0, inquiries: 0, signups: 0 } : null;
      }
      if (!post) return null;
      return { post, history: check<PostMetric[]>(h as never) ?? [] };
    },
    async updatePostTags(id, patch) {
      const res = await sb.from('posts').update(patch).eq('id', id).select('id');
      const rows = check<Array<{ id: string }>>(res as never);
      if (!rows || rows.length === 0) throw new Error('Нямате право да редактирате или публикацията не е намерена.');
      postsCache = null;
    },
    async getAccountDaily() {
      const res = await sb.from('account_daily').select('*').order('day', { ascending: true }).limit(2000);
      return check<AccountDaily[]>(res as never) ?? [];
    },
    async getSnapshots() {
      const res = await sb.from('account_snapshots').select('*').order('captured_on', { ascending: true }).limit(2000);
      return check<AccountSnapshot[]>(res as never) ?? [];
    },
    async getIngestRuns() {
      const res = await sb.from('ingest_runs').select('*').order('started_at', { ascending: false }).limit(30);
      return check<IngestRun[]>(res as never) ?? [];
    },

    async getPostResults(postId) {
      const res = await sb.from('post_results').select('*').eq('post_id', postId)
        .order('entry_date', { ascending: false }).order('id', { ascending: false });
      return check<PostResult[]>(res as never) ?? [];
    },
    async getAllResults() {
      const res = await sb.from('post_results').select('*').order('entry_date', { ascending: false }).limit(10000);
      return check<PostResult[]>(res as never) ?? [];
    },
    async addPostResult(input: PostResultInput) {
      const res = await sb.from('post_results').insert(input).select('*').single();
      postsCache = null;
      return check<PostResult>(res as never);
    },
    async updatePostResult(id, patch: PostResultPatch) {
      const res = await sb.from('post_results').update(patch).eq('id', id).select('*').single();
      postsCache = null;
      return check<PostResult>(res as never);
    },
    async deletePostResult(id) {
      const res = await sb.from('post_results').delete().eq('id', id).select('id');
      check(res as never);
      postsCache = null;
    },

    async getPlannedPosts() {
      const res = await sb.from('planned_posts').select('*').order('planned_for', { ascending: true, nullsFirst: false }).limit(5000);
      return check<PlannedPost[]>(res as never) ?? [];
    },
    async createPlannedPost(input: PlannedPostInput) {
      const res = await sb.from('planned_posts').insert(input).select('*').single();
      return check<PlannedPost>(res as never);
    },
    async updatePlannedPost(id, patch: PlannedPostPatch) {
      const res = await sb.from('planned_posts').update(patch).eq('id', id).select('*').single();
      return check<PlannedPost>(res as never);
    },
    async deletePlannedPost(id) {
      const res = await sb.from('planned_posts').delete().eq('id', id).select('id');
      check(res as never);
    },

    async getEditJobs() {
      const res = await sb.from('edit_jobs').select('*').order('created_at', { ascending: false }).limit(200);
      if (res.error?.code === '42P01' || res.error?.code === 'PGRST205') throw new Error(MIGRATION_HINT);
      return (check<EditJob[]>(res as never) ?? []).map(asJob);
    },
    async createEditJob(input: EditJobInput) {
      let res = await sb.from('edit_jobs').insert({ language: 'bg', ...input }).select('*').single();
      // Before migration 0004 the column does not exist: create the job without it.
      if (res.error && input.caption_style && /caption_style/.test(res.error.message)) {
        const { caption_style: _drop, ...rest } = input;
        res = await sb.from('edit_jobs').insert({ language: 'bg', ...rest }).select('*').single();
      }
      return asJob(check<EditJob>(res as never));
    },
    async getEditJob(id) {
      const j = await sb.from('edit_jobs').select('*').eq('id', id).maybeSingle();
      const job = check<EditJob | null>(j as never);
      if (!job) return null;
      const [c, s, t] = await Promise.all([
        sb.from('edit_clips').select('*').eq('job_id', id).order('sort_order').order('id'),
        sb.from('edit_segments').select('*').eq('job_id', id).order('clip_id').order('idx').limit(20000),
        sb.from('edit_takes').select('*').eq('job_id', id).order('line_idx').order('rank').limit(5000),
      ]);
      const detail: EditJobDetail = {
        job: asJob(job),
        clips: (check<EditClip[]>(c as never) ?? []).map(asClip),
        segments: (check<EditSegment[]>(s as never) ?? []).map(asSegment),
        takes: (check<EditTake[]>(t as never) ?? []).map(asTake),
      };
      return detail;
    },
    async setChosenTake(jobId, lineIdx, takeId) {
      // The partial unique index allows one chosen take per line, so unset first, then set.
      const off = await sb.from('edit_takes').update({ chosen: false }).eq('job_id', jobId).eq('line_idx', lineIdx).eq('chosen', true);
      check(off as never);
      if (takeId == null) return;
      const on = await sb.from('edit_takes').update({ chosen: true }).eq('id', takeId).eq('job_id', jobId).eq('line_idx', lineIdx).select('id');
      const rows = check<Array<{ id: number }>>(on as never);
      if (!rows || rows.length === 0) throw new Error('Дублът не е намерен.');
    },
    async setCaptionStyle(id: string, style: CaptionStyleId) {
      const res = await sb.from('edit_jobs').update({ caption_style: style }).eq('id', id).select('id');
      if (res.error && /caption_style/.test(res.error.message)) throw new Error('Стиловете на надписите още не са включени в базата данни (липсва миграция 0004).');
      const rows = check<Array<{ id: string }>>(res as never);
      if (!rows || rows.length === 0) throw new Error('Обработката не е намерена.');
    },
    async deleteEditJob(id) {
      const res = await sb.from('edit_jobs').delete().eq('id', id).select('id');
      check(res as never);
    },
    async requeueEditJob(id) {
      // Clips cascade to segments and takes, so the worker starts from a clean job.
      const clean = await sb.from('edit_clips').delete().eq('job_id', id);
      check(clean as never);
      const res = await sb.from('edit_jobs')
        .update({ status: 'queued', progress: 0, message: null, started_at: null, finished_at: null })
        .eq('id', id).select('*').single();
      return asJob(check<EditJob>(res as never));
    },

    async getVariants(jobId) {
      const res = await sb.from('edit_variants').select('*').eq('job_id', jobId).order('created_at').order('id');
      if (isMissingTable(res.error)) throw new Error(VARIANT_HINT);
      return (check<EditVariant[]>(res as never) ?? []).map(asVariant);
    },
    async getAllVariants() {
      const res = await sb.from('edit_variants')
        .select('id,job_id,kind,name,status,selected,created_at').order('created_at').limit(2000);
      // Before migration 0005 the job list simply has no variant hints.
      if (isMissingTable(res.error)) return [];
      return (check<EditVariant[]>(res as never) ?? []).map((r) => asVariant({ ...r, items: [] } as EditVariant));
    },
    async createVariant(input: EditVariantInput) {
      const res = await sb.from('edit_variants').insert(input).select('*').single();
      if (isMissingTable(res.error)) throw new Error(VARIANT_HINT);
      return asVariant(check<EditVariant>(res as never));
    },
    async selectVariant(jobId, variantId) {
      // The partial unique index allows one selected variant per job, so unset first, then set.
      const off = await sb.from('edit_variants').update({ selected: false }).eq('job_id', jobId).eq('selected', true);
      check(off as never);
      const on = await sb.from('edit_variants').update({ selected: true }).eq('id', variantId).eq('job_id', jobId).select('id');
      const rows = check<Array<{ id: string }>>(on as never);
      if (!rows || rows.length === 0) throw new Error('Вариантът не е намерен.');
    },
    async deleteVariant(id) {
      const res = await sb.from('edit_variants').delete().eq('id', id).select('id');
      check(res as never);
    },
    async requeueVariant(id) {
      const res = await sb.from('edit_variants')
        .update({ status: 'queued', progress: 0, message: null }).eq('id', id).select('*').single();
      return asVariant(check<EditVariant>(res as never));
    },
    async getPreviewUrl(path) {
      const res = await sb.storage.from('previews').createSignedUrl(path, 3600);
      if (res.error || !res.data?.signedUrl) {
        throw new Error(/not found/i.test(res.error?.message ?? '') ? 'Прегледът е изтекъл.' : res.error?.message ?? 'Прегледът не се зарежда.');
      }
      return res.data.signedUrl;
    },
  };
}
