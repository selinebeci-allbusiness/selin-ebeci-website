-- The "keep your practice going" options email (and text) goes when the last class of a 3 for $45 is checked in,
-- not when that last class is booked. (Applied to the live database on 18 Dec 2026.)
drop trigger if exists queue_pass_finished_email on yoga.student_passes;

create or replace function yoga.queue_pass_finished_on_checkin()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if new.status = 'attended' and old.status is distinct from 'attended' and new.student_pass_id is not null
     and exists (select 1 from yoga.student_passes sp join yoga.products p on p.id = sp.product_id
                  where sp.id = new.student_pass_id and p.slug = '3-for-45' and sp.status = 'used_up')
     and not exists (select 1 from yoga.class_bookings b where b.student_pass_id = new.student_pass_id and b.id <> new.id and b.status = 'booked') then
    insert into yoga.email_outbox (kind, student_id, student_pass_id) values ('pass_finished', new.student_id, new.student_pass_id) on conflict do nothing;
  end if;
  return null;
end $function$;

drop trigger if exists queue_pass_finished_on_checkin on yoga.class_bookings;
create trigger queue_pass_finished_on_checkin after update of status on yoga.class_bookings
  for each row execute function yoga.queue_pass_finished_on_checkin();
