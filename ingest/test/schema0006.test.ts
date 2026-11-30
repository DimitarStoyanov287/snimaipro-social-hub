import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const mig = (n: string) => readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${n}`, import.meta.url)), 'utf8');

// pglite has no Supabase: stub auth, roles and the storage tables the migration touches.
const SUPABASE_STUB = `
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
  create schema storage;
  create table storage.buckets (
    id text primary key, name text not null, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant usage on schema storage to authenticated;
  grant select, insert, update, delete on storage.objects to authenticated;
`;

let db: PGlite;

const as = async (email: string, sql: string) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claims', '{"email":"${email}"}', false);`);
  try {
    return await db.query<any>(sql);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
  }
};
const TEAM = 'team@example.com';
const STRANGER = 'stranger@example.com';
const J = '00000000-0000-0000-0000-0000000000c1';

const asset = (kind: string, name: string, path: string, extra = '') =>
  db.query<any>(`insert into brand_assets (kind, name, storage_path${extra ? ', ' + extra.split('|')[0] : ''}) values ('${kind}', '${name}', '${path}'${extra ? ', ' + extra.split('|')[1] : ''}) returning *`);
const variant = (extra = '') =>
  db.query<any>(`insert into edit_variants (job_id, kind, name${extra ? ', ' + extra.split('|')[0] : ''}) values ('${J}', 'main', 'Основен'${extra ? ', ' + extra.split('|')[1] : ''}) returning *`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const f of ['0001_init.sql', '0002_planner_results.sql', '0003_montage.sql', '0004_caption_styles.sql', '0005_variants.sql', '0006_final_render.sql']) {
    await db.exec(mig(f));
  }
  await db.exec(`insert into allowed_users (email) values ('${TEAM}')`);
  await db.exec(`insert into edit_jobs (id, title, drive_folder_id) values ('${J}', 'Job', 'f')`);
});

afterAll(async () => {
  await db.close();
});

describe('0006_final_render.sql: edit_jobs / edit_variants', () => {
  it('script_doc is nullable jsonb and keeps the parsed script', async () => {
    expect((await db.query<any>(`select script_doc from edit_jobs where id = '${J}'`)).rows[0].script_doc).toBeNull();
    const doc = { meta: { zoom: 'авто' }, lines: [{ idx: 0, scene: 1, text: 'Здравей' }], boundaries: [], warnings: [] };
    await db.exec(`update edit_jobs set script_doc = '${JSON.stringify(doc)}' where id = '${J}'`);
    expect((await db.query<any>(`select script_doc from edit_jobs where id = '${J}'`)).rows[0].script_doc).toEqual(doc);
    await db.exec(`update edit_jobs set script_doc = null where id = '${J}'`);
  });

  it('new variant columns and defaults', async () => {
    const { rows } = await variant();
    expect(rows[0]).toMatchObject({
      timeline: null, final_status: null, final_progress: 0, final_message: null, final_drive_file_id: null,
      final_drive_url: null, final_size_bytes: null, final_requested_at: null, final_finished_at: null,
    });
    // 0005 columns are untouched
    expect(rows[0]).toMatchObject({ status: 'queued', progress: 0, items: [], selected: false });
    await db.exec(`delete from edit_variants`);
  });

  it('timeline jsonb and final fields round trip (bigint size)', async () => {
    const tl = { version: 1, fps: 30, width: 1080, height: 1920, durationMs: 28400, video: [], overlays: [], audio: { sfx: [] }, grade: { lut: 'snimai-warm' } };
    const { rows } = await variant(`timeline, final_status, final_progress, final_size_bytes, final_drive_file_id, final_drive_url, final_requested_at|'${JSON.stringify(tl)}', 'ready', 100, 123456789012, 'abc', 'https://drive.example/abc', now()`);
    expect(rows[0].timeline).toEqual(tl);
    expect(rows[0].final_status).toBe('ready');
    expect(Number(rows[0].final_size_bytes)).toBe(123456789012);
    await db.exec(`delete from edit_variants`);
  });

  it('final_status accepts null and the four values, rejects others', async () => {
    for (const s of ['queued', 'rendering', 'ready', 'error']) await variant(`final_status|'${s}'`);
    await variant();
    await expect(variant(`final_status|'done'`)).rejects.toThrow(/check/i);
    await expect(variant(`final_status|''`)).rejects.toThrow(/check/i);
    await db.exec(`delete from edit_variants`);
  });

  it('final_progress is 0..100', async () => {
    await variant(`final_progress|0`);
    await variant(`final_progress|100`);
    for (const p of [-1, 101]) await expect(variant(`final_progress|${p}`)).rejects.toThrow(/check/i);
    await db.exec(`delete from edit_variants`);
  });

  it('final queue claim: update with a status filter only wins once, index exists', async () => {
    const { rows } = await variant(`final_status, final_requested_at|'queued', now()`);
    const q = `update edit_variants set final_status = 'rendering' where id = '${rows[0].id}' and final_status = 'queued' returning id`;
    expect((await db.query<any>(q)).rows).toHaveLength(1);
    expect((await db.query<any>(q)).rows).toHaveLength(0);
    const idx = await db.query<any>(`select indexdef from pg_indexes where indexname = 'edit_variants_final_idx'`);
    expect(idx.rows[0].indexdef).toMatch(/final_status, final_requested_at/);
    await db.exec(`delete from edit_variants`);
  });
});

describe('0006_final_render.sql: brand_assets', () => {
  it('defaults', async () => {
    const { rows } = await asset('lut', 'snimai-warm', 'luts/warm.cube');
    expect(rows[0]).toMatchObject({
      kind: 'lut', name: 'snimai-warm', storage_path: 'luts/warm.cube', is_default: false,
      duration_s: null, bpm: null, license: null, source_url: null, notes: null, created_by: null,
    });
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0].created_at).toBeInstanceOf(Date);
    await db.exec(`delete from brand_assets`);
  });

  it('created_by defaults to the JWT email', async () => {
    const r = await as(TEAM, `insert into brand_assets (kind, name, storage_path) values ('sfx', 'whoosh', 'sfx/whoosh.wav') returning created_by`);
    expect(r.rows[0].created_by).toBe(TEAM);
    await db.exec(`delete from brand_assets`);
  });

  it('kind check', async () => {
    for (const k of ['lut', 'sfx', 'music']) await asset(k, 'n', `${k}/n`);
    await expect(asset('font', 'n', 'font/n')).rejects.toThrow(/check/i);
    await db.exec(`delete from brand_assets`);
  });

  it('unique (kind, name) and unique storage_path; same name in another kind is fine', async () => {
    await asset('sfx', 'whoosh', 'sfx/whoosh.wav');
    await expect(asset('sfx', 'whoosh', 'sfx/other.wav')).rejects.toThrow(/unique|duplicate/i);
    await expect(asset('music', 'x', 'sfx/whoosh.wav')).rejects.toThrow(/unique|duplicate/i);
    await asset('music', 'whoosh', 'music/whoosh.mp3');
    await db.exec(`delete from brand_assets`);
  });

  it('numeric fields and not null', async () => {
    const { rows } = await asset('music', 'beat', 'music/beat.mp3', `duration_s, bpm, license, source_url, notes|12.345, 120.5, 'CC0', 'https://x.test', 'n'`);
    expect(rows[0]).toMatchObject({ duration_s: '12.345', bpm: '120.50', license: 'CC0' });
    await expect(db.exec(`insert into brand_assets (kind, storage_path) values ('lut', 'p')`)).rejects.toThrow(/null value/i);
    await expect(db.exec(`insert into brand_assets (kind, name) values ('lut', 'n')`)).rejects.toThrow(/null value/i);
    await db.exec(`delete from brand_assets`);
  });

  it('at most one default per kind', async () => {
    await asset('lut', 'a', 'lut/a.cube', `is_default|true`);
    await asset('lut', 'b', 'lut/b.cube', `is_default|false`);
    await asset('lut', 'c', 'lut/c.cube');
    await expect(asset('lut', 'd', 'lut/d.cube', `is_default|true`)).rejects.toThrow(/unique|duplicate/i);
    await asset('music', 'm', 'music/m.mp3', `is_default|true`);
    await asset('sfx', 's', 'sfx/s.wav', `is_default|true`);
    await expect(db.exec(`update brand_assets set is_default = true where name = 'b'`)).rejects.toThrow(/unique|duplicate/i);
    await db.exec(`update brand_assets set is_default = false where name = 'a'`);
    await db.exec(`update brand_assets set is_default = true where name = 'b'`);
    await db.exec(`delete from brand_assets`);
  });

  it('RLS: team can do everything, others see and change nothing', async () => {
    const ins = await as(TEAM, `insert into brand_assets (kind, name, storage_path) values ('lut', 'a', 'lut/a.cube') returning id`);
    const id = ins.rows[0].id;
    expect((await as(TEAM, `select * from brand_assets`)).rows).toHaveLength(1);
    expect((await as(TEAM, `update brand_assets set notes = 'ok' where id = '${id}' returning id`)).rows).toHaveLength(1);

    expect((await as(STRANGER, `select * from brand_assets`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `update brand_assets set notes = 'x' where id = '${id}' returning id`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `delete from brand_assets where id = '${id}' returning id`)).rows).toHaveLength(0);
    await expect(as(STRANGER, `insert into brand_assets (kind, name, storage_path) values ('lut', 'z', 'lut/z.cube')`)).rejects.toThrow(/row-level security/i);

    expect((await db.query<any>(`select notes from brand_assets where id = '${id}'`)).rows[0].notes).toBe('ok');
    expect((await as(TEAM, `delete from brand_assets where id = '${id}' returning id`)).rows).toHaveLength(1);
  });

  it('brand-assets bucket: private, 50 MB, team-only read and write', async () => {
    const { rows } = await db.query<any>(`select * from storage.buckets where id = 'brand-assets'`);
    expect(rows[0]).toMatchObject({ name: 'brand-assets', public: false });
    expect(Number(rows[0].file_size_limit)).toBe(52428800);
    await db.exec(`insert into storage.objects (bucket_id, name) values ('brand-assets', 'lut/a.cube'), ('other', 'x')`);
    expect((await as(TEAM, `select name from storage.objects`)).rows.map((r: any) => r.name)).toEqual(['lut/a.cube']);
    expect((await as(STRANGER, `select name from storage.objects`)).rows).toHaveLength(0);

    await as(TEAM, `insert into storage.objects (bucket_id, name) values ('brand-assets', 'lut/b.cube') returning id`);
    expect((await as(TEAM, `update storage.objects set name = 'lut/c.cube' where name = 'lut/b.cube' returning id`)).rows).toHaveLength(1);
    expect((await as(TEAM, `delete from storage.objects where name = 'lut/c.cube' returning id`)).rows).toHaveLength(1);

    await expect(as(STRANGER, `insert into storage.objects (bucket_id, name) values ('brand-assets', 'evil.cube')`)).rejects.toThrow(/row-level security/i);
    expect((await as(STRANGER, `update storage.objects set name = 'x' where name = 'lut/a.cube' returning id`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `delete from storage.objects where name = 'lut/a.cube' returning id`)).rows).toHaveLength(0);
    // the team policies are scoped to this bucket
    await expect(as(TEAM, `insert into storage.objects (bucket_id, name) values ('other', 'y')`)).rejects.toThrow(/row-level security/i);
  });
});
