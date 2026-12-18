-- The 3 for $45 has no time limit (the "one week" in the emails is wording only): anyone can buy it once.
create or replace function yoga.three_for_45_offer_open(p_student_id uuid)
returns boolean language sql stable security definer set search_path to '' as $function$
  select not exists (select 1 from yoga.student_passes sp join yoga.products p on p.id = sp.product_id
                      where sp.student_id = p_student_id and p.slug = '3-for-45' and sp.status <> 'refunded');
$function$;
