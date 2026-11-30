import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BrandAssets } from '../src/brand';
import { SupabaseStore } from '../src/db';
import { createDefaultVariants } from '../src/jobs';
import { finalFileName, NO_OUTPUT_FOLDER_MSG, processFinal, type RenderDeps } from '../src/render';
import type { DriveUploader, Store, VariantRow } from '../src/types';
import { FakeSupabase } from './fakeSupabase';

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const mk = (tables: Record<string, any[]>) => {
  const sb = new FakeSupabase(tables);
  return { sb, store: new SupabaseStore(sb as any) };
};
const v = (id: string, fs: string | null, req: string | null, extra: Record<string, unknown> = {}) => ({
  id, status: 'ready', final_status: fs, final_requested_at: req, created_at: '2026-01-01', updated_at: '2026-01-01', ...extra,
});

describe('final claim (atomic, oldest first)', () => {
  it('claims the oldest queued final, only once, and marks it rendering', async () => {
    const { sb, store } = mk({ edit_variants: [v('b', 'queued', '2026-01-02'), v('a', 'queued', '2026-01-01'), v('c', 'ready', '2025-01-01'), v('d', null, null)] });
    const first = await store.claimNextFinal();
    expect(first?.id).toBe('a');
    const row = sb.tables.edit_variants.find((r) => r.id === 'a')!;
    expect(row).toMatchObject({ final_status: 'rendering', final_progress: 1 });
    expect((await store.claimNextFinal())?.id).toBe('b');
    expect(await store.claimNextFinal()).toBeNull();
  });

  it('a final that someone else claimed meanwhile is not returned', async () => {
    const { sb, store } = mk({ edit_variants: [v('a', 'queued', '2026-01-01')] });
    // another runner flips the row between our select and our update
    const realFrom = sb.from.bind(sb);
    let raced = false;
    (sb as any).from = (t: string) => {
      const q = realFrom(t);
      const upd = (q as any).update.bind(q);
      (q as any).update = (p: any) => {
        if (!raced && p.final_status === 'rendering') { raced = true; sb.tables.edit_variants[0].final_status = 'rendering'; }
        return upd(p);
      };
      return q;
    };
    expect(await store.claimNextFinal()).toBeNull();
  });

  it('does not touch the preview status or a preview claim', async () => {
    const { store } = mk({ edit_variants: [v('a', 'queued', '2026-01-01', { status: 'queued' })] });
    const f = await store.claimNextFinal();
    expect(f?.status).toBe('queued');
    expect((await store.claimNext())?.id).toBe('a');
  });

  it('ready and error write the contract columns', async () => {
    const { sb, store } = mk({ edit_variants: [v('a', 'rendering', '2026-01-01')] });
    await store.finalProgress('a', 42, 'Кодиране.');
    expect(sb.tables.edit_variants[0]).toMatchObject({ final_progress: 42, final_message: 'Кодиране.' });
    await store.markFinalReady('a', { drive_file_id: 'F', drive_url: 'https://x', size_bytes: 123 });
    expect(sb.tables.edit_variants[0]).toMatchObject({ final_status: 'ready', final_progress: 100, final_message: null, final_drive_file_id: 'F', final_drive_url: 'https://x', final_size_bytes: 123 });
    expect(typeof sb.tables.edit_variants[0].final_finished_at).toBe('string');
    await store.markFinalError('a', 'грешка');
    expect(sb.tables.edit_variants[0]).toMatchObject({ final_status: 'error', final_message: 'грешка' });
  });

  it('re-queues finals stuck in rendering for over 2 h', async () => {
    const { sb, store } = mk({ edit_variants: [v('old', 'rendering', '2026-01-01', { updated_at: hoursAgo(3) }), v('fresh', 'rendering', '2026-01-01', { updated_at: hoursAgo(1) })] });
    expect(await store.requeueStaleFinal(2)).toBe(1);
    expect(sb.tables.edit_variants.find((r) => r.id === 'old')).toMatchObject({ final_status: 'queued', final_progress: 0 });
    expect(sb.tables.edit_variants.find((r) => r.id === 'fresh')!.final_status).toBe('rendering');
  });

  it('timeline is saved on the row', async () => {
    const { sb, store } = mk({ edit_variants: [v('a', null, null)] });
    await store.saveTimeline('a', { version: 1 } as any);
    expect(sb.tables.edit_variants[0].timeline).toEqual({ version: 1 });
  });
});

describe('processFinal', () => {
  const row = (extra: Partial<VariantRow> = {}) => ({ id: 'a', job_id: 'j', name: 'Основен', caption_style: 'A', items: [{ line_idx: 0, take_id: 1, clip_id: 1, in_s: 1, out_s: 2 }], final_status: 'rendering', ...extra }) as unknown as VariantRow;
  const spyStore = () => {
    const calls: string[] = [];
    const store = {
      finalProgress: async () => {},
      markFinalError: async (_id: string, m: string) => { calls.push(`error:${m}`); },
      markFinalReady: async () => { calls.push('ready'); },
      loadJobData: async () => { calls.push('load'); throw new Error('must not be reached'); },
    } as unknown as Store;
    return { store, calls };
  };
  const deps = (store: Store, o: Partial<RenderDeps> = {}): RenderDeps => ({
    store, storage: {} as any, fonts: { ensure: async () => {} }, cache: {} as any, tools: {} as any, brand: {} as any, workDir: '/tmp/none', log: () => {}, ...o,
  });

  it('without DRIVE_OUTPUT_FOLDER_ID it fails at once with the Bulgarian message and does no work', async () => {
    const { store, calls } = spyStore();
    const up: DriveUploader = { upload: async () => { throw new Error('no'); } };
    for (const folder of [undefined, null, '', '   ']) {
      calls.length = 0;
      expect(await processFinal(deps(store, { uploader: up, outputFolderId: folder }), row())).toBe(false);
      expect(calls).toEqual([`error:${NO_OUTPUT_FOLDER_MSG}`]);
    }
  });

  it('an empty variant fails with a message, not a crash', async () => {
    const { store, calls } = spyStore();
    const up: DriveUploader = { upload: async () => ({ id: 'x', webViewLink: null, size: 1 }) };
    expect(await processFinal(deps(store, { uploader: up, outputFolderId: 'F' }), row({ items: [] })), 'empty').toBe(false);
    expect(calls).toEqual(['error:Вариантът е празен.']);
  });

  it('an unexpected error becomes a generic Bulgarian message', async () => {
    const { store, calls } = spyStore();
    const up: DriveUploader = { upload: async () => ({ id: 'x', webViewLink: null, size: 1 }) };
    const d = deps(store, { uploader: up, outputFolderId: 'F', fonts: { ensure: async () => { throw new Error('boom'); } } });
    expect(await processFinal(d, row())).toBe(false);
    expect(calls).toEqual(['error:Рендерирането не успя. Опитай пак.']);
  });
});

describe('finalFileName', () => {
  it('YYYY-MM-DD title variant.mp4 with the date in Sofia time', () => {
    expect(finalFileName('Реклама камера', 'Основен', new Date('2026-11-30T10:00:00Z'))).toBe('2026-11-30 Реклама камера Основен.mp4');
    // 23:30 UTC is already the next day in Sofia
    expect(finalFileName('A', 'B', new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01 A B.mp4');
  });
  it('slashes and control characters are replaced, spaces collapsed, length capped', () => {
    expect(finalFileName('a/b\\c\nd', '  Кратък  ', new Date('2026-01-05T12:00:00Z'))).toBe('2026-01-05 a-b-c-d Кратък.mp4');
    expect(finalFileName('x'.repeat(500), 'v', new Date()).length).toBeLessThanOrEqual(204);
  });
});

describe('brand assets', () => {
  const rows = [
    { id: '1', kind: 'lut' as const, name: 'snimai-warm', storage_path: 'luts/warm.cube', is_default: true },
    { id: '2', kind: 'lut' as const, name: 'cool', storage_path: 'luts/cool.cube', is_default: false },
    { id: '3', kind: 'sfx' as const, name: 'whoosh', storage_path: 'sfx/whoosh.wav', is_default: false },
  ];
  const setup = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brand-'));
    const downloads: string[] = [];
    const brand = new BrandAssets(
      { brandAssets: async () => rows },
      { download: async (p, dest) => { downloads.push(p); await writeFile(dest, 'x'); } },
      dir,
    );
    return { dir, downloads, brand };
  };

  it('knows the names and the default LUT', async () => {
    const { dir, brand } = await setup();
    expect(await brand.load()).toEqual({ sfxNames: ['whoosh'], lutNames: ['snimai-warm', 'cool'], defaultLut: 'snimai-warm' });
    await rm(dir, { recursive: true, force: true });
  });

  it('downloads each LUT or sfx once per run, with a .cube extension for LUTs', async () => {
    const { dir, downloads, brand } = await setup();
    const a = await brand.lutFile('SNIMAI-warm');
    const b = await brand.lutFile('snimai-warm');
    expect(a).toBe(b);
    expect(a!.endsWith('.cube')).toBe(true);
    const s1 = await brand.sfxFiles(['whoosh', 'missing']);
    await brand.sfxFiles(['whoosh']);
    expect([...s1.keys()]).toEqual(['whoosh']);
    expect(downloads).toEqual(['luts/warm.cube', 'sfx/whoosh.wav']);
    await rm(dir, { recursive: true, force: true });
  });

  it('an unknown LUT or a missing table means no grade, not an error', async () => {
    const { dir, brand } = await setup();
    expect(await brand.lutFile('nope')).toBeNull();
    expect(await brand.lutFile(null)).toBeNull();
    const broken = new BrandAssets({ brandAssets: async () => { throw new Error('no table'); } }, { download: async () => {} }, dir);
    expect(await broken.load()).toEqual({ sfxNames: [], lutNames: [], defaultLut: null });
    await rm(dir, { recursive: true, force: true });
  });
});

describe('default variants with CTA and timeline', () => {
  const take = (id: number, line: number, score: number, len = 9) => ({
    id, job_id: 'j1', line_idx: line, clip_id: 1, start_s: 1, end_s: 1 + len, text: `t${line}`, score, rank: 1, chosen: true,
  });
  const script = 'А: едно\nА: две\nА: три [CTA]\nА: четири\nА: пет';

  it('short keeps the CTA line and the variants are stored with a timeline', async () => {
    const { sb, store } = mk({
      edit_jobs: [{ id: 'j1', title: 't', status: 'done', script, script_lines: ['едно', 'две', 'три', 'четири', 'пет'], caption_style: 'A', created_at: '2026-01-01' }],
      edit_takes: [take(1, 0, 0.9), take(2, 1, 0.8), take(3, 2, 0.01), take(4, 3, 0.7), take(5, 4, 0.6)],
      edit_clips: [{ id: 1, job_id: 'j1', drive_file_id: 'f', name: 'a.mp4', duration_s: 60, fps: 30, width: 1080, height: 1920, start_tc: null, has_audio: true, sort_order: 0 }],
      edit_segments: [],
      edit_variants: [] as any[],
    });
    const r = await createDefaultVariants(store);
    expect(r.jobs).toBe(1);
    const rows = sb.tables.edit_variants;
    const short = rows.find((x) => x.kind === 'short')!;
    expect(short.items.map((i: any) => i.line_idx)).toContain(2);
    const hook = rows.find((x) => x.kind === 'hook')!;
    expect(hook.items[hook.items.length - 1].line_idx).toBe(2);
    expect(rows.every((x) => x.timeline?.version === 1 && x.timeline.video.length === x.items.length)).toBe(true);
  });
});
