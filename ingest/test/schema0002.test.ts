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

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  await db.exec(mig('0001_init.sql'));
  await db.exec(mig('0002_planner_results.sql'));
  await db.exec(`
    insert into posts (id, caption, media_type, product_type, posted_at) values
      ('p1', 'a', 'VIDEO', 'REELS', now() - interval '10 days'),
      ('p2', 'b', 'IMAGE', 'FEED', now() - interval '5 days'),
      ('p3', 'c', 'IMAGE', 'FEED', now() - interval '3 days');
    insert into post_metrics (post_id, captured_on, reach) values ('p1', current_date, 100), ('p2', current_date, 50), ('p3', current_date, 10);
    insert into allowed_users (email) values ('${TEAM}');
  `);
});

afterAll(async () => {
  await db.close();
});

describe('0002_planner_results.sql', () => {
  it('post_results defaults: entry_date in Sofia, zeros, created_by from jwt email', async () => {
    await as(TEAM, `insert into post_results (post_id) values ('p1')`);
    const { rows } = await db.query<any>(
      `select entry_date::text d, (now() at time zone 'Europe/Sofia')::date::text today, rentals, inquiries, signups, note, created_by
         from post_results where post_id = 'p1'`,
    );
    expect(rows[0]).toMatchObject({ rentals: 0, inquiries: 0, signups: 0, note: null, created_by: TEAM });
    expect(rows[0].d).toBe(rows[0].today);
  });

  it('created_by is null without a jwt', async () => {
    await db.exec(`insert into post_results (post_id, rentals) values ('p3', 0)`);
    const { rows } = await db.query<any>(`select created_by from post_results where post_id = 'p3'`);
    expect(rows[0].created_by).toBeNull();
    await db.exec(`delete from post_results where post_id = 'p3'`);
  });

  it('rejects negative counts and unknown posts', async () => {
    for (const col of ['rentals', 'inquiries', 'signups']) {
      await expect(db.exec(`insert into post_results (post_id, ${col}) values ('p1', -1)`)).rejects.toThrow(/check/i);
    }
    await expect(db.exec(`insert into post_results (post_id) values ('nope')`)).rejects.toThrow(/foreign key/i);
  });

  it('post_results_totals sums entries per post', async () => {
    await db.exec(`
      insert into post_results (post_id, rentals, inquiries, signups, entry_date) values
        ('p1', 2, 5, 1, '2026-01-01'), ('p1', 1, 0, 3, '2026-02-01'), ('p2', 0, 4, 0, '2026-01-15');
    `);
    const { rows } = await db.query<any>(`select post_id, rentals, inquiries, signups, entries, last_entry::text from post_results_totals order by post_id`);
    expect(rows).toEqual([
      { post_id: 'p1', rentals: 3, inquiries: 5, signups: 4, entries: 3, last_entry: expect.any(String) },
      { post_id: 'p2', rentals: 0, inquiries: 4, signups: 0, entries: 1, last_entry: '2026-01-15' },
    ]);
  });

  it('post_overview returns zeros without results and sums with results', async () => {
    const { rows } = await db.query<any>(`select id, reach, rentals, inquiries, signups from post_overview order by id`);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ id: 'p1', reach: 100, rentals: 3, inquiries: 5, signups: 4 });
    expect(rows[1]).toMatchObject({ id: 'p2', reach: 50, rentals: 0, inquiries: 4, signups: 0 });
    expect(rows[2]).toMatchObject({ id: 'p3', reach: 10, rentals: 0, inquiries: 0, signups: 0 });
    expect(typeof rows[2].rentals).toBe('number');
  });

  it('deleting a post cascades its results', async () => {
    await db.exec(`insert into posts (id, caption, media_type, posted_at) values ('tmp', '', 'IMAGE', now())`);
    await db.exec(`insert into post_results (post_id, rentals) values ('tmp', 1)`);
    await db.exec(`delete from posts where id = 'tmp'`);
    expect((await db.query<any>(`select 1 from post_results where post_id = 'tmp'`)).rows).toHaveLength(0);
  });

  it('planned_posts defaults and check constraints', async () => {
    await as(TEAM, `insert into planned_posts (title) values ('Idea one')`);
    const { rows } = await db.query<any>(`select id, format, status, planned_for, created_by, linked_post_id from planned_posts where title = 'Idea one'`);
    expect(rows[0]).toMatchObject({ format: 'REELS', status: 'idea', planned_for: null, created_by: TEAM, linked_post_id: null });
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(db.exec(`insert into planned_posts (title, format) values ('x', 'TIKTOK')`)).rejects.toThrow(/check/i);
    await expect(db.exec(`insert into planned_posts (title, status) values ('x', 'live')`)).rejects.toThrow(/check/i);
    await expect(db.exec(`insert into planned_posts (title) values (null)`)).rejects.toThrow(/null value/i);
    for (const f of ['REELS', 'CAROUSEL', 'IMAGE', 'STORY']) await db.exec(`insert into planned_posts (title, format) values ('f', '${f}')`);
    for (const s of ['idea', 'draft', 'ready', 'scheduled', 'published', 'cancelled']) await db.exec(`insert into planned_posts (title, status) values ('s', '${s}')`);
    await db.exec(`delete from planned_posts where title in ('f', 's')`);
  });

  it('updated_at trigger moves forward on update', async () => {
    await db.exec(`update planned_posts set updated_at = now() - interval '1 day', created_at = now() - interval '1 day' where title = 'Idea one'`);
    // a direct set of updated_at is overridden by the trigger, so assert via a plain field update
    await db.exec(`update planned_posts set notes = 'changed' where title = 'Idea one'`);
    const { rows } = await db.query<any>(`select updated_at > created_at + interval '23 hours' as moved from planned_posts where title = 'Idea one'`);
    expect(rows[0].moved).toBe(true);
  });

  it('linked_post_id is unique, but many plans may be unlinked, and set null on post delete', async () => {
    await db.exec(`
      insert into planned_posts (id, title, linked_post_id) values
        ('00000000-0000-0000-0000-000000000001', 'L1', 'p1');
    `);
    await expect(db.exec(`insert into planned_posts (title, linked_post_id) values ('L2', 'p1')`)).rejects.toThrow(/unique|duplicate/i);
    await db.exec(`insert into planned_posts (title) values ('U1'), ('U2')`);
    await db.exec(`insert into posts (id, caption, media_type, posted_at) values ('gone', '', 'IMAGE', now())`);
    await db.exec(`insert into planned_posts (title, linked_post_id) values ('L3', 'gone')`);
    await db.exec(`delete from posts where id = 'gone'`);
    const { rows } = await db.query<any>(`select linked_post_id from planned_posts where title = 'L3'`);
    expect(rows[0].linked_post_id).toBeNull();
    await db.exec(`delete from planned_posts where title in ('L1', 'L3', 'U1', 'U2')`);
  });

  it('RLS: team can insert, update and delete planned_posts and post_results', async () => {
    await as(TEAM, `insert into planned_posts (id, title, status) values ('00000000-0000-0000-0000-0000000000aa', 'Team plan', 'draft')`);
    await as(TEAM, `update planned_posts set status = 'ready' where id = '00000000-0000-0000-0000-0000000000aa'`);
    expect((await as(TEAM, `select status from planned_posts where id = '00000000-0000-0000-0000-0000000000aa'`)).rows[0].status).toBe('ready');
    await as(TEAM, `delete from planned_posts where id = '00000000-0000-0000-0000-0000000000aa'`);
    expect((await as(TEAM, `select 1 from planned_posts where title = 'Team plan'`)).rows).toHaveLength(0);

    await as(TEAM, `insert into post_results (post_id, rentals, note) values ('p3', 2, 'team')`);
    await as(TEAM, `update post_results set rentals = 7 where note = 'team'`);
    expect((await as(TEAM, `select rentals from post_results where note = 'team'`)).rows[0].rentals).toBe(7);
    expect((await as(TEAM, `select rentals from post_overview where id = 'p3'`)).rows[0].rentals).toBe(7);
    await as(TEAM, `delete from post_results where note = 'team'`);
    expect((await db.query<any>(`select 1 from post_results where note = 'team'`)).rows).toHaveLength(0);
  });

  it('RLS: a non-allowed user sees nothing and cannot write', async () => {
    await db.exec(`insert into planned_posts (id, title) values ('00000000-0000-0000-0000-0000000000bb', 'Hidden')`);
    expect((await as(STRANGER, `select * from planned_posts`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `select * from post_results`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `select * from post_results_totals`)).rows).toHaveLength(0);
    expect((await as(STRANGER, `select * from post_overview`)).rows).toHaveLength(0);
    await expect(as(STRANGER, `insert into planned_posts (title) values ('nope')`)).rejects.toThrow(/row-level security/);
    await expect(as(STRANGER, `insert into post_results (post_id) values ('p1')`)).rejects.toThrow(/row-level security/);
    await as(STRANGER, `update planned_posts set title = 'hacked' where id = '00000000-0000-0000-0000-0000000000bb'`);
    await as(STRANGER, `delete from planned_posts where id = '00000000-0000-0000-0000-0000000000bb'`);
    expect((await db.query<any>(`select title from planned_posts where id = '00000000-0000-0000-0000-0000000000bb'`)).rows[0].title).toBe('Hidden');
    await as(STRANGER, `update post_results set rentals = 99`);
    await as(STRANGER, `delete from post_results`);
    expect((await db.query<any>(`select count(*)::int n from post_results`)).rows[0].n).toBe(4);
    expect((await db.query<any>(`select sum(rentals)::int s from post_results`)).rows[0].s).toBe(3);
  });
});
