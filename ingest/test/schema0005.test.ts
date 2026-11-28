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
  grant select on storage.objects to authenticated;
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
const J = '00000000-0000-0000-0000-0000000000b1';
const J2 = '00000000-0000-0000-0000-0000000000b2';

const variant = (job: string, extra = '') =>
  db.query<any>(`insert into edit_variants (job_id, kind, name${extra ? ', ' + extra.split('|')[0] : ''}) values ('${job}', 'main', 'Основен'${extra ? ', ' + extra.split('|')[1] : ''}) returning *`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const f of ['0001_init.sql', '0002_planner_results.sql', '0003_montage.sql', '0004_caption_styles.sql', '0005_variants.sql']) {
    await db.exec(mig(f));
  }
  await db.exec(`insert into allowed_users (email) values ('${TEAM}')`);
  await db.exec(`insert into edit_jobs (id, title, drive_folder_id) values ('${J}', 'Job 1', 'f'), ('${J2}', 'Job 2', 'f')`);
});

afterAll(async () => {
  await db.close();
});

describe('0005_variants.sql', () => {
  it('defaults', async () => {
    const { rows } = await variant(J);
    expect(rows[0]).toMatchObject({
      kind: 'main', name: 'Основен', caption_style: 'A', items: [], duration_s: null, status: 'queued', progress: 0,
      message: null, preview_path: null, preview_expires_at: null, selected: false, created_by: null,
    });
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0].created_at).toBeInstanceOf(Date);
    await db.exec(`delete from edit_variants`);
  });

  it('created_by defaults to the JWT email', async () => {
    const r = await as(TEAM, `insert into edit_variants (job_id, kind, name) values ('${J}', 'custom', 'x') returning created_by`);
    expect(r.rows[0].created_by).toBe(TEAM);
    await db.exec(`delete from edit_variants`);
  });

  it('check constraints', async () => {
    await expect(db.exec(`insert into edit_variants (job_id, kind, name) values ('${J}', 'bogus', 'x')`)).rejects.toThrow(/check/i);
    await expect(variant(J, `caption_style|'C'`)).rejects.toThrow(/check/i);
    await expect(variant(J, `status|'done'`)).rejects.toThrow(/check/i);
    for (const p of [-1, 101]) await expect(variant(J, `progress|${p}`)).rejects.toThrow(/check/i);
    await expect(db.exec(`insert into edit_variants (job_id, kind) values ('${J}', 'main')`)).rejects.toThrow(/null value/i);
    await expect(db.exec(`insert into edit_variants (kind, name) values ('main', 'x')`)).rejects.toThrow(/null value/i);
    await expect(db.exec(`insert into edit_variants (job_id, kind, name) values ('00000000-0000-0000-0000-00000000dead', 'main', 'x')`)).rejects.toThrow(/foreign key/i);
    await db.exec(`delete from edit_variants`);
  });

  it('all four statuses and kinds are accepted', async () => {
    for (const k of ['main', 'short', 'hook', 'alt', 'custom']) await db.exec(`insert into edit_variants (job_id, kind, name) values ('${J}', '${k}', 'n')`);
    for (const s of ['queued', 'rendering', 'ready', 'error']) await db.exec(`insert into edit_variants (job_id, kind, name, status) values ('${J}', 'main', 'n', '${s}')`);
    const { rows } = await db.query<any>(`select count(*)::int as n from edit_variants`);
    expect(rows[0].n).toBe(9);
    await db.exec(`delete from edit_variants`);
  });

  it('items jsonb keeps the timeline', async () => {
    const items = [{ line_idx: 0, take_id: 12, clip_id: 3, in_s: 1.23, out_s: 4.56 }];
    const { rows } = await variant(J, `items|'${JSON.stringify(items)}'`);
    expect(rows[0].items).toEqual(items);
    await db.exec(`delete from edit_variants`);
  });

  it('claim: update with a status filter only wins once', async () => {
    const { rows } = await variant(J);
    const id = rows[0].id;
    const a = await db.query<any>(`update edit_variants set status = 'rendering', progress = 1 where id = '${id}' and status = 'queued' returning id`);
    const b = await db.query<any>(`update edit_variants set status = 'rendering', progress = 1 where id = '${id}' and status = 'queued' returning id`);
    expect(a.rows).toHaveLength(1);
    expect(b.rows).toHaveLength(0);
    await db.exec(`delete from edit_variants`);
  });

  it('only one selected variant per job, but one per job is fine', async () => {
    await variant(J, `selected|true`);
    await variant(J, `selected|false`);
    await variant(J, `selected|false`);
    await expect(variant(J, `selected|true`)).rejects.toThrow(/unique|duplicate/i);
    await variant(J2, `selected|true`);
    const first = await db.query<any>(`select id from edit_variants where job_id = '${J}' and selected`);
    await db.exec(`update edit_variants set selected = false where id = '${first.rows[0].id}'`);
    const other = await db.query<any>(`select id from edit_variants where job_id = '${J}' and not selected limit 1`);
    await db.exec(`update edit_variants set selected = true where id = '${other.rows[0].id}'`);
    await db.exec(`delete from edit_variants`);
  });

  it('cascades when the job is deleted', async () => {
    const tmp = '00000000-0000-0000-0000-0000000000b9';
    await db.exec(`insert into edit_jobs (id, title, drive_folder_id) values ('${tmp}', 'tmp', 'f')`);
    await variant(tmp);
    await variant(tmp);
    await db.exec(`delete from edit_jobs where id = '${tmp}'`);
    const { rows } = await db.query<any>(`select count(*)::int as n from edit_variants where job_id = '${tmp}'`);
    expect(rows[0].n).toBe(0);
  });

  it('updated_at is touched on update, not on insert of other rows', async () => {
    const { rows } = await variant(J);
    const before = new Date(rows[0].updated_at).getTime();
    await new Promise((r) => setTimeout(r, 15));
    const up = await db.query<any>(`update edit_variants set progress = 50 where id = '${rows[0].id}' returning updated_at, created_at`);
    expect(new Date(up.rows[0].updated_at).getTime()).toBeGreaterThan(before);
    expect(up.rows[0].created_at.getTime()).toBe(rows[0].created_at.getTime());
    await db.exec(`delete from edit_variants`);
  });

  it('RLS: team can do everything, others see and change nothing', async () => {
    const ins = await as(TEAM, `insert into edit_variants (job_id, kind, name) values ('${J}', 'main', 'a') returning id`);
    const id = ins.rows[0].id;
    expect((await as(TEAM, `select * from edit_variants`)).rows).toHaveLength(1);
    expect((await as(TEAM, `update edit_variants set name = 'b' where id = '${id}' returning id`)).rows).toHaveLength(1);

    expect((await as(STRANGER, `select * from edit_variants`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `update edit_variants set name = 'x' where id = '${id}' returning id`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `delete from edit_variants where id = '${id}' returning id`)).rows).toHaveLength(0);
    await expect(as(STRANGER, `insert into edit_variants (job_id, kind, name) values ('${J}', 'main', 'z')`)).rejects.toThrow(/row-level security/i);

    expect((await db.query<any>(`select name from edit_variants where id = '${id}'`)).rows[0].name).toBe('b');
    expect((await as(TEAM, `delete from edit_variants where id = '${id}' returning id`)).rows).toHaveLength(1);
  });

  it('previews bucket: private, mp4 only, 50 MB, team read policy', async () => {
    const { rows } = await db.query<any>(`select * from storage.buckets where id = 'previews'`);
    expect(rows[0]).toMatchObject({ name: 'previews', public: false, allowed_mime_types: ['video/mp4'] });
    expect(Number(rows[0].file_size_limit)).toBe(52428800);
    await db.exec(`insert into storage.objects (bucket_id, name) values ('previews', 'j/v.mp4'), ('other', 'x')`);
    expect((await as(TEAM, `select name from storage.objects`)).rows.map((r: any) => r.name)).toEqual(['j/v.mp4']);
    expect((await as(STRANGER, `select name from storage.objects`)).rows).toHaveLength(0);
    await expect(as(TEAM, `insert into storage.objects (bucket_id, name) values ('previews', 'w.mp4')`)).rejects.toThrow();
  });
});
