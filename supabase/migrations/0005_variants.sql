-- snimai.pro Social Hub v4 (stage 1): edit variants with rendered 540p previews.
-- CONTRACT, owned by the architect. Run once in the Supabase SQL Editor after 0004.

create table public.edit_variants (
  id                  uuid primary key default gen_random_uuid(),
  job_id              uuid not null references public.edit_jobs(id) on delete cascade,
  kind                text not null check (kind in ('main', 'short', 'hook', 'alt', 'custom')),
  name                text not null,                    -- shown in the Hub, e.g. "Основен"
  caption_style       text not null default 'A' check (caption_style in ('A', 'B')),
  -- Timeline in order: [{"line_idx":0,"take_id":12,"clip_id":3,"in_s":1.23,"out_s":4.56}]
  -- in_s/out_s are clip times of the take (before handles); the renderer adds handles like the FCPXML export.
  items               jsonb not null default '[]',
  duration_s          numeric(8,3),
  status              text not null default 'queued'
                      check (status in ('queued', 'rendering', 'ready', 'error')),
  progress            int not null default 0 check (progress between 0 and 100),
  message             text,
  preview_path        text,                             -- object path in the 'previews' bucket
  preview_expires_at  timestamptz,                      -- renderer deletes the object after this
  selected            boolean not null default false,   -- the team's pick for this job
  created_by          text default (auth.jwt() ->> 'email'),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index edit_variants_job_idx on public.edit_variants (job_id, created_at);
create index edit_variants_status_idx on public.edit_variants (status, created_at);
create unique index edit_variants_one_selected on public.edit_variants (job_id) where selected;

create trigger edit_variants_touch before update on public.edit_variants
  for each row execute function public.touch_updated_at();

alter table public.edit_variants enable row level security;
create policy team_all on public.edit_variants for all to authenticated
  using (public.is_team()) with check (public.is_team());
grant select, insert, update, delete on public.edit_variants to authenticated;

-- Private bucket for preview MP4s: team can read (signed URLs); only the renderer (service role) writes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('previews', 'previews', false, 52428800, array['video/mp4'])
on conflict (id) do nothing;

create policy previews_team_read on storage.objects for select to authenticated
  using (bucket_id = 'previews' and public.is_team());
