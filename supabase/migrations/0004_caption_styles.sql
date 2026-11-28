-- snimai.pro Social Hub v3.1: styled captions. CONTRACT, owned by the architect.
-- Run once in the Supabase SQL Editor after 0003.

-- Caption style per montage job: 'A' = dialogue (Helvetica Neue Heavy, 2 lines, shadow),
-- 'B' = vlog (Helvetica Neue Medium Italic, short, animated). Style parameters live in web code.
alter table public.edit_jobs
  add column caption_style text not null default 'A' check (caption_style in ('A', 'B'));

-- Licensed brand fonts (Helvetica Neue) must not live in the public repo.
-- Team members upload them once to this private bucket; the web app loads them with signed URLs.
insert into storage.buckets (id, name, public)
values ('brand-fonts', 'brand-fonts', false)
on conflict (id) do nothing;

create policy brand_fonts_team_read on storage.objects for select to authenticated
  using (bucket_id = 'brand-fonts' and public.is_team());
create policy brand_fonts_team_write on storage.objects for insert to authenticated
  with check (bucket_id = 'brand-fonts' and public.is_team());
create policy brand_fonts_team_update on storage.objects for update to authenticated
  using (bucket_id = 'brand-fonts' and public.is_team()) with check (bucket_id = 'brand-fonts' and public.is_team());
create policy brand_fonts_team_delete on storage.objects for delete to authenticated
  using (bucket_id = 'brand-fonts' and public.is_team());
