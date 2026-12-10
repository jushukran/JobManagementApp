-- Household: pets and children on properties and booking requests, the copy from request to property,
-- cleaner pet preferences, and the profile self-edit allowlist. Runs after 07 in the same database.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
end $$;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

create function pg_temp.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
declare
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    v_msg := sqlerrm;
  end;
  if v_msg is null then raise exception 'FAIL: % (no error raised)', p_what; end if;
  raise notice 'ok   % (%)', p_what, v_msg;
end $$;

create function pg_temp.id(p_key text) returns uuid language sql as $$
  select current_setting('t.' || p_key)::uuid
$$;
create function pg_temp.put(p_key text, p_val uuid) returns void language sql as $$
  select set_config('t.' || p_key, p_val::text, false)
$$;
set client_min_messages = notice;

-- ── Setup ──
insert into auth.users (email, raw_user_meta_data) values ('hh-prospect@test', '{"full_name":"Hana House"}');
select pg_temp.put('home', (select id from properties where address = '1 Quiet St'));          -- Dana's (07)
select pg_temp.put('alice_prop', (select p.id from properties p join clients c on c.id = p.client_id
                                   where c.name = 'Alice Client' limit 1));
set role authenticated;

-- ── Profile self-edits are an allowlist ──
select pg_temp.act_as('fg-cleaner@test');
select pg_temp.expect_error($q$update profiles set ok_with_dogs = false where id = auth.uid()$q$,
                            'cleaner cannot change their own pet preference');
update profiles set full_name = 'Fiona G', phone = '416-555-0111' where id = auth.uid();
select pg_temp.check((select full_name = 'Fiona G' from profiles where id = auth.uid()), 'cleaner still edits name and phone');
select pg_temp.expect_error($q$update profiles set hourly_rate_cents = 1 where id = auth.uid()$q$,
                            'cleaner still cannot change their rate');
select pg_temp.act_as('owner@test');
update profiles set ok_with_dogs = false where email = 'fg-cleaner@test';
select pg_temp.check((select not ok_with_dogs and ok_with_cats from profiles where email = 'fg-cleaner@test'),
                     'owner sets a cleaner''s pet preference (cats default ok)');

-- ── Client sets household on their own property ──
select pg_temp.act_as('dana@test');
select set_property_household(pg_temp.id('home'), 1::smallint, 0::smallint, '  ', 'loose', ' Friendly, jumps ',
                              'sometimes', 'Baby naps 1-3');
select pg_temp.check((select dogs = 1 and cats = 0 and other_pets is null and pets_during = 'loose'
                             and pets_notes = 'Friendly, jumps' and children_home = 'sometimes'
                      from properties where id = pg_temp.id('home')), 'client records pets and children (trimmed, blanks null)');
select pg_temp.expect_error(
  $q$select set_property_household(current_setting('t.alice_prop')::uuid, 1::smallint, null, null, null, null, null, null)$q$,
  'client cannot set household on someone else''s property');
with u as (update properties set dogs = 5 where id = pg_temp.id('home') returning 1)
select pg_temp.check((select count(*) from u) = 0, 'client cannot update properties directly');
select pg_temp.expect_error(
  $q$select set_property_household(current_setting('t.home')::uuid, 25::smallint, null, null, null, null, null, null)$q$,
  'dog count is capped');

-- ── Cleaner reads it; cannot write it ──
select pg_temp.act_as('fg-cleaner@test');
select pg_temp.check((select dogs = 1 and children_notes = 'Baby naps 1-3' from properties where id = pg_temp.id('home')),
                     'assigned cleaner sees pets and children');
select pg_temp.expect_error(
  $q$select set_property_household(current_setting('t.home')::uuid, 0::smallint, 0::smallint, null, null, null, null, null)$q$,
  'cleaner cannot change household answers');

-- ── Prospect answers on a booking request; answers copy to the new property ──
select pg_temp.act_as('hh-prospect@test');
select pg_temp.put('req', submit_booking_request(null, '9 Pet Lane', 'Hana House', '416-555-0444', 'standard', null,
                                                 toronto_today() + 4, 'morning', null, null));
select set_request_household(pg_temp.id('req'), 2::smallint, null, 'Fish tank', 'contained', 'In the laundry room',
                             'yes', null);
select pg_temp.check((select dogs = 2 and other_pets = 'Fish tank' and children_home = 'yes'
                      from booking_requests where id = pg_temp.id('req')), 'prospect saves household on their request');
select pg_temp.act_as('dana@test');
select pg_temp.expect_error(
  $q$select set_request_household(current_setting('t.req')::uuid, 0::smallint, 0::smallint, null, null, null, null, null)$q$,
  'someone else cannot change the request''s answers');
select pg_temp.act_as('owner@test');
select convert_prospect_to_client(pg_temp.id('req'));
select pg_temp.check((select p.dogs = 2 and p.other_pets = 'Fish tank' and p.pets_during = 'contained'
                             and p.pets_notes = 'In the laundry room' and p.children_home = 'yes'
                      from booking_requests r join properties p on p.id = r.property_id
                      where r.id = pg_temp.id('req')), 'converting the prospect copies household to the new property');

-- Existing answers on a property are not overwritten by a later request.
select pg_temp.act_as('dana@test');
select pg_temp.put('req2', submit_booking_request(null, '1 Quiet St (garden suite)', 'Dana', null, 'deep', null,
                                                  toronto_today() + 6, 'any', null, null));
select set_request_household(pg_temp.id('req2'), 3::smallint, 3::smallint, null, 'away', null, 'no', null);
select pg_temp.act_as('owner@test');
update booking_requests set property_id = pg_temp.id('home') where id = pg_temp.id('req2');
select pg_temp.check((select dogs = 1 and cats = 0 and children_home = 'sometimes' from properties where id = pg_temp.id('home')),
                     'a request never overwrites answers the property already has');

-- ── Anonymous ──
reset role;
set role anon;
select pg_temp.act_as('');
select pg_temp.expect_error(
  $q$select set_property_household(current_setting('t.home')::uuid, 0::smallint, 0::smallint, null, null, null, null, null)$q$,
  'anon cannot set household');

reset role;
\echo 'ALL HOUSEHOLD CHECKS PASSED'
