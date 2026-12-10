-- Role and access-rule checks for the Phase 1 migration. Every check raises on failure,
-- so psql -v ON_ERROR_STOP=1 exits non-zero if anything is wrong.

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
set client_min_messages = notice;

-- ── Signups get the right roles ──
insert into auth.users (email, raw_user_meta_data) values ('owner@test', '{"full_name":"Olive Owner"}');
insert into auth.users (email) values ('cleaner1@test'), ('cleaner2@test');
select pg_temp.check((select role from profiles where email = 'owner@test') = 'owner', 'first signup becomes owner');
select pg_temp.check((select full_name from profiles where email = 'owner@test') = 'Olive Owner', 'full_name copied from signup metadata');
select pg_temp.check((select role from profiles where email = 'cleaner1@test') = 'pending', 'later signups are pending');

-- ── Owner sets up data ──
set role authenticated;
select pg_temp.act_as('owner@test');

update profiles set role = 'cleaner' where email in ('cleaner1@test', 'cleaner2@test');
select pg_temp.check((select count(*) from profiles where role = 'cleaner') = 2, 'owner promotes pending users to cleaner');

insert into clients (name, email) values ('Alice Client', 'alice@test'), ('Bob Client', 'bob@test');
insert into properties (client_id, label, address)
  select id, 'Home', name || ' street' from clients;

insert into checklist_templates (name) values ('Standard clean');
insert into checklist_template_items (template_id, position, label)
  select id, p, l from checklist_templates,
    (values (1, 'Kitchen'), (2, 'Bathrooms'), (3, 'Floors')) v(p, l);

-- Weekly for Alice on today's weekday, assigned to cleaner1; biweekly for Bob, unassigned.
insert into recurrences (property_id, title, freq, weekday, start_date, start_time, duration_min,
                         checklist_template_id, default_cleaner_id)
select p.id, 'Weekly clean', 'weekly', extract(dow from current_date)::smallint, current_date, '09:00', 180,
       (select id from checklist_templates), (select id from profiles where email = 'cleaner1@test')
  from properties p join clients c on c.id = p.client_id where c.name = 'Alice Client';

insert into recurrences (property_id, title, freq, weekday, start_date, start_time)
select p.id, 'Biweekly clean', 'biweekly', extract(dow from current_date)::smallint, current_date, '13:00'
  from properties p join clients c on c.id = p.client_id where c.name = 'Bob Client';

insert into recurrences (property_id, title, freq, day_of_month, start_date, start_time)
select p.id, 'Monthly deep clean', 'monthly', 15, current_date, '10:00'
  from properties p join clients c on c.id = p.client_id where c.name = 'Bob Client';

-- 35 days ahead inclusive covers 6 matching weekdays (days 0,7,14,21,28,35).
select pg_temp.check(generate_recurring_jobs(current_date + 35) > 0, 'generate_recurring_jobs inserts jobs');
select pg_temp.check((select count(*) from jobs where title = 'Weekly clean') = 6, 'weekly: 6 jobs in 36 days');
select pg_temp.check((select count(*) from jobs where title = 'Biweekly clean') = 3, 'biweekly: 3 jobs in 36 days');
select pg_temp.check(
  (select array_agg(occurrence_date - current_date order by occurrence_date) from jobs where title = 'Biweekly clean')
  = array[0, 14, 28], 'biweekly lands on days 0, 14, 28');
select pg_temp.check(
  (select count(*) from jobs where title = 'Monthly deep clean') between 1 and 2
  and (select bool_and(extract(day from occurrence_date) = 15) from jobs where title = 'Monthly deep clean'),
  'monthly lands only on the 15th');
select pg_temp.check(
  (select bool_and(scheduled_start = (occurrence_date + time '09:00') at time zone 'America/Toronto'
                   and scheduled_end - scheduled_start = interval '180 minutes')
     from jobs where title = 'Weekly clean'),
  'job times are 09:00 Toronto local, 180 minutes long');
select pg_temp.check(generate_recurring_jobs(current_date + 35) = 0, 're-running generation adds nothing');
select pg_temp.check(
  (select count(*) from job_checklist_items i join jobs j on j.id = i.job_id where j.title = 'Weekly clean') = 18,
  'template copied into each weekly job (6 x 3 items)');
select pg_temp.check(
  (select count(*) from job_assignments a join jobs j on j.id = a.job_id where j.title = 'Weekly clean') = 6,
  'default cleaner assigned to each weekly job');

-- One-off job via create_job: job + cleaner + checklist in one call.
select set_config('test.moveout_job', create_job(
     (select p.id from properties p join clients c on c.id = p.client_id where c.name = 'Bob Client'),
     'Move-out clean', now() + interval '2 days', now() + interval '2 days 4 hours', '  ',
     array[(select id from profiles where email = 'cleaner2@test')],
     (select id from checklist_templates))::text, false);
select pg_temp.check(
  (select count(*) from job_checklist_items where job_id = current_setting('test.moveout_job')::uuid) = 3,
  'create_job copies the template checklist');
select pg_temp.check(
  (select notes is null and exists (select 1 from job_assignments a join profiles p on p.id = a.cleaner_id
                                    where a.job_id = jobs.id and p.email = 'cleaner2@test')
     from jobs where title = 'Move-out clean'),
  'create_job assigns cleaner2 and blanks whitespace notes');
do $$ begin
  perform create_job((select id from properties limit 1), 'Bad', now(), now() + interval '1 hour', null,
                     array[(select id from profiles where email = 'owner@test')], null);
  raise exception 'FAIL: create_job assigned a non-cleaner';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   create_job rejects assigning a non-cleaner (%)', sqlerrm;
end $$;
select pg_temp.check((select count(*) from jobs where title = 'Bad') = 0, 'rejected create_job left no partial job');

-- ── Clients created after their record exists get linked ──
reset role;
insert into auth.users (email) values ('ALICE@test');
select pg_temp.check((select role from profiles where email = 'ALICE@test') = 'client', 'client signup matched by email, case-insensitive');
select pg_temp.check((select profile_id is not null from clients where name = 'Alice Client'), 'client record linked to login');

-- ── Pending users see nothing and cannot promote themselves ──
insert into auth.users (email) values ('stranger@test');
set role authenticated;
select pg_temp.act_as('stranger@test');
select pg_temp.check((select count(*) from jobs) = 0, 'pending user sees no jobs');
select pg_temp.check((select count(*) from clients) = 0, 'pending user sees no clients');
select pg_temp.check((select count(*) from profiles) = 1, 'pending user sees only own profile');
do $$ begin
  update profiles set role = 'owner' where id = auth.uid();
  raise exception 'FAIL: pending user promoted themselves';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   pending user cannot change own role (%)', sqlerrm;
end $$;
update profiles set phone = '555-0100' where id = auth.uid();
select pg_temp.check((select phone from profiles where id = auth.uid()) = '555-0100', 'user can edit own phone');

-- ── Cleaners see only assigned work ──
select pg_temp.act_as('cleaner1@test');
select pg_temp.check((select count(*) from jobs) = 6, 'cleaner1 sees exactly their 6 assigned jobs');
-- Since the field-guides migration cleaners read no client rows; cleaner_clients() gives name (+ phone if shared).
select pg_temp.check((select count(*) from clients) = 0, 'cleaner1 cannot read client rows directly');
select pg_temp.check((select count(*) from cleaner_clients()) = 1 and (select name from cleaner_clients()) = 'Alice Client',
                     'cleaner1 gets only Alice''s name');
select pg_temp.check((select count(*) from properties) = 1, 'cleaner1 sees only Alice''s property');
select pg_temp.check((select count(*) from job_checklist_items) = 18, 'cleaner1 sees checklists of assigned jobs');

with u as (update jobs set notes = 'hacked' returning 1) select pg_temp.check((select count(*) from u) = 0, 'cleaner cannot update jobs directly');
with u as (update job_checklist_items set label = 'hacked' returning 1) select pg_temp.check((select count(*) from u) = 0, 'cleaner cannot edit checklist labels directly');

-- Since phase 2 cleaners start work by checking in (property has no location, so no geofence applies).
select pg_temp.check(
  (select (check_in((select id from jobs order by scheduled_start limit 1), 43.0, -79.0, 10) ->> 'ok')::boolean),
  'cleaner starts assigned job by checking in');
select pg_temp.check(
  (select started_at is not null and status = 'in_progress' from jobs order by scheduled_start limit 1),
  'check-in stamps started_at and sets in_progress');
select pg_temp.check(
  (select (set_checklist_item((select i.id from job_checklist_items i join jobs j on j.id = i.job_id
                               order by j.scheduled_start, i.position limit 1), true)).done_by = auth.uid()),
  'cleaner ticks checklist item; done_by is them');
select pg_temp.check(
  (select (set_job_status((select id from jobs order by scheduled_start limit 1), 'completed')).completed_at is not null),
  'cleaner completes job; completed_at stamped');

do $$ begin
  perform set_job_status((select id from jobs order by scheduled_start offset 1 limit 1), 'cancelled');
  raise exception 'FAIL: cleaner cancelled a job';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   cleaner cannot cancel (%)', sqlerrm;
end $$;

-- Grab one of Bob's job ids as owner so cleaner1 can try to touch it.
select pg_temp.act_as('owner@test');
select set_config('test.bob_job', id::text, false) from jobs where title = 'Biweekly clean' limit 1;
select pg_temp.act_as('cleaner1@test');
do $$ begin
  perform set_job_status(current_setting('test.bob_job')::uuid, 'in_progress');
  raise exception 'FAIL: cleaner changed an unassigned job';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   cleaner cannot touch unassigned job (%)', sqlerrm;
end $$;

select pg_temp.act_as('cleaner2@test');
select pg_temp.check((select count(*) from jobs) = 1 and (select title from jobs) = 'Move-out clean', 'cleaner2 sees only the job create_job assigned');

-- ── Clients see only their own jobs ──
select pg_temp.act_as('ALICE@test');
select pg_temp.check((select count(*) from jobs) = 6, 'Alice sees her 6 jobs');
select pg_temp.check((select count(*) from clients) = 1, 'Alice sees only her client record');
select pg_temp.check((select count(*) from job_checklist_items) = 18, 'Alice sees her job checklists');
with u as (update jobs set status = 'cancelled' returning 1) select pg_temp.check((select count(*) from u) = 0, 'client cannot update jobs');
do $$ begin
  perform set_job_status((select id from jobs limit 1), 'completed');
  raise exception 'FAIL: client changed job status';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   client cannot change job status (%)', sqlerrm;
end $$;
do $$ begin
  perform generate_recurring_jobs(current_date + 7);
  raise exception 'FAIL: client generated jobs';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   client cannot generate jobs (%)', sqlerrm;
end $$;

-- ── Owner cannot demote themselves ──
select pg_temp.act_as('owner@test');
do $$ begin
  update profiles set role = 'cleaner' where id = auth.uid();
  raise exception 'FAIL: owner demoted themselves';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'ok   owner cannot demote themselves (%)', sqlerrm;
end $$;

-- ── Anonymous callers cannot reach anything ──
reset role;
set role anon;
select pg_temp.act_as('');
select pg_temp.check((select count(*) from jobs) = 0, 'anon sees no jobs');
do $$ begin
  perform set_job_status(gen_random_uuid(), 'completed');
  raise exception 'FAIL: anon executed set_job_status';
exception when insufficient_privilege then
  raise notice 'ok   anon cannot execute RPCs (%)', sqlerrm;
end $$;

reset role;
\echo 'ALL CHECKS PASSED'
