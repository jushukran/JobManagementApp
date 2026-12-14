-- My hours: a cleaner's own time and pay estimate, inside their current org; pay rounds once (pay_for).
-- Fixed week 2025-05-05 .. 2025-05-11 (Toronto, EDT). Everything below is rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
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

begin;
set client_min_messages = notice;

-- ── Setup (as the database owner) ──
select pg_temp.act_as('');
insert into auth.users (email) values ('mh-a@test'), ('mh-b@test');
select pg_temp.act_as('owner@test');
update public.profiles set role = 'cleaner', hourly_rate_cents = 1503 where email = 'mh-a@test';
update public.profiles set role = 'cleaner', hourly_rate_cents = 4000 where email = 'mh-b@test';

insert into public.organizations (id, slug, name) values ('00000000-0000-4000-8000-0000000000aa', 'mh-other', 'MH Other');
insert into public.org_members (org_id, user_id, role, hourly_rate_cents)
select '00000000-0000-4000-8000-0000000000aa', id, 'cleaner', 9999 from public.profiles where email = 'mh-a@test';

insert into public.clients (name) values ('MH Client');
insert into public.properties (client_id, label, address) select id, 'Home', '5 Hours Lane' from public.clients where name = 'MH Client';
insert into public.jobs (property_id, title, status, scheduled_start, scheduled_end)
select p.id, v.t, 'completed', '2025-05-06 09:00-04', '2025-05-06 11:00-04'
  from public.properties p, (values ('MH-1'), ('MH-2')) v(t) where p.address = '5 Hours Lane';

insert into public.clients (org_id, name) values ('00000000-0000-4000-8000-0000000000aa', 'MH Other Client');
insert into public.properties (org_id, client_id, label, address)
select '00000000-0000-4000-8000-0000000000aa', id, 'Away', '9 Elsewhere Rd' from public.clients where name = 'MH Other Client';
insert into public.jobs (org_id, property_id, title, status, scheduled_start, scheduled_end)
select '00000000-0000-4000-8000-0000000000aa', id, 'MH-X', 'completed', '2025-05-06 09:00-04', '2025-05-06 11:00-04'
  from public.properties where address = '9 Elsewhere Rd';

insert into public.pay_statements (number, cleaner_id, period_start, period_end, hourly_rate_cents, total_minutes,
                                   total_cents, status)
select 'MH-PAY-1', id, '2025-05-05', '2025-05-05', 1503, 20, 501, 'paid' from public.profiles where email = 'mh-a@test';

-- Cleaner A, org #1: three 10-minute entries (pay_for(30, 1503) = 752; per line it would be 3 × 251 = 753), one
-- 20-minute entry on a paid statement, one still open, one just after the period (Toronto midnight).
insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at, pay_statement_id)
select j.id, (select id from public.profiles where email = 'mh-a@test'), v.i::timestamptz, v.o::timestamptz,
       case when v.paid then (select id from public.pay_statements where number = 'MH-PAY-1') end
  from (values ('MH-1', '2025-05-05 09:00-04', '2025-05-05 09:20-04', true),
               ('MH-1', '2025-05-06 09:00-04', '2025-05-06 09:10-04', false),
               ('MH-2', '2025-05-07 09:00-04', '2025-05-07 09:10-04', false),
               ('MH-2', '2025-05-11 23:30-04', '2025-05-11 23:40-04', false),
               ('MH-1', '2025-05-12 00:30-04', '2025-05-12 01:30-04', false),
               ('MH-2', '2025-05-10 09:00-04', null, false))
       as v(t, i, o, paid)
  join public.jobs j on j.title = v.t;

-- Cleaner B in org #1 and cleaner A's own time in the other org: neither may show up.
insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at)
select (select id from public.jobs where title = 'MH-1'), id, '2025-05-08 09:00-04', '2025-05-08 12:00-04'
  from public.profiles where email = 'mh-b@test';
insert into public.time_entries (org_id, job_id, cleaner_id, check_in_at, check_out_at)
select '00000000-0000-4000-8000-0000000000aa', (select id from public.jobs where title = 'MH-X'), id,
       '2025-05-08 09:00-04', '2025-05-08 14:00-04'
  from public.profiles where email = 'mh-a@test';
insert into public.pay_statements (org_id, number, cleaner_id, period_start, period_end, hourly_rate_cents,
                                   total_minutes, total_cents, status)
select '00000000-0000-4000-8000-0000000000aa', 'MH-X-PAY', id, '2025-05-05', '2025-05-11', 9999, 300, 49995, 'issued'
  from public.profiles where email = 'mh-a@test';

-- ── Grants ──
select pg_temp.check(not has_function_privilege('anon', 'public.my_hours(date, date)', 'execute'),
                     'anon cannot call my_hours');
select pg_temp.check((select pg_get_userbyid(proowner) = 'cleanops_definer' from pg_proc where proname = 'my_hours'),
                     'my_hours runs as cleanops_definer');

-- ── Cleaner A ──
set role authenticated;
select pg_temp.act_as('mh-a@test');
select set_config('t.h', public.my_hours('2025-05-05', '2025-05-11')::text, true);

select pg_temp.check((current_setting('t.h')::jsonb ->> 'minutes')::int = 50, 'counts only own closed minutes in the period (50)');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'unpaid_minutes')::int = 30, 'minutes not on a statement (30)');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'unpaid_estimate_cents')::bigint = public.pay_for(30, 1503)
                     and public.pay_for(30, 1503) = 752,
                     'unpaid estimate rounds once like pay_for (752, not 3 × 251)');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'estimate_cents')::bigint = public.pay_for(50, 1503),
                     'period estimate = pay_for(total minutes, rate)');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'hourly_rate_cents')::int = 1503, 'uses the rate of the current org');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'jobs')::int = 2, 'jobs done = distinct jobs with closed time');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'open_entries')::int = 1, 'open entry reported, not counted');
select pg_temp.check(jsonb_array_length(current_setting('t.h')::jsonb -> 'entries') = 5,
                     'entries: own org-#1 entries in Toronto dates only (late-night entry in, after-midnight out)');
select pg_temp.check(not exists (select 1 from jsonb_array_elements(current_setting('t.h')::jsonb -> 'entries') x
                                  where x ->> 'job_title' in ('MH-X') or (x ->> 'minutes')::int in (180, 300)),
                     'no other cleaner''s or other org''s entries');
select pg_temp.check((select count(*) from jsonb_array_elements(current_setting('t.h')::jsonb -> 'entries') x
                       where x ->> 'statement_status' = 'paid' and x ->> 'statement_number' = 'MH-PAY-1') = 1,
                     'paid entry carries its statement');
select pg_temp.check((select array_agg(x ->> 'number') from jsonb_array_elements(current_setting('t.h')::jsonb -> 'statements') x)
                     = array['MH-PAY-1'], 'statements: own, current org only');

select pg_temp.expect_error($$select public.my_hours('2025-05-11', '2025-05-05')$$, 'reversed period refused');
select pg_temp.expect_error($$select public.my_hours('2024-01-01', '2025-05-05')$$, 'over a year refused');

-- ── Cleaner B sees only their own ──
select pg_temp.act_as('mh-b@test');
select pg_temp.check((public.my_hours('2025-05-05', '2025-05-11') ->> 'minutes')::int = 180
                     and jsonb_array_length(public.my_hours('2025-05-05', '2025-05-11') -> 'statements') = 0,
                     'cleaner B: only their 180 minutes, none of A''s statements');

-- ── Pay period setting ──
select pg_temp.act_as('mh-a@test');
update public.business_settings set pay_period = 'weekly' where org_id = public.default_org_id();
reset role;
select pg_temp.check((select pay_period from public.business_settings where org_id = public.default_org_id()) = 'biweekly',
                     'a cleaner cannot change the pay period (default biweekly)');
set role authenticated;
select pg_temp.act_as('owner@test');
update public.business_settings set pay_period = 'weekly', pay_period_anchor = '2025-05-05' where org_id = public.default_org_id();
reset role;
select pg_temp.check((select pay_period = 'weekly' and pay_period_anchor = '2025-05-05' from public.business_settings
                       where org_id = public.default_org_id()), 'the owner sets the pay period');
select pg_temp.expect_error($$update public.business_settings set pay_period = 'monthly' where org_id = public.default_org_id()$$,
                            'unknown pay period refused');
select pg_temp.act_as('');

rollback;

\echo 'ALL MY HOURS CHECKS PASSED'
