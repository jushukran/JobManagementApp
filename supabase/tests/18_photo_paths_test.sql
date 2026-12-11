-- Photo names with an org prefix (phase 5): <org_id>/<job_id>/<file>, old <job_id>/<file> still valid.
-- Runs after 17 and reuses the fixture (org A = default org, chat-c1@test assigned there; org B = b0000000-…).
-- Everything below is rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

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

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
end $$;

begin;
select pg_temp.act_as('');
create temp table k (key text primary key, v text);
insert into k values ('a', public.default_org_id()::text), ('b', 'b0000000-0000-4000-8000-000000000000');
insert into k select 'job_a', j.id::text from public.jobs j
  join public.job_assignments ja on ja.job_id = j.id join public.profiles p on p.id = ja.cleaner_id
 where p.email = 'chat-c1@test' and j.org_id = public.default_org_id() limit 1;
insert into k select 'job_b', id::text from public.jobs where org_id = 'b0000000-0000-4000-8000-000000000000' limit 1;
grant select on k to authenticated;
create function pg_temp.v(p text) returns text language sql security definer as $$ select v from k where key = p $$;
grant execute on function pg_temp.v(text) to authenticated;
-- Let chat-c1 photograph their job.
update public.properties set photo_rule = 'allowed'
 where id = (select property_id from public.jobs where id = pg_temp.v('job_a')::uuid);
set client_min_messages = notice;

-- ───────────────────────── Names ─────────────────────────

select pg_temp.check(public.job_id_from_path(pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/after-1.jpg')
                     = pg_temp.v('job_a')::uuid, 'new form: the job is the second segment');
select pg_temp.check(public.job_id_from_path(pg_temp.v('job_a') || '/after-1.jpg') = pg_temp.v('job_a')::uuid,
                     'old form: the job is the first segment');
select pg_temp.check(public.job_id_from_path('not-a-uuid/x/y.jpg') is null
                     and public.job_id_from_path('x.jpg') is null, 'malformed names map to no job');

-- ───────────────────────── Uploads ─────────────────────────

set role authenticated;
select pg_temp.act_as('owner@test');
insert into storage.objects (bucket_id, name)
  values ('job-photos', pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/owner-new.jpg');
select pg_temp.check(true, 'the owner uploads into <own org>/<own job>/');
select pg_temp.expect_error(
  format('insert into storage.objects (bucket_id, name) values (''job-photos'', %L)',
         pg_temp.v('b') || '/' || pg_temp.v('job_a') || '/wrong-org.jpg'),
  'a file cannot be filed under another org''s folder');
select pg_temp.expect_error(
  format('insert into storage.objects (bucket_id, name) values (''job-photos'', %L)',
         pg_temp.v('a') || '/' || pg_temp.v('job_b') || '/other-job.jpg'),
  'a file cannot name another org''s job');
insert into storage.objects (bucket_id, name) values ('job-photos', pg_temp.v('job_a') || '/owner-old.jpg');
select pg_temp.check(true, 'old-form uploads still work during the transition');

select pg_temp.act_as('chat-c1@test');
insert into storage.objects (bucket_id, name)
  values ('job-photos', pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/cleaner-new.jpg');
select pg_temp.check(true, 'an assigned cleaner uploads into the new form');
select pg_temp.expect_error(
  format('insert into storage.objects (bucket_id, name) values (''job-photos'', %L)',
         pg_temp.v('b') || '/' || pg_temp.v('job_a') || '/cleaner-wrong.jpg'),
  'a cleaner cannot use another org''s prefix');

-- ───────────────────────── Reads and deletes ─────────────────────────

select pg_temp.act_as('owner@test');
select pg_temp.check((select count(*) from storage.objects
                       where name like pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/%') = 2,
                     'the owner reads their org''s new-form photos');
select pg_temp.act_as('ownerb@test');
select pg_temp.check(not exists (select 1 from storage.objects where name like pg_temp.v('a') || '/%'),
                     'another org''s owner reads none of them');
with d as (delete from storage.objects where name like pg_temp.v('a') || '/%' returning 1)
select pg_temp.check((select count(*) from d) = 0, 'another org''s owner deletes none of them');
reset role;

-- ───────────────────────── job_photos rows ─────────────────────────

select pg_temp.act_as('');
insert into public.job_photos (org_id, job_id, kind, storage_path, taken_by)
select public.default_org_id(), pg_temp.v('job_a')::uuid, 'after',
       pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/owner-new.jpg', id
  from public.profiles where email = 'owner@test';
select pg_temp.check(true, 'a job_photos row takes a new-form path');
select pg_temp.expect_error(
  format('insert into public.job_photos (org_id, job_id, kind, storage_path) values (%L, %L, ''after'', %L)',
         pg_temp.v('a'), pg_temp.v('job_a'), pg_temp.v('b') || '/' || pg_temp.v('job_a') || '/x.jpg'),
  'a job_photos path with another org''s prefix is refused');
select pg_temp.expect_error(
  format('insert into public.job_photos (org_id, job_id, kind, storage_path) values (%L, %L, ''after'', %L)',
         pg_temp.v('a'), pg_temp.v('job_a'), pg_temp.v('a') || '/' || pg_temp.v('job_b') || '/x.jpg'),
  'a job_photos path naming another job is refused');

-- ───────────────────────── Retention ─────────────────────────

update storage.objects set created_at = now() - interval '200 days'
 where name = pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/cleaner-new.jpg';
select pg_temp.check(pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/cleaner-new.jpg' = any (public.purge_old_job_photos()),
                     'the purge finds expired new-form files');
select pg_temp.check(not (pg_temp.v('a') || '/' || pg_temp.v('job_a') || '/owner-new.jpg' = any (public.purge_old_job_photos())),
                     'and leaves fresh ones');

rollback;

\echo 'ALL PHOTO PATH CHECKS PASSED'
