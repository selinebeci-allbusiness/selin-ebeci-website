-- Yoga with Selin at Coorabell Hall: the Bloom Yoga Ballina booking system, ported into the `yoga` schema.
-- Same rules as Bloom (bookings open 7 days ahead, close 5 minutes after start, free cancel 12+ hours ahead,
-- Drop In used before other passes, memberships first), plus the One Class a Week limit.
-- The `yoga` schema is exposed to the API (alter role authenticator set pgrst.db_schemas), and every table has RLS:
-- students only see their own records, the admin (public.is_admin()) sees everything.

-- The old Coorabell booking functions (replaced by this port).
drop function if exists public.coorabell_account, public.coorabell_book, public.coorabell_cancel, public.coorabell_checkout_link,
  public.coorabell_checkout_release, public.coorabell_paid, public.coorabell_reserve, public.coorabell_schedule,
  public.coorabell_student, public.coorabell_sync_membership, public.coorabell_waitlist, yoga.lock_open_seat cascade;

grant usage on schema yoga to anon, authenticated, service_role;
grant select on yoga.class_sessions, yoga.class_styles, yoga.teachers, yoga.locations, yoga.products, yoga.class_series to anon, authenticated;
grant select, insert, update, delete on all tables in schema yoga to authenticated;   -- RLS below decides what each person can do
grant select, insert, update, delete on all tables in schema yoga to service_role;
alter default privileges in schema yoga grant select, insert, update, delete on tables to authenticated, service_role;

-- Settings the website can read (the Stripe publishable key) and the admin can change.
create table if not exists yoga.app_settings (key text primary key, value text not null, updated_at timestamptz not null default now());
alter table yoga.app_settings enable row level security;
grant select on yoga.app_settings to anon, authenticated;

-- RLS: admin everything; public reads the timetable; students read their own.
do $$ declare t text; begin
  foreach t in array array['class_bookings','class_series','class_sessions','class_styles','coupons','email_outbox','locations',
    'memberships','payments','products','student_passes','students','teachers','waitlist_entries','waiver_signatures','waivers',
    'checkout_holds','app_settings'] loop
    execute format('drop policy if exists admin_all_%1$s on yoga.%1$I', t);
    execute format('create policy admin_all_%1$s on yoga.%1$I for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t);
  end loop;
end $$;
create policy public_read_sessions on yoga.class_sessions for select to anon, authenticated using (true);
create policy public_read_series on yoga.class_series for select to anon, authenticated using (is_active);
create policy public_read_styles on yoga.class_styles for select to anon, authenticated using (is_active);
create policy public_read_teachers on yoga.teachers for select to anon, authenticated using (is_active);
create policy public_read_locations on yoga.locations for select to anon, authenticated using (true);
create policy public_read_products on yoga.products for select to anon, authenticated using (is_active);
create policy public_read_stripe_pk on yoga.app_settings for select to anon, authenticated using (key = 'stripe_publishable_key');
create policy students_read_own on yoga.students for select to authenticated using (user_id = (select auth.uid()));
create policy students_read_own_bookings on yoga.class_bookings for select to authenticated
  using (student_id in (select id from yoga.students where user_id = (select auth.uid())));
create policy students_read_own_memberships on yoga.memberships for select to authenticated
  using (student_id in (select id from yoga.students where user_id = (select auth.uid())));
create policy students_read_own_passes on yoga.student_passes for select to authenticated
  using (student_id in (select id from yoga.students where user_id = (select auth.uid())));

-- updated_at
create or replace function yoga.set_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
do $$ declare t text; begin
  foreach t in array array['class_bookings','class_series','class_sessions','class_styles','locations','memberships','payments',
    'products','student_passes','students','teachers','waitlist_entries'] loop
    execute format('create trigger %1$s_updated_at before update on yoga.%1$I for each row execute function yoga.set_updated_at()', t);
  end loop;
end $$;

-- A class can't be overbooked, and a cancelled class can't be booked.
create or replace function yoga.class_bookings_check_capacity() returns trigger language plpgsql set search_path = '' as $$
declare cap integer; taken integer; st text;
begin
  if new.status not in ('booked','attended') then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('booked','attended') and old.session_id = new.session_id then return new; end if;
  select capacity, status into cap, st from yoga.class_sessions where id = new.session_id for update;
  if st <> 'scheduled' then raise exception 'CLASS_CANCELED' using errcode = 'P0001'; end if;
  select count(*) into taken from yoga.class_bookings
   where session_id = new.session_id and status in ('booked','attended') and id <> new.id;
  if taken >= cap then raise exception 'CLASS_FULL' using errcode = 'P0001'; end if;
  return new;
end $$;
create trigger class_bookings_check_capacity before insert or update on yoga.class_bookings
  for each row execute function yoga.class_bookings_check_capacity();

-- Spots left per class, for the timetable.
create or replace function yoga.class_spots(p_from timestamptz, p_to timestamptz)
returns table(session_id uuid, capacity integer, booked integer, spots_left integer)
language sql stable security definer set search_path = '' as $$
  select s.id, s.capacity, count(b.id)::int, greatest(s.capacity - count(b.id), 0)::int
    from yoga.class_sessions s
    left join yoga.class_bookings b on b.session_id = s.id and b.status in ('booked','attended')
   where s.status = 'scheduled' and s.starts_at >= p_from and s.starts_at < p_to
   group by s.id, s.capacity;
$$;

-- Plans a student can choose (one-per-student offers they already had are left out).
create or replace function yoga.bookable_products()
returns table(slug text, name text, description text, kind text, price_cents integer, credits integer, billing_interval text,
              one_per_student boolean, applies_to text[], valid_days integer, sort_order integer)
language sql stable security definer set search_path = '' as $$
  with me as (select s.id from yoga.students s where s.user_id = auth.uid() limit 1)
  select p.slug, p.name, p.description, p.kind, p.price_cents, p.credits, p.billing_interval, p.one_per_student,
         p.applies_to, p.valid_days, p.sort_order
    from yoga.products p
   where p.is_active and p.is_public
     and not (p.one_per_student and exists (select 1 from yoga.student_passes sp where sp.product_id = p.id and sp.student_id = (select id from me)))
   order by p.sort_order;
$$;

-- One Class a Week: a weekly membership whose product has credits = classes per week (Monday to Sunday, Ballina time).
create or replace function yoga.weekly_classes_used(p_membership uuid, p_at timestamptz)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::int from yoga.class_bookings b join yoga.class_sessions c on c.id = b.session_id
   where b.membership_id = p_membership and b.status in ('booked','attended','late_cancel','no_show')
     and date_trunc('week', c.starts_at at time zone 'Australia/Sydney') = date_trunc('week', p_at at time zone 'Australia/Sydney');
$$;

-- Book with what the logged-in student already has: a membership first, then a pass (Drop In first).
create or replace function yoga.book_class_with_my_package(p_session_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare sid uuid; s record; ent record; bid uuid;
begin
  select id into sid from yoga.students where user_id = auth.uid() and auth.uid() is not null;
  if sid is null then raise exception 'NOT_LOGGED_IN' using errcode = 'P0001'; end if;
  select id, kind, status, starts_at into s from yoga.class_sessions where id = p_session_id;
  if not found or s.kind <> 'class' or s.status <> 'scheduled' or s.starts_at + interval '5 minutes' <= now() then
    raise exception 'CLASS_UNAVAILABLE' using errcode = 'P0001';
  end if;
  if (s.starts_at at time zone 'Australia/Sydney')::date > (now() at time zone 'Australia/Sydney')::date + 6 then
    raise exception 'TOO_FAR_AHEAD' using errcode = 'P0001';
  end if;
  if exists (select 1 from yoga.class_bookings where student_id = sid and session_id = p_session_id and status in ('booked','attended')) then
    raise exception 'ALREADY_BOOKED' using errcode = 'P0001';
  end if;

  -- Memberships: Unlimited before One Class a Week; a weekly plan only while that week's class is free.
  for ent in select m.id, p.credits from yoga.memberships m join yoga.products p on p.id = m.product_id
              where m.student_id = sid and m.status = 'active' and p.kind = 'membership' and s.kind = any(p.applies_to)
              order by (p.credits is null) desc, m.started_at loop
    if ent.credits is null or yoga.weekly_classes_used(ent.id, s.starts_at) < ent.credits then
      insert into yoga.class_bookings (session_id, student_id, status, paid_with, membership_id, source)
      values (p_session_id, sid, 'booked', 'membership', ent.id, 'web') returning id into bid;
      return json_build_object('booking_id', bid, 'used', 'membership');
    end if;
  end loop;

  select sp.id, sp.credits_total into ent from yoga.student_passes sp join yoga.products p on p.id = sp.product_id
   where sp.student_id = sid and sp.status = 'active' and s.kind = any(p.applies_to) and p.kind in ('drop_in', 'class_pass')
     and (sp.credits_total is null and s.starts_at >= sp.starts_at and s.starts_at < sp.expires_at
          or sp.credits_total is not null and sp.credits_used < sp.credits_total and (sp.expires_at is null or sp.expires_at > s.starts_at))
   order by (sp.credits_total is null) desc, (p.kind = 'drop_in') desc, sp.expires_at nulls last, sp.starts_at limit 1 for update of sp;
  if not found then
    if exists (select 1 from yoga.memberships m join yoga.products p on p.id = m.product_id
                where m.student_id = sid and m.status = 'active' and p.kind = 'membership' and p.credits is not null) then
      raise exception 'WEEKLY_PLAN_USED' using errcode = 'P0001';
    end if;
    raise exception 'NO_PACKAGE' using errcode = 'P0001';
  end if;
  insert into yoga.class_bookings (session_id, student_id, status, paid_with, student_pass_id, source)
  values (p_session_id, sid, 'booked', 'pass', ent.id, 'web') returning id into bid;
  if ent.credits_total is not null then
    update yoga.student_passes set credits_used = credits_used + 1,
      status = case when credits_used + 1 >= credits_total then 'used_up' else status end where id = ent.id;
  end if;
  return json_build_object('booking_id', bid, 'used', 'pass');
end $$;

-- Cancel: 12+ hours ahead is free (the class goes back to the pass); later is a late cancel.
create or replace function yoga.cancel_booking(p_session_id uuid, p_confirm_late boolean default false) returns json
language plpgsql security definer set search_path = '' as $$
declare sid uuid; b record; late boolean;
begin
  select id into sid from yoga.students where user_id = auth.uid() and auth.uid() is not null;
  if sid is null then raise exception 'NOT_LOGGED_IN' using errcode = 'P0001'; end if;
  select bk.id, bk.paid_with, bk.student_pass_id, cs.starts_at into b
    from yoga.class_bookings bk join yoga.class_sessions cs on cs.id = bk.session_id
   where bk.student_id = sid and bk.session_id = p_session_id and bk.status = 'booked' for update of bk;
  if not found then raise exception 'NOT_BOOKED' using errcode = 'P0001'; end if;
  if b.starts_at <= now() then raise exception 'CLASS_STARTED' using errcode = 'P0001'; end if;
  late := b.starts_at - now() < interval '12 hours';
  if late and not p_confirm_late then raise exception 'LATE_CANCEL_CONFIRM' using errcode = 'P0001'; end if;
  update yoga.class_bookings set status = case when late then 'late_cancel' else 'canceled' end, canceled_at = now() where id = b.id;
  if not late and b.student_pass_id is not null then
    update yoga.student_passes set credits_used = greatest(credits_used - 1, 0), status = 'active'
     where id = b.student_pass_id and status in ('active', 'used_up') and credits_total is not null;
  end if;
  return json_build_object('late', late);
end $$;

-- Weekly classes from class_series.
create or replace function yoga.generate_class_sessions(p_from date, p_to date) returns integer
language plpgsql set search_path = '' as $$
declare n integer;
begin
  insert into yoga.class_sessions (series_id, kind, style_id, teacher_id, location_id, title, starts_at, ends_at, capacity, price_cents, member_price_cents)
  select s.id, s.kind, s.style_id, s.teacher_id, s.location_id, s.title,
         (d + s.start_time) at time zone 'Australia/Sydney',
         (d + s.start_time + make_interval(mins => s.duration_minutes)) at time zone 'Australia/Sydney',
         s.capacity, s.price_cents, s.member_price_cents
    from yoga.class_series s
    cross join generate_series(greatest(p_from, s.valid_from), least(p_to, coalesce(s.valid_until, p_to)), interval '1 day') g(d0)
    cross join lateral (select g.d0::date as d) x
   where s.is_active and extract(dow from d) = s.weekday
     and (s.monthly_weeks is null or ((extract(day from d)::int - 1) / 7 + 1) = any(s.monthly_weeks))
  on conflict (series_id, starts_at) where series_id is not null do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- Stripe: turn a paid checkout into a payment, a pass or membership, and the class booking. Safe to run twice.
create or replace function yoga.stripe_fulfill_checkout(p jsonb) returns json
language plpgsql security definer set search_path = '' as $$
declare
  sid uuid := (p->>'student_id')::uuid;
  prod record; cs record; payid uuid; passid uuid; memid uuid; bid uuid; starts timestamptz; existing record;
begin
  select * into prod from yoga.products where id = (p->>'product_id')::uuid;
  if not found then raise exception 'UNKNOWN_PRODUCT'; end if;
  insert into yoga.payments (student_id, product_id, amount_cents, currency, status, method,
                             stripe_checkout_session_id, stripe_payment_intent_id, stripe_invoice_id)
  values (sid, prod.id, coalesce((p->>'amount_cents')::int, prod.price_cents), upper(coalesce(p->>'currency', 'AUD')),
          'succeeded', 'stripe', p->>'checkout_session_id', p->>'payment_intent_id', p->>'invoice_id')
  on conflict do nothing returning id into payid;
  if payid is null then
    select py.id, b.id as booking_id into existing
      from yoga.payments py
      left join yoga.class_bookings b on b.session_id = (p->>'class_session_id')::uuid and b.student_id = py.student_id and b.status in ('booked','attended')
     where py.stripe_checkout_session_id = p->>'checkout_session_id';
    return json_build_object('status', case when existing.booking_id is not null then 'booked' else 'not_booked' end,
                             'booking_id', existing.booking_id, 'already', true);
  end if;
  if p->>'customer_id' is not null then
    update yoga.students set stripe_customer_id = p->>'customer_id'
     where id = sid and stripe_customer_id is null and not exists (select 1 from yoga.students where stripe_customer_id = p->>'customer_id');
  end if;
  select id, kind, starts_at into cs from yoga.class_sessions where id = (p->>'class_session_id')::uuid;
  if prod.kind = 'membership' then
    insert into yoga.memberships (student_id, product_id, status, current_period_end, stripe_subscription_id)
    values (sid, prod.id, 'active', (p->>'current_period_end')::timestamptz, p->>'subscription_id')
    on conflict (stripe_subscription_id) do update set status = 'active',
      current_period_end = coalesce(excluded.current_period_end, yoga.memberships.current_period_end)
    returning id into memid;
    update yoga.payments set membership_id = memid where id = payid;
  else
    starts := case when cs.starts_at is not null and prod.valid_days is not null
                     then date_trunc('day', cs.starts_at at time zone 'Australia/Sydney') at time zone 'Australia/Sydney'
                   else now() end;
    insert into yoga.student_passes (student_id, product_id, credits_total, credits_used, starts_at, expires_at, status)
    values (sid, prod.id, prod.credits, 0, starts, case when prod.valid_days is not null then starts + make_interval(days => prod.valid_days) end, 'active')
    returning id into passid;
    update yoga.payments set student_pass_id = passid where id = payid;
  end if;
  if cs.id is null then
    return json_build_object('status', 'no_class', 'payment_id', payid, 'student_pass_id', passid, 'membership_id', memid);
  end if;
  begin
    if exists (select 1 from yoga.class_bookings where student_id = sid and session_id = cs.id and status in ('booked','attended')) then
      raise exception 'ALREADY_BOOKED' using errcode = 'P0001';
    end if;
    insert into yoga.class_bookings (session_id, student_id, status, paid_with, student_pass_id, membership_id, payment_id, source)
    values (cs.id, sid, 'booked', case when memid is not null then 'membership' when passid is not null then 'pass' else 'payment' end,
            passid, memid, case when memid is null and passid is null then payid end, coalesce(p->>'source', 'web'))
    returning id into bid;
    if passid is not null then
      update yoga.student_passes set credits_used = credits_used + 1,
        status = case when credits_total is not null and credits_used + 1 >= credits_total then 'used_up' else status end
       where id = passid and credits_total is not null;
    end if;
  exception when sqlstate 'P0001' then
    return json_build_object('status', 'not_booked', 'reason', sqlerrm, 'payment_id', payid, 'refund', false,
                             'student_pass_id', passid, 'membership_id', memid);
  end;
  return json_build_object('status', 'booked', 'booking_id', bid, 'payment_id', payid);
end $$;

create or replace function yoga.stripe_sync_subscription(p jsonb) returns json
language plpgsql security definer set search_path = '' as $$
declare m record; payid uuid;
begin
  select * into m from yoga.memberships where stripe_subscription_id = p->>'subscription_id';
  if not found then return json_build_object('status', 'unknown_subscription'); end if;
  update yoga.memberships set status = coalesce(p->>'status', status),
    current_period_end = coalesce((p->>'current_period_end')::timestamptz, current_period_end),
    canceled_at = case when p->>'status' = 'canceled' then coalesce(canceled_at, now()) else canceled_at end
   where id = m.id;
  if p->>'invoice_id' is not null then
    insert into yoga.payments (student_id, product_id, membership_id, amount_cents, currency, status, method, stripe_invoice_id, stripe_payment_intent_id)
    values (m.student_id, m.product_id, m.id, (p->>'amount_cents')::int, upper(coalesce(p->>'currency', 'AUD')), 'succeeded', 'stripe',
            p->>'invoice_id', p->>'payment_intent_id')
    on conflict do nothing returning id into payid;
  end if;
  return json_build_object('status', 'ok', 'membership_id', m.id, 'payment_id', payid);
end $$;

create or replace function yoga.stripe_mark_refunded(p_payment_id uuid) returns void
language sql security definer set search_path = '' as $$
  update yoga.payments set status = 'refunded', refunded_cents = amount_cents where id = p_payment_id;
$$;

-- Admin (app.selinebeci.com): add a student to a class at the door. Their plan is used automatically.
create or replace function yoga.admin_book_student(p_session_id uuid, p_student_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare s record; ent record; bid uuid;
begin
  if not public.is_admin() and coalesce(auth.role(), '') <> 'service_role' then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  select id, kind, status, starts_at, ends_at into s from yoga.class_sessions where id = p_session_id;
  if not found or s.status <> 'scheduled' then raise exception 'CLASS_UNAVAILABLE' using errcode = 'P0001'; end if;
  if s.ends_at <= now() then raise exception 'CLASS_ENDED' using errcode = 'P0001'; end if;
  if not exists (select 1 from yoga.students where id = p_student_id) then raise exception 'NO_STUDENT' using errcode = 'P0001'; end if;
  if exists (select 1 from yoga.class_bookings where student_id = p_student_id and session_id = p_session_id and status in ('booked', 'attended')) then
    return json_build_object('status', 'already');
  end if;
  for ent in select m.id, p.name, p.credits from yoga.memberships m join yoga.products p on p.id = m.product_id
              where m.student_id = p_student_id and m.status = 'active' and p.kind = 'membership' and s.kind = any(p.applies_to)
              order by (p.credits is null) desc, m.started_at loop
    if ent.credits is null or yoga.weekly_classes_used(ent.id, s.starts_at) < ent.credits then
      insert into yoga.class_bookings (session_id, student_id, status, paid_with, membership_id, source)
      values (p_session_id, p_student_id, 'booked', 'membership', ent.id, 'admin') returning id into bid;
      return json_build_object('status', 'booked', 'booking_id', bid, 'used', ent.name);
    end if;
  end loop;
  select sp.id, sp.credits_total, sp.credits_used, p.name into ent from yoga.student_passes sp join yoga.products p on p.id = sp.product_id
   where sp.student_id = p_student_id and sp.status = 'active' and s.kind = any(p.applies_to) and p.kind in ('drop_in', 'class_pass')
     and (sp.credits_total is null and s.starts_at >= sp.starts_at and s.starts_at < sp.expires_at
          or sp.credits_total is not null and sp.credits_used < sp.credits_total and (sp.expires_at is null or sp.expires_at > s.starts_at))
   order by (sp.credits_total is null) desc, (p.kind = 'drop_in') desc, sp.expires_at nulls last, sp.starts_at limit 1 for update of sp;
  if found then
    insert into yoga.class_bookings (session_id, student_id, status, paid_with, student_pass_id, source)
    values (p_session_id, p_student_id, 'booked', 'pass', ent.id, 'admin') returning id into bid;
    if ent.credits_total is not null then
      update yoga.student_passes set credits_used = credits_used + 1,
        status = case when credits_used + 1 >= credits_total then 'used_up' else status end where id = ent.id;
    end if;
    return json_build_object('status', 'booked', 'booking_id', bid, 'used', ent.name,
      'left', case when ent.credits_total is null then null else ent.credits_total - ent.credits_used - 1 end, 'total', ent.credits_total);
  end if;
  return json_build_object('status', 'no_package');
end $$;

create or replace function yoga.admin_cancel_class(p_session_id uuid, p_reason text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare n int := 0; r record;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  update yoga.class_sessions set status = 'canceled', cancel_reason = coalesce(p_reason, 'Cancelled by Selin')
   where id = p_session_id and status = 'scheduled';
  if not found then raise exception 'CLASS_NOT_SCHEDULED' using errcode = 'P0001'; end if;
  for r in update yoga.class_bookings b set status = 'canceled', canceled_at = now()
            where b.session_id = p_session_id and b.status = 'booked' returning b.student_pass_id loop
    n := n + 1;
    if r.student_pass_id is not null then
      update yoga.student_passes set credits_used = greatest(credits_used - 1, 0), status = 'active'
       where id = r.student_pass_id and credits_total is not null and status in ('active', 'used_up');
    end if;
  end loop;
  return json_build_object('canceled_bookings', n);
end $$;

-- Student login: link a confirmed sign-in (email or Google) to a student record, matched by email, or create one.
-- Admin accounts (hello@selinebeci.com) are not students.
create or replace function yoga.link_student_login() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  full_name text := nullif(trim(coalesce(meta->>'full_name', meta->>'name', '')), '');
  fname text := coalesce(nullif(meta->>'given_name', ''), nullif(split_part(full_name, ' ', 1), ''), split_part(new.email, '@', 1));
  lname text := coalesce(nullif(meta->>'family_name', ''), nullif(trim(substr(full_name, length(split_part(full_name, ' ', 1)) + 1)), ''));
begin
  if new.email_confirmed_at is null or new.email is null then return new; end if;
  if exists (select 1 from public.admin_users where user_id = new.id) or lower(new.email) = 'hello@selinebeci.com' then return new; end if;
  if exists (select 1 from yoga.students where user_id = new.id) then return new; end if;
  update yoga.students set user_id = new.id
   where id = (select id from yoga.students where user_id is null and lower(email) = lower(new.email) order by created_at limit 1);
  if not found then
    insert into yoga.students (first_name, last_name, email, phone, source, user_id)
    values (fname, lname, new.email, nullif(meta->>'phone', ''), 'web', new.id);
  end if;
  return new;
end $$;
create trigger yoga_link_student_login after insert or update of email_confirmed_at on auth.users
  for each row execute function yoga.link_student_login();

-- Student accounts can now be created (the yoga website). Only admin_users can see the back office data.
drop trigger if exists only_admin_signups on auth.users;

-- Emails: receipts and booking confirmations, sent by the yoga-emails function from yoga@selinebeci.com.
create or replace function yoga.queue_booking_email() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'booked' and (tg_op = 'INSERT' or old.status is distinct from 'booked') then
    insert into yoga.email_outbox (kind, student_id, booking_id) values ('booking_confirmation', new.student_id, new.id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger queue_booking_email after insert or update of status on yoga.class_bookings for each row execute function yoga.queue_booking_email();

create or replace function yoga.queue_receipt_email() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'succeeded' and coalesce(new.amount_cents, 0) > 0 and (tg_op = 'INSERT' or old.status is distinct from 'succeeded') then
    insert into yoga.email_outbox (kind, student_id, payment_id) values ('receipt', new.student_id, new.id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger queue_receipt_email after insert or update of status on yoga.payments for each row execute function yoga.queue_receipt_email();

create or replace function yoga.email_outbox_kick() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(url := 'https://tcglzmwtmkylvhrxxosg.supabase.co/functions/v1/yoga-emails',
                        body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);
  return null;
exception when others then return null;
end $$;
create trigger email_outbox_kick after insert on yoga.email_outbox for each statement execute function yoga.email_outbox_kick();

-- Function permissions.
revoke all on all functions in schema yoga from public, anon, authenticated;
grant execute on function yoga.class_spots(timestamptz, timestamptz), yoga.bookable_products() to anon, authenticated;
grant execute on function yoga.book_class_with_my_package(uuid), yoga.cancel_booking(uuid, boolean),
  yoga.admin_book_student(uuid, uuid), yoga.admin_cancel_class(uuid, text) to authenticated;
grant execute on all functions in schema yoga to service_role;

-- Weekly timetable from Thursday 21 January 2027: Thursday 7:30am and Saturday 10am, 60 minutes, 15 spots.
insert into yoga.class_series (kind, style_id, teacher_id, location_id, weekday, start_time, duration_minutes, capacity, valid_from)
select 'class', (select id from yoga.class_styles where slug = 'yoga'), (select id from yoga.teachers limit 1),
       (select id from yoga.locations limit 1), w, t::time, 60, 40, date '2027-01-21'
  from (values (4, '07:30'), (6, '10:00')) v(w, t);
select yoga.generate_class_sessions(date '2027-01-21', date '2027-06-30');

-- Plans (prices from the website), and the One Class a Week limit.
update yoga.products set description = 'Join a single class whenever it suits you.', applies_to = '{class}' where slug = 'drop-in';
update yoga.products set description = 'A weekly subscription for one Coorabell class each week.', credits = 1, applies_to = '{class}' where slug = 'one-class-weekly';
update yoga.products set description = 'A weekly subscription for unlimited Coorabell yoga classes.', credits = null, applies_to = '{class}' where slug = 'unlimited-weekly';

-- Keep about four months of weekly classes on the timetable (every Monday 3am Ballina time).
select cron.schedule('yoga-generate-classes', '0 16 * * 0', $$select yoga.generate_class_sessions(current_date, current_date + 120)$$);
