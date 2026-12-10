-- Buddy shifts: cleaners needed, seeing your teammate, completing only when the last cleaner leaves,
-- recurring schedules with a buddy, and clearing a departed buddy. Runs after 08 in the same database.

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
insert into auth.users (email, raw_user_meta_data) values
  ('b-one@test', '{"full_name":"Bea One"}'), ('b-two@test', '{"full_name":"Ben Two"}'), ('b-out@test', '{}');
set role authenticated;
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner' where email in ('b-one@test', 'b-two@test', 'b-out@test');
insert into clients (name) values ('Buddy Co');
insert into properties (client_id, label, address, kind, photo_rule)
  select id, 'Office', '5 Big Hall', 'commercial', 'allowed' from clients where name = 'Buddy Co';
select pg_temp.put('prop', (select id from properties where address = '5 Big Hall'));
select pg_temp.put('one', (select id from profiles where email = 'b-one@test'));
select pg_temp.put('two', (select id from profiles where email = 'b-two@test'));
insert into jobs (property_id, title, scheduled_start, scheduled_end)
  values (pg_temp.id('prop'), 'Big hall clean', now() - interval '30 minutes', now() + interval '3 hours'),
         (pg_temp.id('prop'), 'Owner closes', now() - interval '30 minutes', now() + interval '3 hours');
select pg_temp.put('job', (select id from jobs where title = 'Big hall clean'));
select pg_temp.put('job2', (select id from jobs where title = 'Owner closes'));
select pg_temp.check((select cleaners_needed from jobs where id = pg_temp.id('job')) = 1, 'jobs need 1 cleaner by default');
update jobs set cleaners_needed = 2 where id in (pg_temp.id('job'), pg_temp.id('job2'));
insert into job_assignments (job_id, cleaner_id)
  select j, c from unnest(array[pg_temp.id('job'), pg_temp.id('job2')]) j, unnest(array[pg_temp.id('one'), pg_temp.id('two')]) c;
select pg_temp.expect_error($q$update jobs set cleaners_needed = 9 where id = current_setting('t.job')::uuid$q$,
                            'cleaners needed is capped');

select pg_temp.act_as('b-one@test');
select accept_agreement(current_agreement_id(), 'Bea One') where current_agreement_id() is not null;
select pg_temp.act_as('b-two@test');
select accept_agreement(current_agreement_id(), 'Ben Two') where current_agreement_id() is not null;

-- ── Seeing your teammate ──
select pg_temp.act_as('b-one@test');
select pg_temp.check((select count(*) from job_assignments where job_id = pg_temp.id('job')) = 1,
                     'cleaner RLS still shows only their own assignment');
select pg_temp.check((select string_agg(name, ',' order by name) from job_team(pg_temp.id('job'))) = 'Bea One,Ben Two',
                     'job_team shows both cleaners to a teammate');
select pg_temp.act_as('b-out@test');
select pg_temp.check((select count(*) from job_team(pg_temp.id('job'))) = 0, 'a cleaner not on the job sees no team');
select pg_temp.act_as('dana@test');
select pg_temp.check((select count(*) from job_team(pg_temp.id('job'))) = 0, 'a client sees no team');

-- ── Completing waits for the last cleaner ──
select pg_temp.act_as('b-one@test');
select check_in(pg_temp.id('job'), null, null, null, 'test');
select pg_temp.act_as('b-two@test');
select check_in(pg_temp.id('job'), null, null, null, 'test');
select pg_temp.check((select count(*) from job_team(pg_temp.id('job')) where on_clock_since is not null) = 2,
                     'job_team shows both on the clock');
select pg_temp.act_as('b-one@test');
select set_config('t.r1', check_out(pg_temp.id('job'), null, null, null, 'test', true)::text, false);
select pg_temp.check((current_setting('t.r1')::jsonb ->> 'ok')::boolean
                     and not (current_setting('t.r1')::jsonb ->> 'completed')::boolean
                     and current_setting('t.r1')::jsonb ->> 'waiting_for' = 'Ben Two',
                     'first cleaner out: checked out, job not completed, waiting for Ben');
select pg_temp.check((select status <> 'completed' from jobs where id = pg_temp.id('job')), 'job still open');
select pg_temp.expect_error($q$select set_job_status(current_setting('t.job')::uuid, 'completed')$q$,
                            'a cleaner cannot complete while a teammate is checked in');
select pg_temp.act_as('b-two@test');
select set_config('t.r2', check_out(pg_temp.id('job'), null, null, null, 'test', true)::text, false);
select pg_temp.check((current_setting('t.r2')::jsonb ->> 'completed')::boolean
                     and current_setting('t.r2')::jsonb ->> 'waiting_for' is null, 'last cleaner out completes the job');
select pg_temp.check((select status = 'completed' from jobs where id = pg_temp.id('job')), 'job completed');

-- A solo cleaner still completes in one step (regression).
select pg_temp.act_as('owner@test');
insert into jobs (property_id, title, scheduled_start, scheduled_end)
  values (pg_temp.id('prop'), 'Solo', now() - interval '10 minutes', now() + interval '1 hour');
insert into job_assignments (job_id, cleaner_id) select id, pg_temp.id('one') from jobs where title = 'Solo';
select pg_temp.put('solo', (select id from jobs where title = 'Solo'));
select pg_temp.act_as('b-one@test');
select check_in(pg_temp.id('solo'), null, null, null, 'test');
select pg_temp.check((check_out(pg_temp.id('solo'), null, null, null, 'test', true) ->> 'completed')::boolean,
                     'a solo cleaner completes on check-out');

-- The owner can complete regardless.
select check_in(pg_temp.id('job2'), null, null, null, 'test');
select pg_temp.act_as('owner@test');
select set_job_status(pg_temp.id('job2'), 'completed');
select pg_temp.check((select status = 'completed' from jobs where id = pg_temp.id('job2')), 'owner completes while a cleaner is on the clock');

-- ── Recurring schedule with a buddy ──
select pg_temp.expect_error(
  $q$insert into recurrences (property_id, title, freq, weekday, start_date, start_time, default_cleaner_id, buddy_cleaner_id)
     values (current_setting('t.prop')::uuid, 'Same twice', 'weekly', 1, current_date, '09:00',
             current_setting('t.one')::uuid, current_setting('t.one')::uuid)$q$,
  'buddy must differ from the default cleaner');
insert into recurrences (property_id, title, freq, weekday, start_date, start_time, default_cleaner_id, buddy_cleaner_id,
                         cleaners_needed)
  values (pg_temp.id('prop'), 'Weekly big hall', 'weekly', extract(dow from current_date + 1)::smallint,
          current_date + 1, '09:00', pg_temp.id('one'), pg_temp.id('two'), 2);
select pg_temp.put('recur', (select id from recurrences where title = 'Weekly big hall'));
select generate_recurring_jobs(current_date + 9);
select pg_temp.check((select bool_and(j.cleaners_needed = 2) from jobs j where j.recurrence_id = pg_temp.id('recur'))
                     and (select count(*) from jobs where recurrence_id = pg_temp.id('recur')) >= 1,
                     'generated jobs need 2 cleaners');
select pg_temp.check((select bool_and((select count(*) from job_assignments ja where ja.job_id = j.id) = 2)
                      from jobs j where j.recurrence_id = pg_temp.id('recur')), 'generated jobs get both cleaners');

-- ── A departing buddy is cleared from the schedule ──
select pg_temp.act_as('b-two@test');
select pg_temp.check(delete_my_account() = 'deactivated', 'buddy with work history deactivates');
reset role;
select pg_temp.check((select buddy_cleaner_id is null and default_cleaner_id = pg_temp.id('one')
                      from recurrences where id = pg_temp.id('recur')), 'departed buddy cleared, default kept');

reset role;
\echo 'ALL BUDDY SHIFT CHECKS PASSED'
