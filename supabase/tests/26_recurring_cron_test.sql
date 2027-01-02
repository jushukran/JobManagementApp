-- Recurring cron: extend_recurring_jobs fills every active schedule 8 weeks ahead across orgs, in each org's time
-- zone, with explicit org_id; skips paused schedules and lapsed orgs; is idempotent and leaves nothing for the
-- owner's generate_recurring_jobs to add. Uses the real clock (the owner twin has no p_now). Rolled back.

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

-- The business's day. The server's own (current_date, UTC in CI and live) is already tomorrow in the evening.
create function pg_temp.today() returns date language sql stable as $$ select (now() at time zone 'America/Toronto')::date $$;

create function pg_temp.jobs_of(p_title text) returns bigint language sql as $$
  select count(*) from public.jobs j join public.recurrences r on r.id = j.recurrence_id where r.title = p_title
$$;

begin;
set client_min_messages = notice;

-- ── Setup (as the database owner) ──
select pg_temp.act_as('');
insert into auth.users (email) values ('rc-a@test'), ('rc-gone@test'), ('rc-v@test');
select pg_temp.act_as('owner@test');
update public.profiles set role = 'cleaner' where email in ('rc-a@test', 'rc-gone@test');
update public.org_members set deactivated_at = now()
 where user_id = (select id from public.profiles where email = 'rc-gone@test');

insert into public.checklist_templates (name) values ('RC list');
insert into public.checklist_template_items (template_id, position, label)
select id, p, l from public.checklist_templates, (values (1, 'Dust'), (2, 'Mop')) v(p, l) where name = 'RC list';
insert into public.clients (name) values ('RC Client');
insert into public.properties (client_id, label, address) select id, 'Home', '4 Cron Rd' from public.clients where name = 'RC Client';

-- Org #1: weekly with a cleaner and checklist; one whose default cleaner is deactivated; one paused.
insert into public.recurrences (property_id, title, freq, weekday, start_date, start_time, duration_min,
                                checklist_template_id, default_cleaner_id, active)
select p.id, v.t, 'weekly', 2, pg_temp.today() - 30, '09:00', 120,
       (select id from public.checklist_templates where name = 'RC list'),
       (select id from public.profiles where email = v.who), v.is_on
  from public.properties p,
       (values ('RC-weekly', 'rc-a@test', true), ('RC-gone', 'rc-gone@test', true),
               ('RC-paused', 'rc-a@test', false)) v(t, who, is_on)
 where p.address = '4 Cron Rd';

-- Org V (Vancouver, fresh trial): a weekly schedule with its own cleaner. Org L: trial long lapsed.
insert into public.organizations (id, slug, name, timezone) values
  ('00000000-0000-4000-8000-0000000000c1', 'rc-van', 'RC Van', 'America/Vancouver'),
  ('00000000-0000-4000-8000-0000000000c2', 'rc-lapsed', 'RC Lapsed', 'America/Toronto');
update public.org_subscriptions set status = 'trialing', trial_ends_at = now() - interval '30 days'
 where org_id = '00000000-0000-4000-8000-0000000000c2';
insert into public.org_members (org_id, user_id, role)
select '00000000-0000-4000-8000-0000000000c1', id, 'cleaner' from public.profiles where email = 'rc-v@test';
insert into public.clients (org_id, name) values
  ('00000000-0000-4000-8000-0000000000c1', 'RC Van Client'), ('00000000-0000-4000-8000-0000000000c2', 'RC Lapsed Client');
insert into public.properties (org_id, client_id, label, address)
select org_id, id, 'Home', name || ' address' from public.clients where name in ('RC Van Client', 'RC Lapsed Client');
insert into public.recurrences (org_id, property_id, title, freq, weekday, start_date, start_time, duration_min,
                                default_cleaner_id)
select p.org_id, p.id, v.t, 'weekly', 4, pg_temp.today() - 30, '09:00', 90,
       case when v.t = 'RC-van' then (select id from public.profiles where email = 'rc-v@test') end
  from public.properties p join (values ('RC Van Client address', 'RC-van'), ('RC Lapsed Client address', 'RC-lapsed'))
       v(a, t) on v.a = p.address;

-- ── Access ──
select pg_temp.check(
  not has_function_privilege('authenticated', 'public.extend_recurring_jobs(integer, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.extend_recurring_jobs(integer, timestamptz)', 'execute')
  and not has_function_privilege('cleanops_definer', 'public.extend_recurring_jobs(integer, timestamptz)', 'execute'),
  'only the service role / cron can extend schedules');

-- ── Run as cron does (no user, no current org) ──
select pg_temp.act_as('');
create temp table rc_run as select public.extend_recurring_jobs() as n;

-- Tuesdays from today through today + 56 days: 8 or 9 depending on today's weekday.
select pg_temp.check(pg_temp.jobs_of('RC-weekly') =
  (select count(*) from generate_series(pg_temp.today(), pg_temp.today() + 56, interval '1 day') d
    where extract(dow from d) = 2),
  'a weekly schedule is filled 8 weeks ahead');
select pg_temp.check((select n from rc_run) >= pg_temp.jobs_of('RC-weekly') + pg_temp.jobs_of('RC-gone')
                                               + pg_temp.jobs_of('RC-van'),
  'the run reports the jobs it added');
select pg_temp.check(
  (select bool_and(j.scheduled_end - j.scheduled_start = interval '2 hours'
                   and (j.scheduled_start at time zone 'America/Toronto')::time = '09:00'
                   and extract(dow from j.scheduled_start at time zone 'America/Toronto') = 2
                   and j.org_id = public.default_org_id())
     from public.jobs j join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-weekly'),
  'org #1 jobs: 09:00 Toronto on Tuesdays, 2 h, in org #1');
select pg_temp.check(
  (select count(*) from public.job_assignments a join public.jobs j on j.id = a.job_id
     join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-weekly') = pg_temp.jobs_of('RC-weekly')
  and (select count(*) from public.job_checklist_items c join public.jobs j on j.id = c.job_id
         join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-weekly') = 2 * pg_temp.jobs_of('RC-weekly'),
  'each job gets the default cleaner and the checklist');
select pg_temp.check(pg_temp.jobs_of('RC-gone') > 0
  and not exists (select 1 from public.job_assignments a join public.jobs j on j.id = a.job_id
                    join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-gone'),
  'a deactivated default cleaner is not assigned; the jobs are still created');
select pg_temp.check(pg_temp.jobs_of('RC-paused') = 0, 'a paused schedule gets no jobs');
select pg_temp.check(pg_temp.jobs_of('RC-lapsed') = 0, 'a lapsed org gets no jobs');
select pg_temp.check(
  pg_temp.jobs_of('RC-van') > 0
  and (select bool_and(j.org_id = '00000000-0000-4000-8000-0000000000c1'
                       and (j.scheduled_start at time zone 'America/Vancouver')::time = '09:00'
                       and j.scheduled_end - j.scheduled_start = interval '90 minutes')
         from public.jobs j join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-van')
  and (select bool_and(a.org_id = '00000000-0000-4000-8000-0000000000c1')
         from public.job_assignments a join public.jobs j on j.id = a.job_id
         join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-van')
  and (select count(*) from public.job_assignments a join public.jobs j on j.id = a.job_id
         join public.recurrences r on r.id = j.recurrence_id where r.title = 'RC-van') = pg_temp.jobs_of('RC-van'),
  'another org: its own org_id and time zone (09:00 Vancouver), its own cleaner');

select pg_temp.check(public.extend_recurring_jobs() = 0, 'a second run adds nothing');

-- The owner's twin finds nothing left to add in org #1 (same occurrences, same horizon).
set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.check(public.generate_recurring_jobs(pg_temp.today() + 56) = 0,
  'after the cron run, the owner''s Fill next 8 weeks adds nothing');
reset role;
select pg_temp.act_as('');

rollback;

\echo 'ALL RECURRING CRON CHECKS PASSED'
