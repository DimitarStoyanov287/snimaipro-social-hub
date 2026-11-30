-- snimai.pro Social Hub v5 (phase 0+1): finished Reels without DaVinci.
-- CONTRACT, owned by the architect. Run once in the Supabase SQL Editor after 0005.

-- Parsed script (tags, speakers, emphasis) written by the web when the job is created.
-- When script_doc is present the worker uses its spoken lines instead of splitting the raw script.
alter table public.edit_jobs add column script_doc jsonb;

-- The edit decision list a variant renders from (preview and final use the same timeline).
alter table public.edit_variants
  add column timeline          jsonb,
  add column final_status      text check (final_status in ('queued', 'rendering', 'ready', 'error')),
  add column final_progress    int not null default 0 check (final_progress between 0 and 100),
  add column final_message     text,
  add column final_drive_file_id text,
  add column final_drive_url   text,
  add column final_size_bytes  bigint,
  add column final_requested_at timestamptz,
  add column final_finished_at  timestamptz;
create index edit_variants_final_idx on public.edit_variants (final_status, final_requested_at);

-- Team brand assets: LUTs (.cube) now; sound effects and music (phase 2) with a licence log.
create table public.brand_assets (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('lut', 'sfx', 'music')),
  name          text not null,                 -- what scripts refer to, e.g. "whoosh", "snimai-warm"
  storage_path  text not null unique,          -- object path in bucket 'brand-assets'
  is_default    boolean not null default false,-- default LUT / default track
  duration_s    numeric(8,3),
  bpm           numeric(6,2),
  license       text,                          -- e.g. "Pixabay Content License", "CC0"
  source_url    text,
  notes         text,
  created_by    text default (auth.jwt() ->> 'email'),
  created_at    timestamptz not null default now(),
  unique (kind, name)
);
create unique index brand_assets_one_default on public.brand_assets (kind) where is_default;

alter table public.brand_assets enable row level security;
create policy team_all on public.brand_assets for all to authenticated
  using (public.is_team()) with check (public.is_team());
grant select, insert, update, delete on public.brand_assets to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('brand-assets', 'brand-assets', false, 52428800)
on conflict (id) do nothing;

create policy brand_assets_team_read on storage.objects for select to authenticated
  using (bucket_id = 'brand-assets' and public.is_team());
create policy brand_assets_team_write on storage.objects for insert to authenticated
  with check (bucket_id = 'brand-assets' and public.is_team());
create policy brand_assets_team_update on storage.objects for update to authenticated
  using (bucket_id = 'brand-assets' and public.is_team()) with check (bucket_id = 'brand-assets' and public.is_team());
create policy brand_assets_team_delete on storage.objects for delete to authenticated
  using (bucket_id = 'brand-assets' and public.is_team());
