import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const mig = (n: string) => readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${n}`, import.meta.url)), 'utf8');

const SUPABASE_STUB = `
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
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
const J = '00000000-0000-0000-0000-0000000000a1';

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  await db.exec(mig('0001_init.sql'));
  await db.exec(mig('0002_planner_results.sql'));
  await db.exec(mig('0003_montage.sql'));
  await db.exec(`insert into allowed_users (email) values ('${TEAM}')`);
});

afterAll(async () => {
  await db.close();
});

const clip = async (job: string, file: string) =>
  (await db.query<any>(`insert into edit_clips (job_id, drive_file_id, name, duration_s) values ('${job}', '${file}', '${file}.mov', 12.5) returning id`)).rows[0].id as number;

const take = (job: string, clipId: number, line: number, rank: number, chosen = false) =>
  db.exec(`insert into edit_takes (job_id, line_idx, clip_id, start_s, end_s, text, similarity, score, rank, chosen)
           values ('${job}', ${line}, ${clipId}, 1, 3, 'x', 0.9, 0.8, ${rank}, ${chosen})`);

describe('0003_montage.sql', () => {
  it('edit_jobs defaults', async () => {
    await as(TEAM, `insert into edit_jobs (id, title, drive_folder_id) values ('${J}', 'Reel 1', 'folder123')`);
    const { rows } = await db.query<any>(`select * from edit_jobs where id = '${J}'`);
    expect(rows[0]).toMatchObject({
      status: 'queued', progress: 0, language: 'bg', script: null, script_lines: [], timeline_fps: null,
      message: null, created_by: TEAM, plan_id: null, started_at: null, finished_at: null,
    });
    expect(rows[0].created_at).toBeInstanceOf(Date);
  });

  it('job check constraints and not nulls', async () => {
    await expect(db.exec(`insert into edit_jobs (title, drive_folder_id, status) values ('t', 'f', 'running')`)).rejects.toThrow(/check/i);
    for (const p of [-1, 101]) {
      await expect(db.exec(`insert into edit_jobs (title, drive_folder_id, progress) values ('t', 'f', ${p})`)).rejects.toThrow(/check/i);
    }
    await expect(db.exec(`insert into edit_jobs (title, drive_folder_id) values (null, 'f')`)).rejects.toThrow(/null value/i);
    await expect(db.exec(`insert into edit_jobs (title) values ('t')`)).rejects.toThrow(/null value/i);
    for (const s of ['queued', 'processing', 'done', 'error']) {
      await db.exec(`insert into edit_jobs (title, drive_folder_id, status, progress) values ('chk', 'f', '${s}', 100)`);
    }
    await db.exec(`delete from edit_jobs where title = 'chk'`);
  });

  it('claim: update with status filter only wins once', async () => {
    const first = await db.query<any>(`update edit_jobs set status = 'processing', progress = 5 where id = '${J}' and status = 'queued' returning id`);
    const second = await db.query<any>(`update edit_jobs set status = 'processing', progress = 5 where id = '${J}' and status = 'queued' returning id`);
    expect(first.rows).toHaveLength(1);
    expect(second.rows).toHaveLength(0);
  });

  it('plan_id is set null when the plan is deleted', async () => {
    await db.exec(`insert into planned_posts (id, title) values ('00000000-0000-0000-0000-0000000000b1', 'plan')`);
    await db.exec(`insert into edit_jobs (id, plan_id, title, drive_folder_id) values ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000b1', 'p', 'f')`);
    await db.exec(`delete from planned_posts where id = '00000000-0000-0000-0000-0000000000b1'`);
    const { rows } = await db.query<any>(`select plan_id from edit_jobs where id = '00000000-0000-0000-0000-0000000000a2'`);
    expect(rows[0].plan_id).toBeNull();
    await db.exec(`delete from edit_jobs where id = '00000000-0000-0000-0000-0000000000a2'`);
  });

  it('clips defaults, unique per job and drive file', async () => {
    const id = await clip(J, 'f1');
    const { rows } = await db.query<any>(`select has_audio, sort_order, fps, start_tc from edit_clips where id = ${id}`);
    expect(rows[0]).toMatchObject({ has_audio: true, sort_order: 0, fps: null, start_tc: null });
    await expect(clip(J, 'f1')).rejects.toThrow(/unique|duplicate/i);
    await expect(db.exec(`insert into edit_clips (job_id, drive_file_id, name) values ('${J}', 'x', 'x')`)).rejects.toThrow(/null value/i);
    await expect(db.exec(`insert into edit_clips (job_id, drive_file_id, name, duration_s) values ('${J}', 'y', 'y', 1)`.replace(J, '00000000-0000-0000-0000-00000000dead'))).rejects.toThrow(/foreign key/i);
  });

  it('segments: words default, unique (clip_id, idx)', async () => {
    const cid = (await db.query<any>(`select id from edit_clips where drive_file_id = 'f1'`)).rows[0].id;
    await db.exec(`insert into edit_segments (job_id, clip_id, idx, start_s, end_s, text) values ('${J}', ${cid}, 0, 0, 2, 'здравейте')`);
    const { rows } = await db.query<any>(`select words from edit_segments where clip_id = ${cid}`);
    expect(rows[0].words).toEqual([]);
    await expect(db.exec(`insert into edit_segments (job_id, clip_id, idx, start_s, end_s, text) values ('${J}', ${cid}, 0, 2, 3, 'x')`)).rejects.toThrow(/unique|duplicate/i);
    await db.exec(`insert into edit_segments (job_id, clip_id, idx, start_s, end_s, text, words) values ('${J}', ${cid}, 1, 2, 3, 'дума', '[{"w":"дума","s":2.1,"e":2.5,"p":0.98}]')`);
    const w = await db.query<any>(`select words->0->>'w' as w from edit_segments where clip_id = ${cid} and idx = 1`);
    expect(w.rows[0].w).toBe('дума');
  });

  it('takes defaults and a single chosen take per line', async () => {
    const cid = (await db.query<any>(`select id from edit_clips where drive_file_id = 'f1'`)).rows[0].id;
    await take(J, cid, 0, 1, true);
    await take(J, cid, 0, 2, false);
    await take(J, cid, 1, 1, true); // other line may have its own chosen
    const { rows } = await db.query<any>(`select fillers, restarts, words_per_sec, chosen from edit_takes where line_idx = 0 and rank = 2`);
    expect(rows[0]).toMatchObject({ fillers: 0, restarts: 0, words_per_sec: null, chosen: false });
    await expect(take(J, cid, 0, 3, true)).rejects.toThrow(/unique|duplicate/i);
    await db.exec(`update edit_takes set chosen = false where line_idx = 0 and rank = 1`);
    await db.exec(`update edit_takes set chosen = true where line_idx = 0 and rank = 2`);
    const ch = await db.query<any>(`select rank from edit_takes where line_idx = 0 and chosen`);
    expect(ch.rows).toEqual([{ rank: 2 }]);
  });

  it('chosen is unique per job, not global', async () => {
    const other = '00000000-0000-0000-0000-0000000000a3';
    await db.exec(`insert into edit_jobs (id, title, drive_folder_id) values ('${other}', 'other', 'f')`);
    const cid = await clip(other, 'g1');
    await take(other, cid, 0, 1, true);
    await db.exec(`delete from edit_jobs where id = '${other}'`);
  });

  it('numeric precision of take columns', async () => {
    const cid = (await db.query<any>(`select id from edit_clips where drive_file_id = 'f1'`)).rows[0].id;
    await db.exec(`insert into edit_takes (job_id, line_idx, clip_id, start_s, end_s, text, similarity, score, rank, words_per_sec)
                   values ('${J}', 9, ${cid}, 0, 1, 't', 1.0000, 0.9999, 1, 999.99)`);
    await expect(db.exec(`insert into edit_takes (job_id, line_idx, clip_id, start_s, end_s, text, similarity, score, rank)
                          values ('${J}', 9, ${cid}, 0, 1, 't', 10, 0.5, 2)`)).rejects.toThrow(/numeric|overflow/i);
  });

  it('deleting a job cascades clips, segments and takes', async () => {
    const count = async (t: string) => Number((await db.query<any>(`select count(*)::int c from ${t} where job_id = '${J}'`)).rows[0].c);
    expect(await count('edit_clips')).toBeGreaterThan(0);
    expect(await count('edit_segments')).toBeGreaterThan(0);
    expect(await count('edit_takes')).toBeGreaterThan(0);
    await db.exec(`delete from edit_jobs where id = '${J}'`);
    for (const t of ['edit_clips', 'edit_segments', 'edit_takes']) expect(await count(t)).toBe(0);
  });

  it('deleting a clip cascades its segments and takes only', async () => {
    const j = '00000000-0000-0000-0000-0000000000a4';
    await db.exec(`insert into edit_jobs (id, title, drive_folder_id) values ('${j}', 'c', 'f')`);
    const c1 = await clip(j, 'a');
    const c2 = await clip(j, 'b');
    await take(j, c1, 0, 1, true);
    await take(j, c2, 0, 2, false);
    await db.exec(`delete from edit_clips where id = ${c1}`);
    const { rows } = await db.query<any>(`select clip_id from edit_takes where job_id = '${j}'`);
    expect(rows).toEqual([{ clip_id: c2 }]);
    await db.exec(`delete from edit_jobs where id = '${j}'`);
  });

  it('RLS: allow-listed user has full access to all four tables', async () => {
    const j = '00000000-0000-0000-0000-0000000000a5';
    await as(TEAM, `insert into edit_jobs (id, title, drive_folder_id) values ('${j}', 'rls', 'f')`);
    const { rows: c } = await as(TEAM, `insert into edit_clips (job_id, drive_file_id, name, duration_s) values ('${j}', 'r', 'r.mov', 1) returning id`);
    await as(TEAM, `insert into edit_segments (job_id, clip_id, idx, start_s, end_s, text) values ('${j}', ${c[0].id}, 0, 0, 1, 't')`);
    await as(TEAM, `insert into edit_takes (job_id, line_idx, clip_id, start_s, end_s, text, similarity, score, rank, chosen) values ('${j}', 0, ${c[0].id}, 0, 1, 't', 1, 1, 1, true)`);
    for (const t of ['edit_jobs', 'edit_clips', 'edit_segments', 'edit_takes']) {
      expect((await as(TEAM, `select 1 from ${t}`)).rows.length).toBeGreaterThan(0);
    }
    await as(TEAM, `update edit_takes set chosen = false where job_id = '${j}'`);
    expect((await db.query<any>(`select chosen from edit_takes where job_id = '${j}'`)).rows[0].chosen).toBe(false);
    await as(TEAM, `delete from edit_jobs where id = '${j}'`);
    expect((await db.query<any>(`select 1 from edit_clips where job_id = '${j}'`)).rows).toHaveLength(0);
  });

  it('RLS: a user outside allowed_users sees nothing and cannot write', async () => {
    const j = '00000000-0000-0000-0000-0000000000a6';
    await db.exec(`insert into edit_jobs (id, title, drive_folder_id) values ('${j}', 'secret', 'f')`);
    const cid = await clip(j, 's');
    await take(j, cid, 0, 1, true);
    await db.exec(`insert into edit_segments (job_id, clip_id, idx, start_s, end_s, text) values ('${j}', ${cid}, 0, 0, 1, 't')`);
    for (const t of ['edit_jobs', 'edit_clips', 'edit_segments', 'edit_takes']) {
      expect((await as(STRANGER, `select 1 from ${t}`)).rows).toHaveLength(0);
    }
    await expect(as(STRANGER, `insert into edit_jobs (title, drive_folder_id) values ('x', 'f')`)).rejects.toThrow(/row-level security/i);
    await expect(as(STRANGER, `insert into edit_takes (job_id, line_idx, clip_id, start_s, end_s, text, similarity, score, rank) values ('${j}', 5, ${cid}, 0, 1, 't', 1, 1, 2)`)).rejects.toThrow(/row-level security/i);
    expect((await as(STRANGER, `update edit_jobs set title = 'hacked' where id = '${j}' returning id`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `delete from edit_jobs where id = '${j}' returning id`)).rows).toHaveLength(0);
    expect((await db.query<any>(`select title from edit_jobs where id = '${j}'`)).rows[0].title).toBe('secret');
    await db.exec(`delete from edit_jobs where id = '${j}'`);
  });
});
