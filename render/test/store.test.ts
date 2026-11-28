import { describe, expect, it } from 'vitest';
import { SupabaseStore } from '../src/db';
import { createDefaultVariants, housekeeping } from '../src/jobs';
import type { PreviewStorage } from '../src/types';
import { FakeSupabase } from './fakeSupabase';

const take = (id: number, line: number, score = 0.8, len = 4) => ({
  id, job_id: 'j1', line_idx: line, clip_id: 1, start_s: 1, end_s: 1 + len, text: `t${line}`, score, rank: 1, chosen: true,
});
const mk = (tables: Record<string, any[]>) => {
  const sb = new FakeSupabase(tables);
  return { sb, store: new SupabaseStore(sb as any) };
};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe('default variants', () => {
  const base = () => ({
    edit_jobs: [
      { id: 'j1', title: 't', status: 'done', script: 'a\nb\nc', script_lines: ['a', 'b', 'c'], caption_style: 'B', timeline_fps: null, created_at: '2026-01-01' },
      { id: 'j2', title: 't', status: 'done', script: null, script_lines: [], caption_style: 'A', created_at: '2026-01-02' },
      { id: 'j3', title: 't', status: 'processing', script: 'x', script_lines: ['x'], caption_style: 'A', created_at: '2026-01-03' },
    ],
    edit_takes: [take(1, 0), take(2, 1), take(3, 2)],
    edit_variants: [] as any[],
  });

  it('creates them once per job, with the job caption style, only for done jobs with a script', async () => {
    const { sb, store } = mk(base());
    const first = await createDefaultVariants(store);
    expect(first).toEqual({ jobs: 1, variants: 2 }); // main + hook (3 lines, under 30 s: no short)
    const rows = sb.tables.edit_variants;
    expect(rows.map((r) => r.kind)).toEqual(['main', 'hook']);
    expect(rows.every((r) => r.job_id === 'j1' && r.caption_style === 'B' && r.status === 'queued')).toBe(true);
    const second = await createDefaultVariants(store);
    expect(second).toEqual({ jobs: 0, variants: 0 });
    expect(sb.tables.edit_variants).toHaveLength(2);
  });

  it('does not create anything for a job whose variants were already made, even if a custom one exists', async () => {
    const t = base();
    t.edit_variants.push({ id: 'v', job_id: 'j1', kind: 'custom', status: 'ready' });
    const { sb, store } = mk(t);
    expect(await createDefaultVariants(store)).toEqual({ jobs: 0, variants: 0 });
    expect(sb.tables.edit_variants).toHaveLength(1);
  });

  it('insertVariantsIfNone refuses when a variant appeared meanwhile', async () => {
    const { sb, store } = mk(base());
    sb.tables.edit_variants.push({ id: 'x', job_id: 'j1' });
    expect(await store.insertVariantsIfNone('j1', 'A', [{ name: 'n', kind: 'main', items: [], duration_s: 1 }])).toBe(false);
  });

  it('job without takes gets nothing', async () => {
    const t = base();
    t.edit_takes = [];
    const { sb, store } = mk(t);
    expect(await createDefaultVariants(store)).toEqual({ jobs: 0, variants: 0 });
    expect(sb.tables.edit_variants).toHaveLength(0);
  });
});

describe('claim and stale', () => {
  const v = (id: string, status: string, created: string, updated = created) => ({ id, status, created_at: created, updated_at: updated, preview_path: null });

  it('claims the oldest queued variant and only once', async () => {
    const { sb, store } = mk({ edit_variants: [v('b', 'queued', '2026-01-02'), v('a', 'queued', '2026-01-01'), v('c', 'ready', '2025-01-01')] });
    const first = await store.claimNext();
    expect(first?.id).toBe('a');
    expect(sb.tables.edit_variants.find((r) => r.id === 'a')!.status).toBe('rendering');
    expect((await store.claimNext())?.id).toBe('b');
    expect(await store.claimNext()).toBeNull();
  });

  it('re-queues variants stuck in rendering for more than 2 h, not fresh ones', async () => {
    const { sb, store } = mk({ edit_variants: [v('old', 'rendering', hoursAgo(5), hoursAgo(3)), v('fresh', 'rendering', hoursAgo(5), hoursAgo(1)), v('q', 'queued', hoursAgo(5))] });
    expect(await store.requeueStale(2)).toBe(1);
    const by = (id: string) => sb.tables.edit_variants.find((r) => r.id === id)!;
    expect(by('old')).toMatchObject({ status: 'queued', progress: 0 });
    expect(by('fresh').status).toBe('rendering');
  });

  it('ready and error updates', async () => {
    const { sb, store } = mk({ edit_variants: [v('a', 'rendering', '2026-01-01')] });
    await store.markReady('a', { preview_path: 'j/a.mp4', preview_expires_at: 'x', duration_s: 12 });
    expect(sb.tables.edit_variants[0]).toMatchObject({ status: 'ready', progress: 100, preview_path: 'j/a.mp4', duration_s: 12 });
    await store.markError('a', 'грешка');
    expect(sb.tables.edit_variants[0]).toMatchObject({ status: 'error', message: 'грешка' });
  });
});

describe('housekeeping', () => {
  it('deletes expired objects, clears their path, and removes orphans', async () => {
    const { sb, store } = mk({
      edit_variants: [
        { id: 'old', job_id: 'j', preview_path: 'j/old.mp4', preview_expires_at: hoursAgo(1) },
        { id: 'live', job_id: 'j', preview_path: 'j/live.mp4', preview_expires_at: new Date(Date.now() + 86400_000).toISOString() },
      ],
    });
    const removed: string[] = [];
    const storage: PreviewStorage = {
      upload: async () => {},
      remove: async (p) => { removed.push(...p); },
      listAll: async () => ['j/old.mp4', 'j/live.mp4', 'j/gone.mp4'],
    };
    const r = await housekeeping(store, storage);
    expect(r.expired).toBe(1);
    expect(removed).toContain('j/old.mp4');
    expect(sb.tables.edit_variants.find((x) => x.id === 'old')!.preview_path).toBeNull();
    expect(removed).toContain('j/gone.mp4');
    expect(removed).not.toContain('j/live.mp4');
  });
});
