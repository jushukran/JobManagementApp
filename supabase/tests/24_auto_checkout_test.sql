-- Automatic check-out: entries open for more than 12 h close at the job's scheduled end (or after the job's
-- scheduled length for a late check-in), capped at 12 h, across every org, and are marked auto_closed_at.
-- The clock is fixed at 2025-05-07 12:00 Toronto (p_now). Everything below is rolled back.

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

create function pg_temp.entry(p_job text, p_email text) returns public.time_entries language sql as $$
  select te.* from public.time_entries te
    join public.jobs j on j.id = te.job_id join public.profiles p on p.id = te.cleaner_id
   where j.title = p_job and p.email = p_email
$$;

begin;
set client_min_messages = notice;

-- ── Setup (as the database owner) ──
select pg_temp.act_as('');
insert into auth.users (email) values ('ac-a@test'), ('ac-b@test'), ('ac-c@test'), ('ac-d@test'), ('ac-e@test'),
                                      ('ac-f@test');
select pg_temp.act_as('owner@test');
update public.profiles set role = 'cleaner' where email like 'ac-_@test';

insert into public.organizations (id, slug, name) values ('00000000-0000-4000-8000-0000000000ac', 'ac-other', 'AC Other');
insert into public.org_members (org_id, user_id, role)
select '00000000-0000-4000-8000-0000000000ac', id, 'cleaner' from public.profiles where email = 'ac-f@test';

insert into public.clients (name) values ('AC Client');
insert into public.properties (client_id, label, address) select id, 'Home', '1 Clock Rd' from public.clients where name = 'AC Client';
-- AC-1 / AC-2: 09:00–11:00 on 2025-05-06. AC-3: a scheduled end 20 h after start (cap case).
insert into public.jobs (property_id, title, status, scheduled_start, scheduled_end)
select p.id, v.t, 'in_progress', v.s::timestamptz, v.e::timestamptz
  from public.properties p,
       (values ('AC-1', '2025-05-06 09:00-04', '2025-05-06 11:00-04'),
               ('AC-2', '2025-05-06 09:00-04', '2025-05-06 11:00-04'),
               ('AC-3', '2025-05-06 08:00-04', '2025-05-07 04:00-04'),
               ('AC-4', '2025-05-07 09:00-04', '2025-05-07 11:00-04')) v(t, s, e)
 where p.address = '1 Clock Rd';

insert into public.clients (org_id, name) values ('00000000-0000-4000-8000-0000000000ac', 'AC Other Client');
insert into public.properties (org_id, client_id, label, address)
select '00000000-0000-4000-8000-0000000000ac', id, 'Away', '2 Clock Rd' from public.clients where name = 'AC Other Client';
insert into public.jobs (org_id, property_id, title, status, scheduled_start, scheduled_end)
select '00000000-0000-4000-8000-0000000000ac', id, 'AC-X', 'in_progress', '2025-05-06 09:00-04', '2025-05-06 12:00-04'
  from public.properties where address = '2 Clock Rd';

-- a: on time, forgot (→ 11:00). b: checked in after the scheduled end (→ +2 h). c: capped at 12 h.
-- d: open only 3 h (untouched). e: closed normally (untouched). f: the other org (→ 12:00).
insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at)
select j.id, p.id, v.i::timestamptz, v.o::timestamptz
  from (values ('AC-1', 'ac-a@test', '2025-05-06 08:55-04', null),
               ('AC-2', 'ac-b@test', '2025-05-06 13:00-04', null),
               ('AC-3', 'ac-c@test', '2025-05-06 08:00-04', null),
               ('AC-4', 'ac-d@test', '2025-05-07 09:00-04', null),
               ('AC-1', 'ac-e@test', '2025-05-06 09:00-04', '2025-05-06 10:30-04')) as v(t, who, i, o)
  join public.jobs j on j.title = v.t join public.profiles p on p.email = v.who;
insert into public.time_entries (org_id, job_id, cleaner_id, check_in_at)
select '00000000-0000-4000-8000-0000000000ac', (select id from public.jobs where title = 'AC-X'), id,
       '2025-05-06 09:30-04'
  from public.profiles where email = 'ac-f@test';

-- ── Access ──
select pg_temp.check(
  not has_function_privilege('authenticated', 'public.auto_close_stale_entries(timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.auto_close_stale_entries(timestamptz)', 'execute'),
  'only the service role / cron can auto-close entries');

-- ── Run as cron does (no user) ──
select pg_temp.act_as('');
create temp table ac_run as select public.auto_close_stale_entries('2025-05-07 12:00-04') as n;

select pg_temp.check((select n from ac_run) >= 4, 'the run reports the entries it closed');
select pg_temp.check((pg_temp.entry('AC-1', 'ac-a@test')).check_out_at = '2025-05-06 11:00-04',
  'forgotten check-out closes at the scheduled end');
select pg_temp.check((pg_temp.entry('AC-2', 'ac-b@test')).check_out_at = '2025-05-06 15:00-04',
  'a check-in after the scheduled end closes after the scheduled length');
select pg_temp.check((pg_temp.entry('AC-3', 'ac-c@test')).check_out_at = '2025-05-06 20:00-04',
  'auto-closed time is capped at 12 h');
select pg_temp.check((pg_temp.entry('AC-X', 'ac-f@test')).check_out_at = '2025-05-06 12:00-04',
  'entries in every org are closed');
select pg_temp.check(
  (select bool_and(auto_closed_at = '2025-05-07 12:00-04' and edited_at is null and edited_by is null
                   and check_out_lat is null and check_out_within is null)
     from public.time_entries te join public.profiles p on p.id = te.cleaner_id
    where p.email in ('ac-a@test', 'ac-b@test', 'ac-c@test', 'ac-f@test')),
  'auto-closed entries are marked auto_closed_at, not as owner edits, with no check-out location');
select pg_temp.check((pg_temp.entry('AC-4', 'ac-d@test')).check_out_at is null
                     and (pg_temp.entry('AC-4', 'ac-d@test')).auto_closed_at is null,
  'an entry open for less than 12 h is left open');
select pg_temp.check((pg_temp.entry('AC-1', 'ac-e@test')).check_out_at = '2025-05-06 10:30-04'
                     and (pg_temp.entry('AC-1', 'ac-e@test')).auto_closed_at is null,
  'a normally closed entry is untouched');
select pg_temp.check(
  (select bool_and(status = 'in_progress') from public.jobs where title like 'AC-%'),
  'job status is left for the owner');
select pg_temp.check(public.auto_close_stale_entries('2025-05-07 12:00-04') = 0, 'a second run changes nothing');

-- The cleaner is free to check in again (one open entry per cleaner).
insert into public.time_entries (job_id, cleaner_id, check_in_at)
select (select id from public.jobs where title = 'AC-4'), id, '2025-05-07 11:00-04' from public.profiles where email = 'ac-a@test';
select pg_temp.check(
  (select count(*) from public.time_entries te join public.profiles p on p.id = te.cleaner_id
    where p.email = 'ac-a@test' and te.check_out_at is null) = 1,
  'an auto-closed cleaner can check in again');

-- An owner correction afterwards is stamped as an edit and keeps the auto-closed mark.
select pg_temp.act_as('owner@test');
update public.time_entries set check_out_at = '2025-05-06 10:45-04'
 where id = (pg_temp.entry('AC-1', 'ac-a@test')).id;
select pg_temp.check((pg_temp.entry('AC-1', 'ac-a@test')).edited_at is not null
                     and (pg_temp.entry('AC-1', 'ac-a@test')).auto_closed_at is not null,
  'owner correction of an auto-closed entry is stamped as an edit');
select pg_temp.act_as('');

rollback;

\echo 'ALL AUTO CHECK-OUT CHECKS PASSED'
