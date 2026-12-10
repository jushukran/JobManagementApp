-- Phase 2 checks: geofenced check-in/out, timesheet records, job photos and storage access.
-- Runs after 01_phase1_test.sql in the same database (reuses owner@test and Alice).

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
set client_min_messages = notice;

-- Reference points (Toronto). Property: CN Tower. Expected distances by flat-earth approximation:
--   union:  43.6453, -79.3806  ≈ 600 m   (outside a 150 m fence)
--   n200:   43.6444, -79.3871  ≈ 200 m   (inside once ≥ 50 m GPS error is credited)
--   n300:   43.6453, -79.3871  ≈ 300 m   (outside even with 500 m error: credit caps at 100 m)
--   onsite: 43.6427, -79.3870  ≈  14 m

-- ── Geofence maths ──
select pg_temp.check(distance_m(43.6426, -79.3871, 43.6453, -79.3806) between 580 and 620, 'CN Tower → Union Station ≈ 600 m');
select pg_temp.check(distance_m(43.6426, -79.3871, 43.6444, -79.3871) between 195 and 205, '0.0018° north ≈ 200 m');
select pg_temp.check(distance_m(43.6426, -79.3871, 43.6426, -79.3871) = 0, 'same point = 0 m');
select pg_temp.check(distance_m(43.6426, -79.3871, 43.6453, -79.3806) = distance_m(43.6453, -79.3806, 43.6426, -79.3871), 'distance is symmetric');

-- ── Setup ──
insert into auth.users (email) values ('gps1@test'), ('gps2@test');
set role authenticated;
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner' where email in ('gps1@test', 'gps2@test');

insert into clients (name, email) values ('Carol Client', 'carol@test');
insert into properties (client_id, label, address, latitude, longitude, geofence_m)
  select id, 'Condo', '290 Bremner Blvd', 43.6426, -79.3871, 150 from clients where name = 'Carol Client';
select set_config('t.carol_prop', (select p.id::text from properties p join clients c on c.id = p.client_id where c.name = 'Carol Client'), false);
-- Properties default to no photos since the field-guides migration; these tests exercise photo access.
update properties set photo_rule = 'allowed' where photo_rule = 'none';
select set_config('t.gps1', (select id::text from profiles where email = 'gps1@test'), false);
select set_config('t.gps2', (select id::text from profiles where email = 'gps2@test'), false);

-- j1, j3, j4: gps1.  j2: gps2.
select set_config('t.j1', create_job(pg_temp.id('carol_prop'), 'J1', now() + interval '1 hour', now() + interval '3 hours', null, array[pg_temp.id('gps1')], null)::text, false);
select set_config('t.j2', create_job(pg_temp.id('carol_prop'), 'J2', now() + interval '1 hour', now() + interval '3 hours', null, array[pg_temp.id('gps2')], null)::text, false);
select set_config('t.j3', create_job(pg_temp.id('carol_prop'), 'J3', now() + interval '5 hours', now() + interval '6 hours', null, array[pg_temp.id('gps1')], null)::text, false);
select set_config('t.j4', create_job(pg_temp.id('carol_prop'), 'J4', now() + interval '7 hours', now() + interval '8 hours', null, array[pg_temp.id('gps1')], null)::text, false);

reset role;
insert into auth.users (email) values ('carol@test');
set role authenticated;

-- ── Check-in (gps1 on J1) ──
select pg_temp.act_as('gps1@test');
select set_config('t.r', check_in(pg_temp.id('j1'), 43.6453, -79.3806, 10)::text, false);
select pg_temp.check(current_setting('t.r')::jsonb ->> 'reason' = 'outside_geofence'
                     and (current_setting('t.r')::jsonb ->> 'distance_m')::int between 580 and 620
                     and (current_setting('t.r')::jsonb ->> 'geofence_m')::int = 150,
                     'check-in 600 m away is refused as outside_geofence with distance');
select pg_temp.check(check_in(pg_temp.id('j1'), 43.6453, -79.3871, 500) ->> 'reason' = 'outside_geofence',
                     'check-in 300 m away with 500 m accuracy still refused (credit capped at 100 m)');
select pg_temp.check(check_in(pg_temp.id('j1'), 43.6444, -79.3871, 30) ->> 'reason' = 'outside_geofence',
                     'check-in 200 m away with 30 m accuracy refused (200 - 30 > 150)');
select pg_temp.check(check_in(pg_temp.id('j1'), null, null, null) ->> 'reason' = 'no_location',
                     'check-in without location and without note refused as no_location');
select pg_temp.check((select count(*) from time_entries) = 0, 'refused check-ins wrote no time entry');

select pg_temp.check((check_in(pg_temp.id('j1'), 43.6444, -79.3871, 80) ->> 'ok')::boolean,
                     'check-in 200 m away with 80 m accuracy accepted (200 - 80 <= 150)');
select pg_temp.check((select check_in_within and check_in_distance_m between 195 and 205 and check_in_note is null
                        and check_out_at is null from time_entries where job_id = pg_temp.id('j1')),
                     'entry records within=true, ≈200 m, no note, still open');
select pg_temp.check(check_in(pg_temp.id('j1'), 43.6427, -79.3870, 5) ->> 'reason' = 'already_checked_in',
                     'second check-in on same job refused');
select pg_temp.check(check_in(pg_temp.id('j3'), 43.6427, -79.3870, 5) ->> 'reason' = 'checked_in_elsewhere',
                     'check-in on another job while on the clock refused');
select pg_temp.check((check_in(pg_temp.id('j3'), 43.6427, -79.3870, 5) ->> 'job_id')::uuid = pg_temp.id('j1'),
                     'checked_in_elsewhere names the open job');

-- ── Check-out (gps1 on J1): mirror of the check-in cases ──
select set_config('t.r', check_out(pg_temp.id('j1'), 43.6453, -79.3806, 10)::text, false);
select pg_temp.check(current_setting('t.r')::jsonb ->> 'reason' = 'outside_geofence'
                     and (current_setting('t.r')::jsonb ->> 'distance_m')::int between 580 and 620
                     and (current_setting('t.r')::jsonb ->> 'geofence_m')::int = 150,
                     'check-out 600 m away is refused as outside_geofence with distance');
select pg_temp.check(check_out(pg_temp.id('j1'), 43.6453, -79.3871, 500) ->> 'reason' = 'outside_geofence',
                     'check-out 300 m away with 500 m accuracy still refused (credit capped at 100 m)');
select pg_temp.check(check_out(pg_temp.id('j1'), 43.6444, -79.3871, 30) ->> 'reason' = 'outside_geofence',
                     'check-out 200 m away with 30 m accuracy refused (200 - 30 > 150)');
select pg_temp.check(check_out(pg_temp.id('j1'), null, null, null) ->> 'reason' = 'no_location',
                     'check-out without location and without note refused as no_location');
select pg_temp.check((select check_out_at is null from time_entries where job_id = pg_temp.id('j1')),
                     'refused check-outs left the entry open');

select pg_temp.check((check_out(pg_temp.id('j1'), 43.6453, -79.3806, 10, '  Forgot to check out on site ') ->> 'ok')::boolean,
                     'check-out 600 m away accepted when a note is given');
select pg_temp.check((select check_out_within = false and check_out_distance_m between 580 and 620
                             and check_out_note = 'Forgot to check out on site' and check_out_at > check_in_at
                        from time_entries where job_id = pg_temp.id('j1')),
                     'entry records within=false, ≈600 m, trimmed note, closed');
select pg_temp.check(check_out(pg_temp.id('j1'), 43.6427, -79.3870, 5) ->> 'reason' = 'not_checked_in',
                     'second check-out refused as not_checked_in');
select pg_temp.check((select status = 'in_progress' from jobs where id = pg_temp.id('j1')),
                     'check-out without p_complete leaves the job in progress');

-- ── Override on check-in, precise check-out with completion (gps2 on J2) ──
select pg_temp.act_as('gps2@test');
select pg_temp.check((check_in(pg_temp.id('j2'), 43.6453, -79.3806, 10, 'GPS shows wrong building') ->> 'ok')::boolean,
                     'check-in 600 m away accepted when a note is given');
select pg_temp.check((select check_in_within = false and check_in_note = 'GPS shows wrong building'
                        from time_entries where job_id = pg_temp.id('j2')),
                     'override check-in records within=false and the note');
select pg_temp.check((check_out(pg_temp.id('j2'), 43.6427, -79.3870, 5, null, true) ->> 'completed')::boolean,
                     'on-site check-out with p_complete accepted');
select pg_temp.check((select check_out_within and check_out_distance_m < 20 from time_entries where job_id = pg_temp.id('j2')),
                     'on-site check-out records within=true, < 20 m');
select pg_temp.check((select status = 'completed' and completed_at is not null from jobs where id = pg_temp.id('j2')),
                     'p_complete marks the job completed');
select pg_temp.check(check_in(pg_temp.id('j2'), 43.6427, -79.3870, 5) ->> 'reason' = 'job_closed',
                     'cannot check in to a completed job');

-- ── No-location override; one open entry at a time (gps1 on J3) ──
select pg_temp.act_as('gps1@test');
select pg_temp.check((check_in(pg_temp.id('j3'), null, null, null, 'Location permission off') ->> 'ok')::boolean,
                     'check-in without location accepted with a note');
select pg_temp.check((select check_in_within is null and check_in_distance_m is null from time_entries where job_id = pg_temp.id('j3')),
                     'no-location entry stores null distance and within');

-- ── Who may do what ──
select pg_temp.expect_error(format('select check_in(%L, 43.6427, -79.3870, 5)', pg_temp.id('j2')),
                            'gps1 cannot check in to a job they are not assigned to');
select pg_temp.expect_error(format('select set_job_status(%L, ''in_progress'')', pg_temp.id('j4')),
                            'cleaner cannot set in_progress directly');
select pg_temp.expect_error(format('select set_job_status(%L, ''completed'')', pg_temp.id('j4')),
                            'cleaner cannot complete a job they never checked in to');
select pg_temp.check((select (set_job_status(pg_temp.id('j1'), 'completed')).status = 'completed'),
                     'cleaner can complete a job after checking in');
select pg_temp.expect_error(format('insert into time_entries (job_id, cleaner_id) values (%L, %L)', pg_temp.id('j4'), pg_temp.id('gps1')),
                            'cleaner cannot insert time entries directly');
with u as (update time_entries set check_in_at = check_in_at - interval '2 hours' returning 1)
  select pg_temp.check((select count(*) from u) = 0, 'cleaner cannot edit their own time entries');
select pg_temp.check((select count(*) from time_entries) = 2, 'gps1 sees only their own 2 entries');
select pg_temp.act_as('gps2@test');
select pg_temp.check((select count(*) from time_entries) = 1, 'gps2 sees only their own entry');
select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from time_entries) = 0, 'client sees no time entries');
select pg_temp.expect_error(format('select check_in(%L, 43.6427, -79.3870, 5)', pg_temp.id('j1')),
                            'client cannot check in');

-- ── Owner corrections are stamped; payroll records survive deletes ──
select pg_temp.act_as('owner@test');
select pg_temp.check((select bool_and(edited_by is null) from time_entries where job_id in (pg_temp.id('j1'), pg_temp.id('j2'))),
                     'GPS check-ins and check-outs are not marked as edited');
update time_entries set check_out_at = check_in_at + interval '2 hours' where job_id = pg_temp.id('j3');
select pg_temp.check((select edited_by = auth.uid() and edited_at is not null and check_out_at is not null
                        from time_entries where job_id = pg_temp.id('j3')),
                     'owner closing an entry stamps edited_by/edited_at');
select pg_temp.expect_error(format('delete from jobs where id = %L', pg_temp.id('j1')),
                            'deleting a job with time entries is refused');
select pg_temp.check((select count(*) from time_entries) >= 3, 'owner sees all time entries');

-- ── Photos: storage objects and rows ──
select pg_temp.act_as('gps1@test');
insert into storage.objects (bucket_id, name) values ('job-photos', pg_temp.id('j1') || '/before-1.jpg');
select pg_temp.check(true, 'assigned cleaner uploads to their job''s folder');
insert into job_photos (job_id, kind, storage_path, taken_by)
  values (pg_temp.id('j1'), 'before', pg_temp.id('j1') || '/before-1.jpg', auth.uid());
select pg_temp.check((select count(*) from job_photos) = 1, 'assigned cleaner records the photo');
select pg_temp.expect_error(format('insert into storage.objects (bucket_id, name) values (''job-photos'', %L)', pg_temp.id('j2') || '/x.jpg'),
                            'cleaner cannot upload to an unassigned job''s folder');
select pg_temp.expect_error('insert into storage.objects (bucket_id, name) values (''job-photos'', ''not-a-uuid/x.jpg'')',
                            'upload with a malformed path is refused');
select pg_temp.expect_error(format('insert into job_photos (job_id, kind, storage_path, taken_by) values (%L, ''after'', %L, %L)',
                                   pg_temp.id('j1'), pg_temp.id('j2') || '/x.jpg', pg_temp.id('gps1')),
                            'photo row must live in its own job''s folder');
select pg_temp.expect_error(format('insert into job_photos (job_id, kind, storage_path, taken_by) values (%L, ''after'', %L, %L)',
                                   pg_temp.id('j1'), pg_temp.id('j1') || '/y.jpg', pg_temp.id('gps2')),
                            'cleaner cannot record a photo as someone else');

select pg_temp.act_as('gps2@test');
select pg_temp.check((select count(*) from job_photos) = 0 and (select count(*) from storage.objects) = 0,
                     'cleaner not on J1 sees none of its photos');

select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from job_photos) = 1 and (select count(*) from storage.objects) = 1,
                     'client sees photos of their own job');
select pg_temp.expect_error(format('insert into storage.objects (bucket_id, name) values (''job-photos'', %L)', pg_temp.id('j1') || '/c.jpg'),
                            'client cannot upload photos');
with d as (delete from storage.objects returning 1) select pg_temp.check((select count(*) from d) = 0, 'client cannot delete photos');

select pg_temp.act_as('ALICE@test');
select pg_temp.check((select count(*) from job_photos) = 0 and (select count(*) from storage.objects) = 0,
                     'other client sees none of Carol''s photos');

select pg_temp.act_as('gps1@test');
with d as (delete from job_photos returning 1) select pg_temp.check((select count(*) from d) = 1, 'uploader can delete their photo row');
with d as (delete from storage.objects returning 1) select pg_temp.check((select count(*) from d) = 1, 'uploader can delete their file');

reset role;
set role anon;
select pg_temp.act_as('');
select pg_temp.check((select count(*) from time_entries) = 0 and (select count(*) from job_photos) = 0, 'anon sees no time entries or photos');
select pg_temp.expect_error(format('select check_in(%L, 43.6427, -79.3870, 5)', gen_random_uuid()), 'anon cannot check in');

reset role;
\echo 'ALL PHASE 2 CHECKS PASSED'
