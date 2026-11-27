-- snimai.pro Social Hub v2: content planner + manual post results (CONTRACT, owned by the architect).
-- Run once in the Supabase SQL Editor after 0001_init.sql.

-- ---------- Manual results per post ----------
-- One row per entry: "this week this post brought 2 rentals and 5 DMs".
create table public.post_results (
  id          bigint generated always as identity primary key,
  post_id     text not null references public.posts(id) on delete cascade,
  entry_date  date not null default (now() at time zone 'Europe/Sofia')::date,
  rentals     int  not null default 0 check (rentals   >= 0),
  inquiries   int  not null default 0 check (inquiries >= 0),  -- DMs, calls, questions
  signups     int  not null default 0 check (signups   >= 0),  -- new users / crew profiles
  note        text,
  created_by  text default (auth.jwt() ->> 'email'),
  created_at  timestamptz not null default now()
);
create index post_results_post_idx on public.post_results (post_id);

create view public.post_results_totals with (security_invoker = true) as
select
  post_id,
  sum(rentals)::int   as rentals,
  sum(inquiries)::int as inquiries,
  sum(signups)::int   as signups,
  count(*)::int       as entries,
  max(entry_date)     as last_entry
from public.post_results
group by post_id;

-- Latest stats + manual results in one row per post (main source for lists and rankings).
create view public.post_overview with (security_invoker = true) as
select
  pl.*,
  coalesce(t.rentals, 0)   as rentals,
  coalesce(t.inquiries, 0) as inquiries,
  coalesce(t.signups, 0)   as signups
from public.post_latest pl
left join public.post_results_totals t on t.post_id = pl.id;

-- ---------- Content planner ----------
create table public.planned_posts (
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  format          text not null default 'REELS'
                  check (format in ('REELS', 'CAROUSEL', 'IMAGE', 'STORY')),
  status          text not null default 'idea'
                  check (status in ('idea', 'draft', 'ready', 'scheduled', 'published', 'cancelled')),
  planned_for     timestamptz,            -- null = idea without a date (backlog)
  topic           text,                   -- same values as posts.topic
  hook_type       text,                   -- same values as posts.hook_type
  hook            text,                   -- the actual opening line
  caption         text,
  script          text,                   -- Reel script / carousel slides / story frames
  notes           text,
  owner           text,                   -- email of the person responsible
  linked_post_id  text references public.posts(id) on delete set null,
  created_by      text default (auth.jwt() ->> 'email'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index planned_posts_planned_for_idx on public.planned_posts (planned_for);
create unique index planned_posts_linked_post_uidx on public.planned_posts (linked_post_id) where linked_post_id is not null;

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger planned_posts_touch before update on public.planned_posts
  for each row execute function public.touch_updated_at();

-- ---------- Security: team members (allowed_users) have full access to both tables ----------
alter table public.post_results  enable row level security;
alter table public.planned_posts enable row level security;

create policy team_all on public.post_results  for all to authenticated
  using (public.is_team()) with check (public.is_team());
create policy team_all on public.planned_posts for all to authenticated
  using (public.is_team()) with check (public.is_team());

grant select, insert, update, delete on public.post_results  to authenticated;
grant select, insert, update, delete on public.planned_posts to authenticated;
grant select on public.post_results_totals, public.post_overview to authenticated;
