-- Photo retention: 30 days for home jobs; 90 for commercial/short-term properties or jobs with a problem
-- report; deleted jobs' leftover files at 30. Rows are deleted, expired file names returned for the Storage
-- API. Runs after 11 in the same database.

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

-- One job per property kind, plus a home job with a problem report and one with nothing.
create function pg_temp.job(p_title text) returns uuid language sql as $$
  select id from public.jobs where title = p_title
$$;
-- A photo row and its file, uploaded p_days ago.
create function pg_temp.photo(p_job text, p_file text, p_days integer) returns void language sql as $$
  insert into public.job_photos (job_id, kind, storage_path, created_at)
    values (pg_temp.job(p_job), 'after', pg_temp.job(p_job) || '/' || p_file, now() - make_interval(days => p_days));
  insert into storage.objects (bucket_id, name, owner_id, created_at)
    values ('job-photos', pg_temp.job(p_job) || '/' || p_file, null, now() - make_interval(days => p_days));
$$;
set client_min_messages = notice;

-- ── Setup ──
insert into clients (name, email) values ('Rita Retain', 'retain-client@test');
insert into properties (client_id, label, address, kind)
  select id, v.label, v.addr, v.kind::public.property_kind
  from clients, (values ('Home', '1 Keep St', 'home'), ('Shop', '2 Keep St', 'commercial'),
                        ('Bnb', '3 Keep St', 'short_term')) v(label, addr, kind)
  where email = 'retain-client@test';
insert into jobs (property_id, title, scheduled_start, scheduled_end)
  select p.id, v.title, now() - interval '100 days', now() - interval '100 days' + interval '2 hours'
  from properties p join (values ('1 Keep St', 'R home'), ('1 Keep St', 'R home issue'),
                                 ('2 Keep St', 'R commercial'), ('3 Keep St', 'R airbnb'),
                                 ('1 Keep St', 'R doomed')) v(addr, title) on v.addr = p.address;
insert into job_issues (job_id, kind, note) values (pg_temp.job('R home issue'), 'damage', 'scratched floor');

select pg_temp.photo('R home', 'h29.jpg', 29);
select pg_temp.photo('R home', 'h31.jpg', 31);
select pg_temp.photo('R home issue', 'i31.jpg', 31);
select pg_temp.photo('R home issue', 'i91.jpg', 91);
select pg_temp.photo('R commercial', 'c89.jpg', 89);
select pg_temp.photo('R commercial', 'c91.jpg', 91);
select pg_temp.photo('R airbnb', 'a60.jpg', 60);
select pg_temp.photo('R airbnb', 'a91.jpg', 91);
select pg_temp.photo('R doomed', 'd31.jpg', 31);
select pg_temp.photo('R doomed', 'd29.jpg', 29);
-- Deleting the job cascades its rows but leaves the files.
select set_config('t.doomed', pg_temp.job('R doomed')::text, false);
delete from jobs where title = 'R doomed';
-- A malformed name has no job: the 30-day default applies.
insert into storage.buckets (id, name) values ('other-bucket', 'other-bucket');
insert into storage.objects (bucket_id, name, owner_id, created_at)
  values ('job-photos', 'stray.jpg', null, now() - interval '31 days'),
         ('other-bucket', 'x/old.jpg', null, now() - interval '400 days');

-- ── Who can run it ──
select pg_temp.check(not has_function_privilege('authenticated', 'public.purge_old_job_photos(integer)', 'execute')
                     and not has_function_privilege('anon', 'public.purge_old_job_photos(integer)', 'execute'),
                     'retention is not callable by anon or authenticated');
select pg_temp.check(not has_function_privilege('authenticated', 'public.photo_retention_days(uuid)', 'execute')
                     and not has_function_privilege('anon', 'public.photo_retention_days(uuid)', 'execute'),
                     'photo_retention_days is internal');
select pg_temp.check(has_function_privilege('service_role', 'public.purge_old_job_photos(integer)', 'execute'),
                     'service_role (the Edge Function) can run retention');
select set_config('request.jwt.claim.sub', (select id::text from auth.users where email = 'owner@test'), false);
set role authenticated;
select pg_temp.expect_error($q$select public.purge_old_job_photos()$q$, 'even the owner cannot call it directly');
set role anon;
select pg_temp.expect_error($q$select public.purge_old_job_photos()$q$, 'anon cannot call it');
reset role;

-- ── pg_safeupdate: every DELETE in the function has a WHERE (Supabase rejects it otherwise) ──
select pg_temp.check(
  (select count(*) from regexp_matches(regexp_replace(prosrc, '--[^\n]*', '', 'g'), '(\mdelete\s+from\M[^;]*;)', 'gi') m
   where m[1] !~* '\mwhere\M') = 0
  and prosrc ~* '\mdelete\s+from\M',
  'purge_old_job_photos deletes only with a WHERE')
from pg_proc where proname = 'purge_old_job_photos';

-- ── What gets purged ──
set role service_role;
select set_config('t.names', array_to_string(public.purge_old_job_photos(), ','), false);
reset role;

select pg_temp.check((select array_agg(regexp_replace(n, '^.*/', '') order by regexp_replace(n, '^.*/', ''))
                      from unnest(string_to_array(current_setting('t.names'), ',')) n)
                     = '{a91.jpg,c91.jpg,d31.jpg,h31.jpg,i91.jpg,stray.jpg}',
                     'expired files listed: home >30 d, issue/commercial/airbnb >90 d, deleted job >30 d, stray >30 d');
select pg_temp.check(current_setting('t.names') !~ 'old\.jpg', 'other buckets are never touched');
select pg_temp.check((select array_agg(split_part(storage_path, '/', 2) order by split_part(storage_path, '/', 2)) from job_photos
                      where job_id in (pg_temp.job('R home'), pg_temp.job('R home issue'),
                                       pg_temp.job('R commercial'), pg_temp.job('R airbnb')))
                     = '{a60.jpg,c89.jpg,h29.jpg,i31.jpg}',
                     'rows kept: home 29 d, issue 31 d, commercial 89 d, airbnb 60 d');
select pg_temp.check((select count(*) from storage.objects where bucket_id = 'job-photos'
                       and name like pg_temp.job('R home') || '/%') = 2,
                     'the function lists files but leaves deleting them to the Storage API');

-- A list cap is honoured, oldest first.
set role service_role;
select pg_temp.check(array_length(public.purge_old_job_photos(2), 1) = 2, 'p_max caps the list');
select pg_temp.check(split_part((public.purge_old_job_photos(1))[1], '/', 2) in ('a91.jpg', 'c91.jpg', 'i91.jpg'),
                     'oldest file comes first');
reset role;

-- Once the Storage API removes them, a second run finds nothing.
delete from storage.objects where bucket_id = 'job-photos'
  and name = any (string_to_array(current_setting('t.names'), ','));
set role service_role;
select pg_temp.check(cardinality(public.purge_old_job_photos()) = 0, 'second run is a no-op');
reset role;

-- A problem report filed later extends a home job to 90 days.
insert into job_issues (job_id, kind) values (pg_temp.job('R home'), 'other');
update job_photos set created_at = now() - interval '45 days' where storage_path like '%/h29.jpg';
set role service_role;
select pg_temp.check(cardinality(public.purge_old_job_photos()) = 0
                     and exists (select 1 from job_photos where storage_path like '%/h29.jpg'),
                     'home photo with a problem report survives 45 days');
reset role;

\echo 'ALL PHOTO RETENTION CHECKS PASSED'
