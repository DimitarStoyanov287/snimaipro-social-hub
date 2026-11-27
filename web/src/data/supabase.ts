import type { SupabaseClient } from '@supabase/supabase-js';
import type {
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
  };
}
