-- Account deletion (App Store guideline 5.1.1(v)) and the self-edit limits on profiles.
-- Runs after 05 in the same database (reuses owner, gps1 with time entries + pay, Carol the client, prospects).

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

-- ── Setup (as the database owner) ──
insert into auth.users (email, raw_user_meta_data, encrypted_password) values
  ('fresh@test', '{"full_name":"Fran Fresh"}', 'x');
select pg_temp.put('gps1', (select id from profiles where email = 'gps1@test'));
select pg_temp.put('fresh', (select id from profiles where email = 'fresh@test'));
select pg_temp.put('carol_user', (select id from auth.users where email = 'carol@test'));
select pg_temp.put('carol_client', (select id from clients where name = 'Carol Client'));
select pg_temp.put('prospect1', (select id from auth.users where email = 'prospect1@test'));
update auth.users set encrypted_password = 'x', phone = '+14165550199' where email = 'gps1@test';
insert into auth.sessions (user_id) values (pg_temp.id('gps1')), (pg_temp.id('fresh'));
insert into auth.refresh_tokens (user_id, session_id)
  select user_id::text, id from auth.sessions where user_id = pg_temp.id('gps1');
update profiles set phone = '416-555-0199' where id = pg_temp.id('gps1');

set role authenticated;
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner' where id = pg_temp.id('fresh');
-- A future job for both cleaners and a recurring default, so deactivation has something to clean up.
insert into jobs (property_id, title, scheduled_start, scheduled_end)
  values ((select id from properties where client_id = pg_temp.id('carol_client') limit 1), 'Future clean',
          now() + interval '3 days', now() + interval '3 days 2 hours');
select pg_temp.put('future', (select id from jobs where title = 'Future clean'));
insert into job_assignments (job_id, cleaner_id) values (pg_temp.id('future'), pg_temp.id('gps1')),
                                                       (pg_temp.id('future'), pg_temp.id('fresh'));
select pg_temp.put('recur', (select id from recurrences limit 1));
update recurrences set default_cleaner_id = pg_temp.id('gps1') where id = pg_temp.id('recur');

select pg_temp.check(exists (select 1 from time_entries where cleaner_id = pg_temp.id('gps1')), 'setup: gps1 has time entries');
select pg_temp.check(not exists (select 1 from time_entries where cleaner_id = pg_temp.id('fresh')), 'setup: fresh has no work history');
select pg_temp.check(pg_temp.id('carol_user') is not null, 'setup: Carol has a client login');

-- ── Self-edits: only name and phone ──
select pg_temp.act_as('gps1@test');
select pg_temp.expect_error($q$update profiles set hourly_rate_cents = 99999 where id = auth.uid()$q$,
                            'cleaner cannot raise their own pay rate');
select pg_temp.expect_error($q$update profiles set email = 'someone-else@test' where id = auth.uid()$q$,
                            'cleaner cannot change their own profile email');
select pg_temp.expect_error($q$update profiles set deactivated_at = now() where id = auth.uid()$q$,
                            'cleaner cannot set deactivated_at directly');
update profiles set phone = '416-555-0100', full_name = 'Gail GPS' where id = auth.uid();
select pg_temp.check((select phone = '416-555-0100' and full_name = 'Gail GPS' from profiles where id = auth.uid()),
                     'cleaner can still edit own name and phone');
select pg_temp.act_as('owner@test');
update profiles set hourly_rate_cents = 2600 where id = pg_temp.id('gps1');
select pg_temp.check((select hourly_rate_cents from profiles where id = pg_temp.id('gps1')) = 2600, 'owner can change a cleaner''s rate');

-- ── Refusals ──
select pg_temp.expect_error('select delete_my_account()', 'owner cannot delete their account in-app');
select pg_temp.act_as('');
select pg_temp.expect_error('select delete_my_account()', 'signed-out caller cannot delete anything');
reset role;
set role anon;
select pg_temp.expect_error('select delete_my_account()', 'anon cannot call delete_my_account');
reset role;
set role authenticated;

-- ── Cleaner without work history: fully deleted ──
select pg_temp.act_as('fresh@test');
select pg_temp.check(delete_my_account() = 'deleted', 'fresh cleaner is deleted');
reset role;
select pg_temp.check(not exists (select 1 from auth.users where id = pg_temp.id('fresh')), 'fresh login removed');
select pg_temp.check(not exists (select 1 from profiles where id = pg_temp.id('fresh')), 'fresh profile removed');
select pg_temp.check(not exists (select 1 from job_assignments where cleaner_id = pg_temp.id('fresh')), 'fresh assignments removed');
select pg_temp.check(not exists (select 1 from auth.sessions where user_id = pg_temp.id('fresh')), 'fresh sessions removed');
set role authenticated;

-- ── Client: login deleted, customer record and invoices kept ──
reset role;
select set_config('t.carol_invoice_count', (select count(*)::text from invoices where client_id = pg_temp.id('carol_client')), false);
set role authenticated;
select pg_temp.act_as('carol@test');
select pg_temp.check(delete_my_account() = 'deleted', 'client login is deleted');
reset role;
select pg_temp.check(not exists (select 1 from auth.users where id = pg_temp.id('carol_user')), 'Carol login removed');
select pg_temp.check((select profile_id is null from clients where id = pg_temp.id('carol_client')), 'Carol client record kept, unlinked');
select pg_temp.check((select count(*) from invoices where client_id = pg_temp.id('carol_client'))
                     = current_setting('t.carol_invoice_count')::bigint, 'Carol invoices kept');
set role authenticated;

-- ── Prospect (pending): deleted with their requests ──
select pg_temp.act_as('prospect1@test');
select pg_temp.check(delete_my_account() = 'deleted', 'pending prospect is deleted');
reset role;
select pg_temp.check(not exists (select 1 from booking_requests where requester_id = pg_temp.id('prospect1')), 'prospect requests removed');

-- ── Cleaner with work history: deactivated, records kept ──
select set_config('t.gps1_entries', (select count(*)::text from time_entries where cleaner_id = pg_temp.id('gps1')), false);
select set_config('t.gps1_pay', (select count(*)::text from pay_statements where cleaner_id = pg_temp.id('gps1')), false);
set role authenticated;
select pg_temp.act_as('gps1@test');
select pg_temp.check(delete_my_account() = 'deactivated', 'cleaner with history is deactivated, not deleted');
reset role;
select pg_temp.check((select deactivated_at is not null and phone is null and email like 'deleted-%@invalid' and full_name = 'Gail GPS'
                      from profiles where id = pg_temp.id('gps1')), 'profile keeps name, drops contact details, marked deactivated');
select pg_temp.check((select banned_until > now() + interval '100 years' and encrypted_password = '' and phone is null
                      and email like 'deleted-%@invalid' and raw_user_meta_data = '{}'::jsonb
                      from auth.users where id = pg_temp.id('gps1')), 'login disabled and scrubbed');
select pg_temp.check(not exists (select 1 from auth.sessions where user_id = pg_temp.id('gps1'))
                     and not exists (select 1 from auth.refresh_tokens where user_id = pg_temp.id('gps1')::text),
                     'gps1 signed out everywhere');
select pg_temp.check((select count(*) from time_entries where cleaner_id = pg_temp.id('gps1'))
                     = current_setting('t.gps1_entries')::bigint, 'time entries kept');
select pg_temp.check((select count(*) from pay_statements where cleaner_id = pg_temp.id('gps1'))
                     = current_setting('t.gps1_pay')::bigint, 'pay statements kept');
select pg_temp.check(not exists (select 1 from job_assignments where cleaner_id = pg_temp.id('gps1') and job_id = pg_temp.id('future')),
                     'removed from future scheduled jobs');
select pg_temp.check(exists (select 1 from job_assignments ja join jobs j on j.id = ja.job_id
                             where ja.cleaner_id = pg_temp.id('gps1') and j.status <> 'scheduled'),
                     'past job assignments kept');
select pg_temp.check((select default_cleaner_id is null from recurrences where id = pg_temp.id('recur')), 'dropped as default cleaner');

-- The freed email can sign up again as a new, separate pending user.
insert into auth.users (email) values ('gps1@test');
select pg_temp.check((select role = 'pending' and deactivated_at is null from profiles where email = 'gps1@test'),
                     're-signup with the same email starts fresh');

\echo 'ALL ACCOUNT DELETION CHECKS PASSED'
