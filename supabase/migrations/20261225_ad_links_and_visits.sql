-- Ads tab (app.selinebeci.com): UTM links and what people did after arriving from them.
create table public.ad_links (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  code text not null check (code ~ '^[a-z0-9][a-z0-9-]{0,79}$'),   -- utm_content, and the ad's name in Meta
  goal text not null check (goal in ('guide','session')),
  source text not null default 'meta',
  medium text not null default 'paid_social',
  campaign text not null,
  image text,
  spend_cents integer check (spend_cents >= 0),
  created_at timestamptz not null default now(),
  unique (code)
);
create table public.ad_visits (
  id bigint generated always as identity primary key,
  visit_id uuid not null,                 -- random, made in the browser for each arrival; says nothing about who it is
  kind text not null check (kind in ('visit','guide','booking')),
  code text not null default '', source text not null default '', medium text not null default '',
  campaign text not null default '', term text not null default '', path text not null default '',
  booking_id uuid references public.bookings(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index ad_visits_once on public.ad_visits (visit_id, kind) where kind <> 'booking';
create unique index ad_visits_booking_once on public.ad_visits (booking_id) where booking_id is not null;
create index ad_visits_code on public.ad_visits (code, created_at);
alter table public.ad_links enable row level security;
alter table public.ad_visits enable row level security;
create policy admin_all_ad_links on public.ad_links for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy admin_read_ad_visits on public.ad_visits for select to authenticated using ((select public.is_admin()));
revoke all on public.ad_links, public.ad_visits from anon;

-- One row per ad (utm_content). Row level security applies, so only admins get anything back.
create function public.ad_results(p_from timestamptz default null)
returns table (code text, source text, campaign text, visits bigint, guides bigint, bookings bigint, canceled bigint, attended bigint, last_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select v.code, max(v.source), max(v.campaign),
    count(*) filter (where v.kind = 'visit'),
    count(*) filter (where v.kind = 'guide'),
    count(*) filter (where v.kind = 'booking' and b.status is distinct from 'canceled'),
    count(*) filter (where v.kind = 'booking' and b.status = 'canceled'),
    count(*) filter (where v.kind = 'booking' and b.status = 'completed'),
    max(v.created_at)
  from public.ad_visits v left join public.bookings b on b.id = v.booking_id
  where p_from is null or v.created_at >= p_from
  group by v.code
$$;
revoke all on function public.ad_results(timestamptz) from public, anon;
grant execute on function public.ad_results(timestamptz) to authenticated;

insert into public.ad_links (code, name, goal, campaign, image) values
  ('fg1-break-through-your-ceiling','Break Through Your Ceiling','guide','free-guide','fg1.jpg'),
  ('fg2-overcome-self-sabotage','Overcome Self-Sabotage','guide','free-guide','fg2.jpg'),
  ('fg3-break-through-limits','Break Through Limits','guide','free-guide','fg3.jpg'),
  ('fg4-reach-your-next-level','Reach Your Next Level (red)','guide','free-guide','fg4.jpg'),
  ('fg5-shift-identity-expand-success','Shift Identity. Expand Success.','guide','free-guide','fg5.jpg'),
  ('fg6-success-beyond-willpower','Success Beyond Willpower','guide','free-guide','fg6.jpg'),
  ('fg7-the-ceiling-is-your-subconscious','The Ceiling Is Your Subconscious','guide','free-guide','fg7.jpg'),
  ('ss1-3-biggest-mistakes','3 biggest mistakes (video)','session','strategy-session',null);
