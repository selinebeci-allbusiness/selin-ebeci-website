-- The browser reaches these functions through the Coorabell Edge Function.
-- That function verifies the student's Supabase session before supplying p_user.
create function public.coorabell_schedule() returns jsonb
language sql stable set search_path = pg_catalog, yoga as $$
  select jsonb_build_object(
    'plans', coalesce((select jsonb_agg(to_jsonb(p) - 'stripe_price_id' - 'momence_product_id' order by p.sort_order)
      from yoga.products p where p.is_active and p.is_public), '[]'::jsonb),
    'classes', coalesce((select jsonb_agg(to_jsonb(c) order by c.starts_at) from (
      select s.id, coalesce(s.title, st.name) as title, s.description, s.starts_at, s.ends_at,
             s.capacity, l.name as location, l.address,
             greatest(0,s.capacity - (select count(*) from yoga.class_bookings b where b.session_id=s.id and b.status in ('booked','attended'))
               - (select count(*) from yoga.checkout_holds h where h.session_id=s.id and h.completed_at is null and h.expires_at>now())) as available
      from yoga.class_sessions s join yoga.class_styles st on st.id=s.style_id
      left join yoga.locations l on l.id=s.location_id
      where s.status='scheduled' and s.starts_at>now()
      order by s.starts_at limit 150
    ) c), '[]'::jsonb)
  );
$$;

create function public.coorabell_student(p_user uuid,p_email text,p_name text) returns uuid
language plpgsql set search_path = pg_catalog, yoga as $$
declare student_id uuid;
begin
  if p_user is null or nullif(trim(p_email),'') is null then raise exception 'Email verification required'; end if;
  select id into student_id from yoga.students where user_id=p_user;
  if student_id is not null then return student_id; end if;
  insert into yoga.students(user_id,email,first_name)
  values(p_user,lower(trim(p_email)),left(coalesce(nullif(trim(p_name),''),split_part(p_email,'@',1)),100))
  on conflict (lower(email)) where email is not null do update set user_id=excluded.user_id
  where students.user_id is null or students.user_id=excluded.user_id
  returning id into student_id;
  if student_id is null then raise exception 'This student email is linked to another account'; end if;
  return student_id;
end;
$$;

create function public.coorabell_account(p_student uuid) returns jsonb
language sql stable set search_path = pg_catalog, yoga as $$
  select jsonb_build_object('bookings',coalesce((select jsonb_agg(to_jsonb(q) order by q.starts_at) from (
    select b.id,s.id as class_id,b.status,coalesce(s.title,st.name) as title,s.starts_at,s.ends_at,l.name as location
    from yoga.class_bookings b join yoga.class_sessions s on s.id=b.session_id
    join yoga.class_styles st on st.id=s.style_id left join yoga.locations l on l.id=s.location_id
    where b.student_id=p_student and s.ends_at>=now()-interval '90 days') q),'[]'::jsonb),
    'passes',coalesce((select jsonb_agg(jsonb_build_object('name',p.name,'remaining',sp.credits_total-sp.credits_used))
      from yoga.student_passes sp join yoga.products p on p.id=sp.product_id
      where sp.student_id=p_student and sp.status='active' and (sp.expires_at is null or sp.expires_at>now())), '[]'::jsonb),
    'memberships',coalesce((select jsonb_agg(jsonb_build_object('name',p.name,'status',m.status,'period_end',m.current_period_end,
      'subscription',m.stripe_subscription_id)) from yoga.memberships m join yoga.products p on p.id=m.product_id
      where m.student_id=p_student and m.status in ('active','past_due','paused')), '[]'::jsonb),
    'checkout',coalesce((select jsonb_agg(h.stripe_session_id) from yoga.checkout_holds h where h.student_id=p_student
      and h.completed_at is null and h.stripe_session_id is not null and h.expires_at>now()-interval '7 days'),'[]'::jsonb));
$$;

create function yoga.lock_open_seat(p_session uuid,p_student uuid) returns boolean
language plpgsql set search_path = pg_catalog, yoga as $$
declare seats integer;
begin
  select capacity into seats from yoga.class_sessions
    where id=p_session and status='scheduled' and starts_at>now() for update;
  if seats is null then return false; end if;
  return seats > ((select count(*) from yoga.class_bookings where session_id=p_session and status in ('booked','attended'))
    +(select count(*) from yoga.checkout_holds where session_id=p_session and student_id<>p_student
      and completed_at is null and expires_at>now()));
end;
$$;

create function public.coorabell_book(p_student uuid,p_session uuid,p_paid_hold uuid default null) returns text
language plpgsql set search_path = pg_catalog, yoga as $$
declare
  class_time timestamptz;
  member_record uuid;
  pass_record uuid;
begin
  perform 1 from yoga.students where id=p_student for update;
  if exists (select 1 from yoga.class_bookings where session_id=p_session and student_id=p_student and status in ('booked','attended')) then return 'booked'; end if;
  if p_paid_hold is null and exists (select 1 from yoga.checkout_holds where student_id=p_student
    and completed_at is null and expires_at>now()) then return 'checkout_in_progress'; end if;
  if not yoga.lock_open_seat(p_session,p_student) then return 'unavailable'; end if;
  select starts_at into class_time from yoga.class_sessions where id=p_session;
  select m.id into member_record from yoga.memberships m join yoga.products p on p.id=m.product_id
    where m.student_id=p_student and m.status='active' and m.current_period_end>now()
      and (p.credits is null or p.credits > (
        select count(*) from yoga.class_bookings b join yoga.class_sessions cs on cs.id=b.session_id
        where b.membership_id=m.id and b.status in ('booked','attended','late_cancel','no_show')
          and date_trunc('week', cs.starts_at at time zone 'Australia/Sydney')=date_trunc('week',class_time at time zone 'Australia/Sydney')
      ))
    order by p.credits nulls first limit 1;
  if member_record is not null then
    insert into yoga.class_bookings(session_id,student_id,paid_with,membership_id) values(p_session,p_student,'membership',member_record);
    return 'booked';
  end if;
  select id into pass_record from yoga.student_passes where student_id=p_student and status='active'
    and credits_used<credits_total and (expires_at is null or expires_at>now())
    order by expires_at nulls last, created_at limit 1 for update;
  if pass_record is null then return 'no_package'; end if;
  update yoga.student_passes set credits_used=credits_used+1,
    status=case when credits_used+1=credits_total then 'used_up' else 'active' end,updated_at=now() where id=pass_record;
  insert into yoga.class_bookings(session_id,student_id,paid_with,student_pass_id) values(p_session,p_student,'pass',pass_record);
  return 'booked';
end;
$$;

create function public.coorabell_cancel(p_student uuid,p_booking uuid,p_accept_late boolean default false) returns text
language plpgsql set search_path = pg_catalog, yoga as $$
declare b yoga.class_bookings%rowtype; class_time timestamptz; is_late boolean;
begin
  perform 1 from yoga.students where id=p_student for update;
  select * into b from yoga.class_bookings where id=p_booking and student_id=p_student and status='booked' for update;
  if not found then return 'unavailable'; end if;
  select starts_at into class_time from yoga.class_sessions where id=b.session_id and status='scheduled' for update;
  if class_time is null or class_time<=now() then return 'unavailable'; end if;
  is_late := class_time<now()+interval '12 hours';
  if is_late and not p_accept_late then return 'confirm_late'; end if;
  update yoga.class_bookings set status=case when is_late then 'late_cancel' else 'canceled' end,
    canceled_at=now(),updated_at=now() where id=b.id;
  if not is_late and b.student_pass_id is not null then
    update yoga.student_passes set credits_used=greatest(0,credits_used-1),status='active',updated_at=now()
      where id=b.student_pass_id and status in ('active','used_up');
  end if;
  return 'canceled';
end;
$$;

create function public.coorabell_reserve(p_student uuid,p_session uuid,p_plan text) returns jsonb
language plpgsql set search_path = pg_catalog, yoga as $$
declare product yoga.products%rowtype; hold_id uuid; hold_until timestamptz;
begin
  perform 1 from yoga.students where id=p_student for update;
  select * into product from yoga.products where slug=p_plan and is_active and is_public and price_cents>0;
  if not found then return jsonb_build_object('error','plan_unavailable'); end if;
  if exists (select 1 from yoga.class_bookings where session_id=p_session and student_id=p_student and status in ('booked','attended')) then
    return jsonb_build_object('error','already_booked');
  end if;
  if product.kind='membership' and exists (select 1 from yoga.memberships where student_id=p_student
    and status in ('active','past_due','paused')) then return jsonb_build_object('error','membership_exists'); end if;
  if not yoga.lock_open_seat(p_session,p_student) then return jsonb_build_object('error','unavailable'); end if;
  if exists (select 1 from yoga.checkout_holds where student_id=p_student and completed_at is null and expires_at>now()) then
    return jsonb_build_object('error','checkout_in_progress');
  end if;
  hold_until:=date_trunc('second',now()+interval '32 minutes');
  insert into yoga.checkout_holds(session_id,student_id,product_id,expires_at)
    values(p_session,p_student,product.id,hold_until) returning id into hold_id;
  return jsonb_build_object('id',hold_id,'expires',extract(epoch from hold_until)::bigint,
    'name',product.name,'amount',product.price_cents,'interval',product.billing_interval);
end;
$$;

create function public.coorabell_checkout_link(p_student uuid,p_hold uuid,p_stripe text) returns void
language sql set search_path = pg_catalog, yoga as $$
  update yoga.checkout_holds set stripe_session_id=p_stripe
    where id=p_hold and student_id=p_student and stripe_session_id is null and completed_at is null;
$$;

create function public.coorabell_checkout_release(p_student uuid,p_hold uuid) returns void
language sql set search_path = pg_catalog, yoga as $$
  delete from yoga.checkout_holds where id=p_hold and student_id=p_student and stripe_session_id is null and completed_at is null;
$$;

create function public.coorabell_sync_membership(p_student uuid,p_stripe text,p_status text,p_end timestamptz) returns void
language sql set search_path = pg_catalog, yoga as $$
  update yoga.memberships
    set status=case when p_status in ('active','trialing') then 'active' when p_status in ('past_due','unpaid') then 'past_due'
      when p_status='paused' then 'paused' else 'canceled' end,
    current_period_end=p_end,updated_at=now()
    where student_id=p_student and stripe_subscription_id=p_stripe;
$$;

create function public.coorabell_paid(p_student uuid,p_hold uuid,p_stripe text,p_amount integer,p_intent text,p_sub text,p_period_end timestamptz) returns text
language plpgsql set search_path = pg_catalog, yoga as $$
declare h yoga.checkout_holds%rowtype; prod yoga.products%rowtype; pass_id uuid; member_id uuid; paid_id uuid; result text;
begin
  perform 1 from yoga.students where id=p_student for update;
  select * into h from yoga.checkout_holds
    where id=p_hold and student_id=p_student and stripe_session_id=p_stripe for update;
  if not found then raise exception 'Checkout does not match this student'; end if;
  if h.completed_at is not null then
    return case when exists (select 1 from yoga.class_bookings where session_id=h.session_id and student_id=p_student and status='booked')
      then 'booked' else 'payment_recorded' end;
  end if;
  select * into prod from yoga.products where id=h.product_id;
  if (prod.billing_interval is null and p_sub is not null)
     or (prod.billing_interval is not null and (p_sub is null or p_period_end is null))
     or p_amount<0 then raise exception 'Checkout product does not match'; end if;
  if p_sub is null then
    insert into yoga.student_passes(student_id,product_id,credits_total)
      values(p_student,prod.id,1) returning id into pass_id;
  else
    insert into yoga.memberships(student_id,product_id,current_period_end,stripe_subscription_id)
      values(p_student,prod.id,p_period_end,p_sub) returning id into member_id;
  end if;
  insert into yoga.payments(student_id,product_id,student_pass_id,membership_id,amount_cents,status,stripe_checkout_session_id,stripe_payment_intent_id)
    values(p_student,prod.id,pass_id,member_id,p_amount,'succeeded',p_stripe,p_intent) returning id into paid_id;
  result:=public.coorabell_book(p_student,h.session_id,h.id);
  if result='booked' then
    update yoga.class_bookings set payment_id=paid_id
      where student_id=p_student and session_id=h.session_id and status='booked' and payment_id is null;
  end if;
  update yoga.checkout_holds set completed_at=now() where id=h.id;
  return case when result='booked' then result else 'payment_recorded' end;
end;
$$;

create function public.coorabell_waitlist(p_student uuid,p_session uuid) returns text
language plpgsql set search_path = pg_catalog, yoga as $$
begin
  if not exists (select 1 from yoga.class_sessions where id=p_session and status='scheduled' and starts_at>now()) then return 'unavailable'; end if;
  if yoga.lock_open_seat(p_session,p_student) then return 'available'; end if;
  insert into yoga.waitlist_entries(session_id,student_id) values(p_session,p_student) on conflict do nothing;
  return 'waitlisted';
end;
$$;

do $permissions$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where (n.nspname='public' and p.proname like 'coorabell\_%') or (n.nspname='yoga' and p.proname='lock_open_seat')
  loop
    execute format('revoke all on function %s from public, anon, authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end;
$permissions$;
