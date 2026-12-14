-- Owner-added time: add_time_entry is owner-only, needs an assigned cleaner and a reason, past times of at most
-- 24 h, and no overlap with the cleaner's other entries. Everything below is rolled back.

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

-- add_time_entry for job 'OT-1' and the given cleaner, hours relative to now().
create function pg_temp.add(p_email text, p_in_h numeric, p_out_h numeric, p_reason text default 'forgot to check in')
returns text language sql as $$
  select format('select public.add_time_entry((select id from public.jobs where title = %L), '
                '(select id from public.profiles where email = %L), now() - %L::interval, now() - %L::interval, %L)',
                'OT-1', p_email, p_in_h || ' hours', p_out_h || ' hours', p_reason)
$$;

begin;
set client_min_messages = notice;

-- ── Setup (as the database owner) ──
select pg_temp.act_as('');
insert into auth.users (email) values ('ot-a@test'), ('ot-b@test');
select pg_temp.act_as('owner@test');
update public.profiles set role = 'cleaner' where email in ('ot-a@test', 'ot-b@test');
insert into public.clients (name) values ('OT Client');
insert into public.properties (client_id, label, address) select id, 'Home', '3 Added Rd' from public.clients where name = 'OT Client';
insert into public.jobs (property_id, title, status, scheduled_start, scheduled_end)
select id, 'OT-1', 'completed', now() - interval '30 hours', now() - interval '27 hours'
  from public.properties where address = '3 Added Rd';
insert into public.job_assignments (job_id, cleaner_id)
select (select id from public.jobs where title = 'OT-1'), id from public.profiles where email = 'ot-a@test';
-- An existing GPS entry 20 h → 18 h ago.
insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at)
select (select id from public.jobs where title = 'OT-1'), id, now() - interval '20 hours', now() - interval '18 hours'
  from public.profiles where email = 'ot-a@test';

select pg_temp.check(not has_function_privilege('anon',
  'public.add_time_entry(uuid, uuid, timestamptz, timestamptz, text)', 'execute'), 'anon cannot add time');

-- ── Refusals ──
set role authenticated;
select pg_temp.act_as('ot-a@test');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 30, 27), 'a cleaner cannot add time');
select pg_temp.act_as('owner@test');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 30, 27, '  '), 'a reason is required');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 27, 30), 'check-out must be after check-in');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 1, -1), 'no time in the future');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 60, 30), 'at most 24 h per entry');
select pg_temp.expect_error(pg_temp.add('ot-b@test', 30, 27), 'the cleaner must be assigned to the job');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 19, 17), 'no overlap with recorded time');
select pg_temp.expect_error(
  format('select public.add_time_entry(gen_random_uuid(), (select id from public.profiles where email = %L), '
         'now() - interval ''3 hours'', now() - interval ''2 hours'', ''x'')', 'ot-a@test'),
  'an unknown job is refused');

-- ── Success ──
select pg_temp.check((select count(*) from public.time_entries te join public.profiles p on p.id = te.cleaner_id
                       where p.email = 'ot-a@test') = 1, 'nothing was written by the refusals');
select public.add_time_entry((select id from public.jobs where title = 'OT-1'),
                             (select id from public.profiles where email = 'ot-a@test'),
                             now() - interval '30 hours', now() - interval '27 hours', '  phone died  ');
select pg_temp.check(
  (select added_at is not null and check_in_note = 'phone died' and check_in_lat is null and check_out_lat is null
          and check_in_within is null and edited_at is null and auto_closed_at is null
          and org_id = public.current_org() and check_out_at - check_in_at = interval '3 hours'
     from public.time_entries where added_at is not null),
  'added entry: marked added_at, reason kept, no GPS, in the owner''s org');
select pg_temp.check(public.add_time_entry((select id from public.jobs where title = 'OT-1'),
                                           (select id from public.profiles where email = 'ot-a@test'),
                                           now() - interval '18 hours', now() - interval '17 hours', 'back to back')
                     is not null,
  'an entry may start exactly when another ends');

-- An open entry counts up to now.
select pg_temp.act_as('');
reset role;
insert into public.time_entries (job_id, cleaner_id, check_in_at)
select (select id from public.jobs where title = 'OT-1'), id, now() - interval '2 hours' from public.profiles where email = 'ot-a@test';
set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.expect_error(pg_temp.add('ot-a@test', 1.5, 0.5), 'no overlap with an open entry');

reset role;
select pg_temp.act_as('');
rollback;

\echo 'ALL OWNER TIME ENTRY CHECKS PASSED'
