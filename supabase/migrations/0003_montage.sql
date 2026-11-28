-- snimai.pro Social Hub v3: "Монтажна работилница" (rough cut from script for DaVinci).
-- CONTRACT, owned by the architect. Run once in the Supabase SQL Editor after 0002.
--
-- Flow: the web app inserts an edit_jobs row (status 'queued') pointing at a Google Drive folder
-- with raw clips. The GitHub Actions worker (service role) claims it, transcribes every clip,
-- writes clips, segments and take candidates, and marks it 'done'. The web app lets the team
-- pick takes and generates the FCPXML timeline and SRT subtitles in the browser.

create table public.edit_jobs (
  id               uuid primary key default gen_random_uuid(),
  plan_id          uuid references public.planned_posts(id) on delete set null,
  title            text not null,
  drive_folder_id  text not null,                 -- Google Drive folder id (parsed from the link)
  script           text,                          -- null or empty = no-script mode (transcripts + markers only)
  script_lines     jsonb not null default '[]',   -- worker writes the split lines: ["line 1", "line 2", ...]
  language         text not null default 'bg',
  timeline_fps     numeric(6,3),                  -- null = worker picks the most common clip fps
  status           text not null default 'queued'
                   check (status in ('queued', 'processing', 'done', 'error')),
  progress         int not null default 0 check (progress between 0 and 100),
  message          text,                          -- human readable status or error (never transcript text)
  created_by       text default (auth.jwt() ->> 'email'),
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  finished_at      timestamptz
);
create index edit_jobs_status_idx on public.edit_jobs (status, created_at);

create table public.edit_clips (
  id             bigint generated always as identity primary key,
  job_id         uuid not null references public.edit_jobs(id) on delete cascade,
  drive_file_id  text not null,
  name           text not null,                   -- original file name, used by DaVinci relink
  duration_s     numeric(10,3) not null,
  fps            numeric(6,3),                    -- avg frame rate from ffprobe
  width          int,
  height         int,
  start_tc       text,                            -- source timecode if present, e.g. 01:00:00:00
  has_audio      boolean not null default true,
  sort_order     int not null default 0,          -- by recording time, then name
  unique (job_id, drive_file_id)
);

-- Transcript segments per clip (sentence-like chunks from Whisper).
create table public.edit_segments (
  id         bigint generated always as identity primary key,
  job_id     uuid not null references public.edit_jobs(id) on delete cascade,
  clip_id    bigint not null references public.edit_clips(id) on delete cascade,
  idx        int not null,
  start_s    numeric(10,3) not null,
  end_s      numeric(10,3) not null,
  text       text not null,
  words      jsonb not null default '[]',         -- [{"w":"дума","s":1.23,"e":1.51,"p":0.98}]
  unique (clip_id, idx)
);

-- Candidate takes for each script line. rank 1 = worker's pick; chosen = the take used in the timeline.
create table public.edit_takes (
  id            bigint generated always as identity primary key,
  job_id        uuid not null references public.edit_jobs(id) on delete cascade,
  line_idx      int not null,                     -- index into edit_jobs.script_lines
  clip_id       bigint not null references public.edit_clips(id) on delete cascade,
  start_s       numeric(10,3) not null,           -- first word start in the clip
  end_s         numeric(10,3) not null,           -- last word end in the clip
  text          text not null,                    -- what was actually said
  similarity    numeric(5,4) not null,            -- 0..1 vs the script line
  fillers       int not null default 0,           -- ъъ, ами, значи...
  restarts      int not null default 0,           -- repeated/abandoned starts inside the take
  words_per_sec numeric(5,2),
  score         numeric(6,4) not null,            -- 0..1 overall
  rank          int not null,                     -- 1 = best for this line
  chosen        boolean not null default false
);
create index edit_takes_job_line_idx on public.edit_takes (job_id, line_idx, rank);
create unique index edit_takes_one_chosen on public.edit_takes (job_id, line_idx) where chosen;

-- ---------- Security: team members have full access; the worker uses the service role ----------
alter table public.edit_jobs     enable row level security;
alter table public.edit_clips    enable row level security;
alter table public.edit_segments enable row level security;
alter table public.edit_takes    enable row level security;

create policy team_all on public.edit_jobs     for all to authenticated using (public.is_team()) with check (public.is_team());
create policy team_all on public.edit_clips    for all to authenticated using (public.is_team()) with check (public.is_team());
create policy team_all on public.edit_segments for all to authenticated using (public.is_team()) with check (public.is_team());
create policy team_all on public.edit_takes    for all to authenticated using (public.is_team()) with check (public.is_team());

grant select, insert, update, delete on public.edit_jobs, public.edit_clips, public.edit_segments, public.edit_takes to authenticated;
