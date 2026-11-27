import { describe, expect, it, vi } from 'vitest';
import { IgClient } from '../src/instagram.js';
import { LINK_WINDOW_MS, matchPlansToPosts, postFormat, type LinkPost } from '../src/link.js';
import { runSync } from '../src/sync.js';
import { FakeDb, apiError, jsonResponse } from './fakeDb.js';

const H = 3_600_000;
const base = Date.parse('2026-11-10T10:00:00Z');
const iso = (offsetH: number) => new Date(base + offsetH * H).toISOString();
const post = (id: string, offsetH: number, product_type = 'REELS', media_type = 'VIDEO'): LinkPost => ({
  id, product_type, media_type, posted_at: iso(offsetH),
});
const plan = (id: string, format: string, offsetH = 0) => ({ id, format, planned_for: iso(offsetH) });

describe('postFormat', () => {
  it('maps Instagram types to planner formats', () => {
    expect(postFormat({ product_type: 'REELS', media_type: 'VIDEO' })).toBe('REELS');
    expect(postFormat({ product_type: 'FEED', media_type: 'CAROUSEL_ALBUM' })).toBe('CAROUSEL');
    expect(postFormat({ product_type: 'FEED', media_type: 'IMAGE' })).toBe('IMAGE');
    expect(postFormat({ product_type: 'FEED', media_type: 'VIDEO' })).toBe('IMAGE');
    expect(postFormat({ product_type: 'STORY', media_type: 'IMAGE' })).toBe('STORY');
    expect(postFormat({ product_type: 'AD', media_type: 'IMAGE' })).toBeNull();
  });
});

describe('matchPlansToPosts', () => {
  it('matches each format only with its own kind', () => {
    const posts = [
      post('r', 0, 'REELS', 'VIDEO'), post('c', 0, 'FEED', 'CAROUSEL_ALBUM'),
      post('i', 0, 'FEED', 'IMAGE'), post('s', 0, 'STORY', 'IMAGE'),
    ];
    const plans = [plan('pr', 'REELS'), plan('pc', 'CAROUSEL', 1), plan('pi', 'IMAGE', 2), plan('ps', 'STORY', 3)];
    expect(matchPlansToPosts(plans, posts)).toEqual([
      { planId: 'pr', postId: 'r' }, { planId: 'pc', postId: 'c' },
      { planId: 'pi', postId: 'i' }, { planId: 'ps', postId: 's' },
    ]);
    expect(matchPlansToPosts([plan('x', 'REELS')], [post('i', 0, 'FEED', 'IMAGE')])).toEqual([]);
  });

  it('includes exactly 36h on both sides and excludes anything beyond', () => {
    expect(LINK_WINDOW_MS).toBe(36 * H);
    expect(matchPlansToPosts([plan('p', 'REELS')], [post('a', 36)])).toHaveLength(1);
    expect(matchPlansToPosts([plan('p', 'REELS')], [post('a', -36)])).toHaveLength(1);
    expect(matchPlansToPosts([plan('p', 'REELS')], [post('a', 36.001)])).toEqual([]);
    expect(matchPlansToPosts([plan('p', 'REELS')], [post('a', -36.001)])).toEqual([]);
  });

  it('picks the closest post in time', () => {
    const posts = [post('far', 20), post('near', -3), post('mid', 10)];
    expect(matchPlansToPosts([plan('p', 'REELS')], posts)).toEqual([{ planId: 'p', postId: 'near' }]);
  });

  it('skips posts already linked to a plan', () => {
    const posts = [post('taken', 1), post('free', 10)];
    expect(matchPlansToPosts([plan('p', 'REELS')], posts, ['taken'])).toEqual([{ planId: 'p', postId: 'free' }]);
    expect(matchPlansToPosts([plan('p', 'REELS')], [post('taken', 1)], ['taken'])).toEqual([]);
  });

  it('never uses one post for two plans, earlier plan goes first', () => {
    const plans = [plan('late', 'REELS', 5), plan('early', 'REELS', 0)];
    const res = matchPlansToPosts(plans, [post('only', 2)]);
    expect(res).toEqual([{ planId: 'early', postId: 'only' }]);
    const two = matchPlansToPosts(plans, [post('a', 2), post('b', 6)]);
    expect(two).toEqual([{ planId: 'early', postId: 'a' }, { planId: 'late', postId: 'b' }]);
  });

  it('breaks exact ties by the earlier post', () => {
    expect(matchPlansToPosts([plan('p', 'REELS')], [post('after', 2), post('before', -2)])).toEqual([
      { planId: 'p', postId: 'before' },
    ]);
  });
});

// ---- integration through runSync ----
const TOKEN = 'IGAAtesttokentesttokentesttokentesttoken123456';
const now = new Date('2026-11-12T10:00:00Z');

const media = [
  { id: 'm1', caption: 'Reel', media_type: 'VIDEO', media_product_type: 'REELS', timestamp: '2026-11-10T10:00:00+0000' },
  { id: 'm2', caption: 'Photo', media_type: 'IMAGE', media_product_type: 'FEED', timestamp: '2026-11-05T10:00:00+0000' },
];

function router() {
  return vi.fn(async (input: any) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, '');
    if (path === 'me') return jsonResponse({ username: 'snimai.pro', followers_count: 1, follows_count: 1, media_count: 2 });
    if (path === 'me/media') return jsonResponse({ data: media });
    const names = (url.searchParams.get('metric') ?? '').split(',');
    if (path.endsWith('/insights') && path !== 'me/insights') {
      return jsonResponse({ data: names.map((name) => ({ name, values: [{ value: 1 }] })) });
    }
    if (path === 'me/insights') {
      if (names[0] === 'follower_count') return jsonResponse({ data: [] });
      return jsonResponse({ data: names.map((name) => ({ name, total_value: { value: 1 } })) });
    }
    return apiError('unknown path ' + path, 100, 404);
  });
}

function run(db: FakeDb, logs: string[] = []) {
  const fetchFn = router();
  return runSync({
    db: db.client(),
    makeClient: async () => new IgClient({ token: TOKEN, fetchFn, sleep: async () => {} }),
    now,
    log: (m) => logs.push(m),
  });
}

const seedPlan = (db: FakeDb, p: Record<string, unknown>) =>
  db.rows('planned_posts').push({ linked_post_id: null, status: 'ready', format: 'REELS', planned_for: '2026-11-10T20:00:00Z', ...p });

describe('runSync auto-link', () => {
  it('links matching ready and scheduled plans and marks them published', async () => {
    const db = new FakeDb();
    seedPlan(db, { id: 'a' });
    seedPlan(db, { id: 'b', status: 'scheduled', format: 'IMAGE', planned_for: '2026-11-06T09:00:00Z' });
    const logs: string[] = [];
    const res = await run(db, logs);
    expect(res.warnings).toEqual([]);
    expect(db.rows('planned_posts').find((p: any) => p.id === 'a')).toMatchObject({ linked_post_id: 'm1', status: 'published' });
    expect(db.rows('planned_posts').find((p: any) => p.id === 'b')).toMatchObject({ linked_post_id: 'm2', status: 'published' });
    expect(logs).toContain('Auto-linked 2 planned posts');
  });

  it('ignores wrong status, already linked, undated, wrong format and out of window plans', async () => {
    const db = new FakeDb();
    seedPlan(db, { id: 'draft', status: 'draft' });
    seedPlan(db, { id: 'undated', planned_for: null });
    seedPlan(db, { id: 'carousel', format: 'CAROUSEL' });
    seedPlan(db, { id: 'far', planned_for: '2026-11-20T10:00:00Z' });
    seedPlan(db, { id: 'has', linked_post_id: 'zzz', status: 'published' });
    const logs: string[] = [];
    await run(db, logs);
    for (const id of ['draft', 'undated', 'carousel', 'far']) {
      expect(db.rows('planned_posts').find((p: any) => p.id === id).linked_post_id).toBeNull();
    }
    expect(logs).toContain('Auto-linked 0 planned posts');
  });

  it('skips a post that another plan already owns and links one post once', async () => {
    const db = new FakeDb();
    seedPlan(db, { id: 'owner', linked_post_id: 'm1', status: 'published' });
    seedPlan(db, { id: 'wants' });
    await run(db);
    expect(db.rows('planned_posts').find((p: any) => p.id === 'wants').linked_post_id).toBeNull();

    const db2 = new FakeDb();
    seedPlan(db2, { id: 'first', planned_for: '2026-11-10T09:00:00Z' });
    seedPlan(db2, { id: 'second', planned_for: '2026-11-10T12:00:00Z' });
    await run(db2);
    const linked = db2.rows('planned_posts').filter((p: any) => p.linked_post_id === 'm1');
    expect(linked.map((p: any) => p.id)).toEqual(['first']);
  });

  it('a failure in auto-link becomes a warning and does not fail the run', async () => {
    const db = new FakeDb();
    db.failTables.add('planned_posts');
    const res = await run(db);
    expect(res.warnings.some((w) => w.startsWith('auto-link failed'))).toBe(true);
    expect(db.rows('ingest_runs')[0]).toMatchObject({ status: 'ok' });
    expect(db.rows('ingest_runs')[0].message).toContain('auto-link failed');
  });
});
