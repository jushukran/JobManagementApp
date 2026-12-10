-- Field guides: photo rules, completing 'required' jobs, what cleaners see of clients, client instructions
-- and visit notes, and problem reports. Runs after 06 in the same database.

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
insert into auth.users (email) values ('fg-cleaner@test'), ('fg-other@test');
set role authenticated;
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner' where email in ('fg-cleaner@test', 'fg-other@test');
insert into clients (name, email, phone) values ('Dana Client', 'dana@test', '416-555-0303');
select pg_temp.put('dana', (select id from clients where name = 'Dana Client'));
insert into properties (client_id, label, address, kind, photo_rule, key_required, arrival_guide)
  values (pg_temp.id('dana'), 'Home', '1 Quiet St', 'home', 'none', true, 'Side door; key at the office'),
         (pg_temp.id('dana'), 'Cottage', '2 Lake Rd', 'short_term', 'required', false, null);
select pg_temp.put('home', (select id from properties where address = '1 Quiet St'));
select pg_temp.put('bnb', (select id from properties where address = '2 Lake Rd'));
select pg_temp.put('alice_prop', (select p.id from properties p join clients c on c.id = p.client_id
                                   where c.name = 'Alice Client' limit 1));
insert into jobs (property_id, title, scheduled_start, scheduled_end) values
  (pg_temp.id('home'), 'FG home', now() + interval '1 day', now() + interval '1 day 2 hours'),
  (pg_temp.id('bnb'), 'FG turnover', now() - interval '1 hour', now() + interval '1 hour'),
  (pg_temp.id('alice_prop'), 'FG not mine', now() + interval '2 days', now() + interval '2 days 2 hours');
select pg_temp.put('job_home', (select id from jobs where title = 'FG home'));
select pg_temp.put('job_bnb', (select id from jobs where title = 'FG turnover'));
select pg_temp.put('job_alice', (select id from jobs where title = 'FG not mine'));
insert into job_assignments (job_id, cleaner_id)
  select j, (select id from profiles where email = 'fg-cleaner@test')
    from unnest(array[pg_temp.id('job_home'), pg_temp.id('job_bnb')]) j;
reset role;
insert into auth.users (email) values ('dana@test');  -- matches the client record, so becomes a client
set role authenticated;

select pg_temp.act_as('fg-cleaner@test');
select accept_agreement(current_agreement_id(), 'Fiona Guide') where current_agreement_id() is not null;

-- ── Photo rule: none ──
select pg_temp.expect_error(
  $q$insert into job_photos (job_id, kind, storage_path, taken_by)
     values (current_setting('t.job_home')::uuid, 'before', current_setting('t.job_home') || '/a.jpg', auth.uid())$q$,
  'cleaner cannot add a photo row on a no-photo home');
select pg_temp.expect_error(
  $q$insert into storage.objects (bucket_id, name) values ('job-photos', current_setting('t.job_home') || '/a.jpg')$q$,
  'cleaner cannot upload a photo file on a no-photo home');
select pg_temp.check(job_photo_rule(pg_temp.id('job_bnb')) = 'required', 'Airbnb job reports the required rule');
select pg_temp.check((select key_required and arrival_guide like 'Side door%' from properties where id = pg_temp.id('home')),
                     'cleaner reads the arrival guide and key flag');

-- ── Photo rule: required ──
select pg_temp.check((check_in(pg_temp.id('job_bnb'), null, null, null, 'test') ->> 'ok')::boolean, 'cleaner checks in to the Airbnb job');
select pg_temp.check(check_out(pg_temp.id('job_bnb'), null, null, null, 'test', true) ->> 'reason' = 'after_photo_required',
                     'completing without an after photo is refused');
select pg_temp.check((select status from jobs where id = pg_temp.id('job_bnb')) <> 'completed'
                     and exists (select 1 from time_entries where job_id = pg_temp.id('job_bnb') and check_out_at is null),
                     'refused completion leaves the cleaner checked in, job open');
select pg_temp.expect_error($q$select set_job_status(current_setting('t.job_bnb')::uuid, 'completed')$q$,
                            'set_job_status completion is refused too');
insert into storage.objects (bucket_id, name) values ('job-photos', pg_temp.id('job_bnb') || '/after.jpg');
insert into job_photos (job_id, kind, storage_path, taken_by)
  values (pg_temp.id('job_bnb'), 'after', pg_temp.id('job_bnb') || '/after.jpg', auth.uid());
select pg_temp.check((check_out(pg_temp.id('job_bnb'), null, null, null, 'test', true) ->> 'ok')::boolean,
                     'with an after photo the job completes');
select pg_temp.check((select status = 'completed' from jobs where id = pg_temp.id('job_bnb')), 'Airbnb job is completed');

-- Checking out without completing is never blocked by the photo rule.
select pg_temp.act_as('owner@test');
select set_job_status(pg_temp.id('job_bnb'), 'scheduled');
delete from job_photos where job_id = pg_temp.id('job_bnb');
select pg_temp.act_as('fg-cleaner@test');
select check_in(pg_temp.id('job_bnb'), null, null, null, 'test');
select pg_temp.check((check_out(pg_temp.id('job_bnb'), null, null, null, 'test', false) ->> 'ok')::boolean,
                     'check-out without completing works with no after photo');

-- ── What cleaners see of clients ──
select pg_temp.check((select count(*) from clients) = 0, 'cleaner reads no client rows');
select pg_temp.check((select name = 'Dana Client' and phone is null from cleaner_clients() where id = pg_temp.id('dana')),
                     'cleaner sees Dana''s name but not an unshared phone');
select pg_temp.check(not exists (select 1 from cleaner_clients() where name = 'Alice Client'),
                     'cleaner does not see clients of jobs they are not on');
select pg_temp.act_as('owner@test');
update clients set share_phone = true where id = pg_temp.id('dana');
select pg_temp.act_as('fg-cleaner@test');
select pg_temp.check((select phone from cleaner_clients() where id = pg_temp.id('dana')) = '416-555-0303',
                     'shared phone becomes visible');
select pg_temp.act_as('dana@test');
select pg_temp.check((select count(*) from cleaner_clients()) = 0, 'cleaner_clients is empty for clients');

-- ── Client instructions and visit notes ──
select set_property_instructions(pg_temp.id('home'), '  Cat stays inside. Skip the office.  ');
select pg_temp.check((select client_instructions from properties where id = pg_temp.id('home')) = 'Cat stays inside. Skip the office.',
                     'client sets standing instructions (trimmed)');
select pg_temp.expect_error($q$select set_property_instructions(current_setting('t.alice_prop')::uuid, 'hi')$q$,
                            'client cannot write on someone else''s property');
select set_job_client_note(pg_temp.id('job_home'), 'Guests arrive at 3');
select pg_temp.check((select client_note from jobs where id = pg_temp.id('job_home')) = 'Guests arrive at 3',
                     'client adds a note to an upcoming visit');
select pg_temp.expect_error($q$select set_job_client_note(current_setting('t.job_bnb')::uuid, 'late note')$q$,
                            'client cannot change the note once the visit started');
select pg_temp.expect_error($q$select set_job_client_note(current_setting('t.job_alice')::uuid, 'hi')$q$,
                            'client cannot note someone else''s visit');
select pg_temp.act_as('fg-cleaner@test');
select pg_temp.expect_error($q$select set_property_instructions(current_setting('t.home')::uuid, 'hi')$q$,
                            'cleaner cannot write client instructions');
select pg_temp.check((select client_instructions is not null from properties where id = pg_temp.id('home'))
                     and (select client_note from jobs where id = pg_temp.id('job_home')) = 'Guests arrive at 3',
                     'cleaner reads the client''s instructions and visit note');

-- ── Problem reports ──
select pg_temp.put('issue', report_issue(pg_temp.id('job_home'), 'no_access', 'Lockbox code wrong'));
select pg_temp.check((select count(*) from job_issues) = 1, 'cleaner sees their own report');
select pg_temp.expect_error($q$select report_issue(current_setting('t.job_alice')::uuid, 'damage')$q$,
                            'cleaner cannot report on a job they are not on');
select pg_temp.expect_error($q$select resolve_issue(current_setting('t.issue')::uuid)$q$, 'cleaner cannot resolve reports');
select pg_temp.act_as('fg-other@test');
select pg_temp.check((select count(*) from job_issues) = 0, 'another cleaner sees no reports');
select pg_temp.act_as('dana@test');
select pg_temp.expect_error($q$select report_issue(current_setting('t.job_home')::uuid, 'other')$q$, 'client cannot file a cleaner report');
select pg_temp.check((select count(*) from job_issues) = 0, 'client sees no reports');
select pg_temp.act_as('owner@test');
select pg_temp.check((select kind = 'no_access' and note = 'Lockbox code wrong' and resolved_at is null
                      from job_issues where id = pg_temp.id('issue')), 'owner sees the report');
select resolve_issue(pg_temp.id('issue'));
select pg_temp.check((select resolved_at is not null and resolved_by = auth.uid() from job_issues where id = pg_temp.id('issue')),
                     'owner resolves it');

-- ── Anonymous ──
reset role;
set role anon;
select pg_temp.act_as('');
select pg_temp.expect_error('select cleaner_clients()', 'anon cannot call cleaner_clients');
select pg_temp.expect_error($q$select report_issue(current_setting('t.job_home')::uuid, 'other')$q$, 'anon cannot report');

reset role;
\echo 'ALL FIELD GUIDE CHECKS PASSED'
