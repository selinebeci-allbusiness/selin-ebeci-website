create table if not exists public.book_waitlist (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  source text,
  created_at timestamptz not null default now()
);
create unique index if not exists book_waitlist_email_key on public.book_waitlist (lower(email));
alter table public.book_waitlist enable row level security;
-- Only admins can read the list; sign-ups come in through the book-waitlist function (service role).
drop policy if exists "admins read book waitlist" on public.book_waitlist;
create policy "admins read book waitlist" on public.book_waitlist for select to authenticated using (public.is_admin());
