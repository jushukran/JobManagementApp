-- Editing from the app: update_recurrence / set_recurrence_active / delete_recurrence replace a schedule's unworked
-- future jobs and never touch worked, moved, noted or hand-assigned ones; set_job_times; delete_property and
-- delete_client refuse while there is history. Everything below is rolled back.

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

create function pg_temp.expect_error(p_sql text, p_what text, p_like text default '%') returns void language plpgsql as $$
declare
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    v_msg := sqlerrm;
  end;
  if v_msg is null then raise exception 'FAIL: % (no error raised)', p_what; end if;
  if v_msg not like p_like then raise exception 'FAIL: % (wrong error: %)', p_what, v_msg; end if;
  raise notice 'ok   % (%)', p_what, v_msg;
end $$;

create function pg_temp.uid(p_email text) returns uuid language sql stable as $$
  select id from public.profiles where email = p_email
$$;
grant execute on function pg_temp.uid(text) to authenticated;

create function pg_temp.rec() returns uuid language sql stable as $$
  select id from public.recurrences where title in ('ED weekly', 'ED edited')
$$;
grant execute on function pg_temp.rec() to authenticated;

-- Future, not-cancelled jobs of the ED schedule (or, after deletion, of the ED property) on a weekday.
create function pg_temp.future(p_dow int) returns bigint language sql stable as $$
  select count(*) from public.jobs j join public.properties p on p.id = j.property_id
   where p.address = '5 Edit Rd' and j.scheduled_start > now() and j.status <> 'cancelled'
     and extract(dow from (j.scheduled_start at time zone public.org_timezone())) = p_dow
$$;
grant execute on function pg_temp.future(int) to authenticated;

-- update_recurrence on the ED schedule with weekday/time/cleaner overrides; the rest as in setup.
create function pg_temp.upd(p_dow int, p_time text, p_cleaner text, p_end date default null) returns text
language sql stable as $$
  select format('select public.update_recurrence(pg_temp.rec(), ''ED edited'', ''weekly'', %s::smallint, null, '
                '%L::time, 120, 1::smallint, pg_temp.uid(%L), null, null, 9000, %L::date)',
                p_dow, p_time, p_cleaner, p_end)
$$;

begin;
set client_min_messages = notice;

-- ── Setup (as the database owner) ──
select pg_temp.act_as('');
insert into auth.users (email) values ('ed-a@test'), ('ed-b@test'), ('ed-c@test'), ('ed-portal@test');
select pg_temp.act_as('owner@test');
update public.profiles set role = 'cleaner' where email in ('ed-a@test', 'ed-b@test', 'ed-c@test');
select set_config('t.today', ((now() at time zone public.org_timezone())::date)::text, false);
select set_config('t.dow1', extract(dow from current_setting('t.today')::date + 2)::text, false);
select set_config('t.dow2', extract(dow from current_setting('t.today')::date + 3)::text, false);

insert into public.clients (name) values ('ED Client');
insert into public.properties (client_id, label, address) select id, 'Home', '5 Edit Rd' from public.clients where name = 'ED Client';
insert into public.recurrences (property_id, title, freq, weekday, start_date, start_time, duration_min, default_cleaner_id)
select id, 'ED weekly', 'weekly', current_setting('t.dow1')::smallint, current_setting('t.today')::date - 14, '09:00', 120,
       pg_temp.uid('ed-a@test')
  from public.properties where address = '5 Edit Rd';

set role authenticated;
select public.generate_recurring_jobs(current_setting('t.today')::date + 56);
select pg_temp.check(pg_temp.future(current_setting('t.dow1')::int) = 8, 'setup: 8 weekly jobs ahead');

-- A past occurrence, and four future jobs with something the owner or a cleaner did to them.
reset role;
insert into public.jobs (property_id, title, scheduled_start, scheduled_end, recurrence_id, occurrence_date, status)
select property_id, title, now() - interval '3 days', now() - interval '3 days' + interval '2 hours', id,
       current_setting('t.today')::date - 3, 'completed'
  from public.recurrences where id = pg_temp.rec();
create temp table ed_jobs as
  select id, row_number() over (order by scheduled_start) as n from public.jobs
   where recurrence_id = pg_temp.rec() and scheduled_start > now();
grant select on ed_jobs to authenticated;
update public.jobs set client_note = 'Gate code changed' where id = (select id from ed_jobs where n = 1);
insert into public.job_assignments (job_id, cleaner_id) select id, pg_temp.uid('ed-c@test') from ed_jobs where n = 2;
insert into public.job_messages (job_id, sender_id, body) select id, pg_temp.uid('owner@test'), 'see you then' from ed_jobs where n = 3;
set role authenticated;
select public.set_job_times((select id from ed_jobs where n = 4),
                            (select scheduled_start + interval '1 hour' from public.jobs where id = (select id from ed_jobs where n = 4)),
                            (select scheduled_end + interval '1 hour' from public.jobs where id = (select id from ed_jobs where n = 4)));

-- ── Access ──
select pg_temp.check(not has_function_privilege('anon', 'public.delete_client(uuid)', 'execute')
                     and not has_function_privilege('anon', 'public.set_recurrence_active(uuid, boolean)', 'execute')
                     and not has_function_privilege('authenticated', 'public.drop_unworked_jobs(uuid)', 'execute')
                     and not has_function_privilege('authenticated', 'public.refill_recurring_jobs()', 'execute'),
  'anon cannot call the edit functions; the internal helpers are not callable from the API');
select pg_temp.act_as('ed-a@test');
select pg_temp.expect_error('select public.set_recurrence_active(pg_temp.rec(), false)', 'a cleaner cannot pause a schedule', 'owner only');
select pg_temp.expect_error('select public.delete_recurrence(pg_temp.rec())', 'a cleaner cannot delete a schedule', 'owner only');
select pg_temp.expect_error(pg_temp.upd(1, '10:00', 'ed-a@test'), 'a cleaner cannot edit a schedule', 'owner only');
select pg_temp.expect_error('select public.set_job_times((select id from ed_jobs where n = 5), now() + interval ''1 day'', now() + interval ''25 hours'')',
  'a cleaner cannot move a job', 'owner only');
select pg_temp.expect_error('select public.delete_property((select id from public.properties where address = ''5 Edit Rd''))',
  'a cleaner cannot delete a property', 'owner only');
select pg_temp.act_as('owner@test');

-- ── update_recurrence ──
select pg_temp.check((public.update_recurrence(pg_temp.rec(), 'ED weekly', 'weekly', current_setting('t.dow1')::smallint, null,
                                               '09:00', 120, 1::smallint, pg_temp.uid('ed-a@test'), null, null, null, null)
                      ->> 'removed')::int = 0
                     and (select count(*) from public.jobs j join ed_jobs e on e.id = j.id) = 8,
  'saving an unchanged schedule leaves its jobs alone');
select pg_temp.expect_error(pg_temp.upd(1, '10:00', 'ed-a@test', current_setting('t.today')::date - 30),
  'the end date cannot be before the start', '%end date%');

select set_config('t.r', (select (r)::text from (select public.update_recurrence(pg_temp.rec(), 'ED edited', 'weekly',
         current_setting('t.dow2')::smallint, null, '10:00', 120, 1::smallint, pg_temp.uid('ed-b@test'), null, null,
         9000, null) as r) x), false);
select pg_temp.check((current_setting('t.r')::jsonb ->> 'removed')::int = 4 and (current_setting('t.r')::jsonb ->> 'kept')::int = 4
                     and (current_setting('t.r')::jsonb ->> 'added')::int >= 8,
  'edit: 4 unworked jobs removed, 4 kept, the new rule generated');
select pg_temp.check(pg_temp.future(current_setting('t.dow2')::int) = 8
                     and pg_temp.future(current_setting('t.dow1')::int) = 4,
  'edit: 8 jobs on the new weekday; the noted, hand-assigned, chatted and moved jobs stay on the old one');
select pg_temp.check((select count(*) from ed_jobs e join public.jobs j on j.id = e.id) = 4
                     and (select count(*) from public.jobs where id = (select id from ed_jobs where n = 4)) = 1,
  'edit: exactly the four touched jobs survive, the moved one included');
select pg_temp.check(not exists (
    select 1 from public.jobs j where j.recurrence_id = pg_temp.rec() and j.scheduled_start > now()
       and extract(dow from (j.scheduled_start at time zone public.org_timezone())) = current_setting('t.dow2')::int
       and ((j.scheduled_start at time zone public.org_timezone())::time <> '10:00' or j.title <> 'ED edited'
            or j.price_cents <> 9000
            or not exists (select 1 from public.job_assignments a where a.job_id = j.id and a.cleaner_id = pg_temp.uid('ed-b@test'))
            or exists (select 1 from public.job_assignments a where a.job_id = j.id and a.cleaner_id = pg_temp.uid('ed-a@test')))),
  'edit: regenerated jobs have the new time, title, price and cleaner');
select pg_temp.check((select status from public.jobs where recurrence_id = pg_temp.rec() and scheduled_start < now()) = 'completed',
  'edit: past jobs are untouched');

-- ── Pause and resume ──
select set_config('t.r', public.set_recurrence_active(pg_temp.rec(), false)::text, false);
select pg_temp.check((current_setting('t.r')::jsonb ->> 'removed')::int = 8 and (current_setting('t.r')::jsonb ->> 'kept')::int = 4
                     and not (select active from public.recurrences where id = pg_temp.rec()),
  'pause: unworked future jobs removed, touched ones kept');
select public.generate_recurring_jobs(current_setting('t.today')::date + 56);
select pg_temp.check(pg_temp.future(current_setting('t.dow2')::int) = 0, 'pause: generating adds nothing for a paused schedule');
select pg_temp.check((public.update_recurrence(pg_temp.rec(), 'ED edited', 'weekly', current_setting('t.dow2')::smallint, null,
                                               '11:00', 120, 1::smallint, pg_temp.uid('ed-b@test'), null, null, 9000, null)
                      ->> 'added')::int = 0
                     and pg_temp.future(current_setting('t.dow2')::int) = 0,
  'editing a paused schedule generates nothing');
select set_config('t.r', public.set_recurrence_active(pg_temp.rec(), true)::text, false);
select pg_temp.check(pg_temp.future(current_setting('t.dow2')::int) = 8
                     and (select active from public.recurrences where id = pg_temp.rec()),
  'resume: the schedule fills 8 weeks again');

-- ── set_job_times ──
select pg_temp.check((select rescheduled_at is not null from public.jobs where id = (select id from ed_jobs where n = 4)),
  'set_job_times stamps rescheduled_at');
select pg_temp.expect_error('select public.set_job_times((select id from ed_jobs where n = 1), now() + interval ''2 days'', now() + interval ''2 days'')',
  'the end must be after the start', '%end must be after%');
select pg_temp.expect_error('select public.set_job_times((select id from ed_jobs where n = 1), now() + interval ''2 days'', now() + interval ''3 days 1 hour'')',
  'at most 24 hours', '%24 hours%');
select pg_temp.expect_error(format('select public.set_job_times(%L, now(), now() + interval ''1 hour'')',
                                   (select id from public.jobs where recurrence_id = pg_temp.rec() and status = 'completed')),
  'a completed job cannot move', '%completed%');
select public.set_job_times((select id from ed_jobs where n = 1), '2030-01-02 14:00+00', '2030-01-02 16:30+00');
select pg_temp.check((select scheduled_start = '2030-01-02 14:00+00' and scheduled_end = '2030-01-02 16:30+00'
                        and recurrence_id = pg_temp.rec()
                        from public.jobs where id = (select id from ed_jobs where n = 1)),
  'set_job_times moves the job and keeps its schedule link');

-- ── delete_recurrence ──
select set_config('t.r', public.delete_recurrence(pg_temp.rec())::text, false);
select pg_temp.check((current_setting('t.r')::jsonb ->> 'removed')::int = 8 and (current_setting('t.r')::jsonb ->> 'kept')::int = 4
                     and pg_temp.rec() is null,
  'delete: schedule gone, unworked jobs removed, touched ones counted as kept');
select pg_temp.check((select count(*) from ed_jobs e join public.jobs j on j.id = e.id where j.recurrence_id is null) = 4
                     and exists (select 1 from public.jobs j join public.properties p on p.id = j.property_id
                                  where p.address = '5 Edit Rd' and j.status = 'completed'),
  'delete: kept and past jobs stay, unlinked');

-- ── delete_property / delete_client ──
select pg_temp.expect_error('select public.delete_property((select id from public.properties where address = ''5 Edit Rd''))',
  'a property with jobs cannot be deleted', 'This property has 5 jobs%');
select pg_temp.expect_error('select public.delete_client((select id from public.clients where name = ''ED Client''))',
  'a client with jobs cannot be deleted', 'This client has 5 jobs%');
select pg_temp.expect_error('delete from public.properties where address = ''5 Edit Rd''',
  'a direct delete cannot cascade away a property''s jobs', '%violates%foreign key constraint%');

insert into public.clients (name, email) values ('ED Empty', 'ed-empty@test'), ('ED Quoted', null), ('ED Portal', 'ed-portal@test');
insert into public.properties (client_id, label, address)
select id, 'Home', a from public.clients, (values ('6 Edit Rd'), ('7 Edit Rd')) v(a) where name = 'ED Empty';
insert into public.recurrences (property_id, title, freq, weekday, start_date, start_time, active)
select id, 'ED spare', 'weekly', 1, current_setting('t.today')::date, '09:00', false from public.properties where address = '7 Edit Rd';
select public.create_quote((select id from public.clients where name = 'ED Quoted'), null);
reset role;
update public.clients set profile_id = pg_temp.uid('ed-portal@test') where name = 'ED Portal';
set role authenticated;

select pg_temp.expect_error('select public.delete_client((select id from public.clients where name = ''ED Quoted''))',
  'a client with a quote cannot be deleted', 'This client has 1 quote;%');
select pg_temp.expect_error('select public.delete_client((select id from public.clients where name = ''ED Portal''))',
  'a client with a portal login cannot be deleted', 'This client has a portal login;%');
select public.delete_property((select id from public.properties where address = '7 Edit Rd'));
select pg_temp.check(not exists (select 1 from public.properties where address = '7 Edit Rd')
                     and not exists (select 1 from public.recurrences where title = 'ED spare'),
  'a property without jobs is deleted with its schedules');
select public.delete_client((select id from public.clients where name = 'ED Empty'));
select pg_temp.check(not exists (select 1 from public.clients where name = 'ED Empty')
                     and not exists (select 1 from public.properties where address = '6 Edit Rd'),
  'a client without history is deleted with its properties');
select pg_temp.expect_error('select public.delete_client(gen_random_uuid())', 'an unknown client is refused', 'client not found');

reset role;
select pg_temp.act_as('');
rollback;

\echo 'ALL EDIT SCHEDULE CHECKS PASSED'
