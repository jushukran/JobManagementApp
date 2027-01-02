-- The access log: what lands in it, what never does, who may read it, and that nobody can change it. Rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;
create function pg_temp.act_as(p_email text, p_aal text default '') returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email = p_email), ''), false);
  perform set_config('request.jwt.claims', case when p_aal = '' then '{}' else jsonb_build_object('aal', p_aal)::text end, false);
end $$;
create function pg_temp.uid(p_email text) returns uuid language sql security definer as $$ select id from auth.users where email = p_email $$;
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
grant execute on function pg_temp.uid(text) to authenticated;

begin;
create temp table t as select null::uuid as org;
-- Newest entry as "actor action subject role", people by the part of their email before the @; ? = nobody known.
create function pg_temp.newest() returns text language sql security definer as $$
  select concat_ws(' ', coalesce(split_part((select email from auth.users where id = actor_id), '@', 1), case when actor_id is null then '?' else 'gone' end),
                   action, split_part((select email from auth.users where id = subject_id), '@', 1), subject_role)
    from public.access_log where org_id = (select org from t) order by at desc limit 1
$$;
create function pg_temp.entries() returns bigint language sql security definer as $$
  select count(*) from public.access_log where org_id = (select org from t)
$$;
grant execute on function pg_temp.newest(), pg_temp.entries() to authenticated;

insert into auth.users (email, raw_user_meta_data) values ('al-ana@test', '{"intent": "business"}');
select pg_temp.act_as('al-ana@test');
set role authenticated;
select public.create_organization('Log Co', 'log-co', 'America/Toronto', 0);
reset role;
update t set org = (select active_org_id from public.profiles where email = 'al-ana@test') where true;
set client_min_messages = notice;
select pg_temp.check(pg_temp.entries() = 0, 'a new business starts with an empty log');

-- ───────────────────────── People ─────────────────────────

set role authenticated;
insert into public.clients (name, email) values ('Zed Secretname', 'al-zed@test');
select public.create_invite('al-cy@test', 'cleaner');
select pg_temp.check(pg_temp.newest() = 'al-ana invite_sent cleaner', 'an invite: who sent it and for what role, not to whom');
select public.create_invite('al-bo@test', 'cleaner');
reset role;
select pg_temp.act_as('');
insert into auth.users (email) values ('al-cy@test'), ('al-bo@test');
select pg_temp.check(pg_temp.newest() = '? member_joined al-bo cleaner', 'someone joining from an invite');
insert into auth.users (email, raw_user_meta_data) values ('al-wait@test', '{"org_slug": "log-co"}');
select pg_temp.check(pg_temp.newest() = '? member_joined al-bo cleaner', 'not someone who only signed up and waits');
insert into auth.users (email, raw_user_meta_data) values ('al-zed@test', '{"org_slug": "log-co"}');
select pg_temp.check(pg_temp.newest() = '? member_joined al-zed client', 'a client''s first sign-in');
select pg_temp.act_as('al-ana@test');
set role authenticated;
update public.profiles set role = 'cleaner' where id = pg_temp.uid('al-wait@test');
select pg_temp.check(pg_temp.newest() = 'al-ana role_changed al-wait cleaner', 'access given, and by whom');
update public.profiles set role = 'owner' where id = pg_temp.uid('al-wait@test');
select pg_temp.check(pg_temp.newest() = 'al-ana role_changed al-wait owner', 'another role');
update public.profiles set role = 'pending' where id = pg_temp.uid('al-cy@test');
select pg_temp.check(pg_temp.newest() = 'al-ana role_changed al-cy pending', 'access taken away');
update public.profiles set role = 'cleaner' where id = pg_temp.uid('al-cy@test');
select set_config('t.n', pg_temp.entries()::text, false);
update public.profiles set hourly_rate_cents = 4321, phone = '555' where id = pg_temp.uid('al-cy@test');
select pg_temp.check(pg_temp.entries()::text = current_setting('t.n'), 'nothing for a pay rate or a phone number');
reset role;

-- ───────────────────────── Sign-in changes: owners only ─────────────────────────

insert into auth.mfa_factors (user_id, status) values (pg_temp.uid('al-ana@test'), 'unverified');
set role authenticated;
select public.sync_two_step();
select pg_temp.check(pg_temp.entries()::text = current_setting('t.n'), 'two-step: nothing to write while it is off');
reset role;
update auth.mfa_factors set status = 'verified' where true;
set role authenticated;
select pg_temp.check(not public.sync_two_step() and pg_temp.entries()::text = current_setting('t.n'), 'a session that owes its code writes nothing');
reset role;
select pg_temp.act_as('al-ana@test', 'aal2');
set role authenticated;
select public.sync_two_step();
select public.sync_two_step();
select pg_temp.check(pg_temp.newest() = 'al-ana two_step_on al-ana owner' and pg_temp.entries() = current_setting('t.n')::bigint + 1, 'turned on: written once');
reset role;
delete from auth.mfa_factors where true;
set role authenticated;
select public.sync_two_step();
select pg_temp.check(pg_temp.newest() = 'al-ana two_step_off al-ana owner', 'turned off');
reset role;
select pg_temp.act_as('');
update auth.users set encrypted_password = 'made-up' where email = 'al-ana@test';
select pg_temp.check(pg_temp.newest() = '? password_changed al-ana owner', 'an owner''s new password (not the password)');
update auth.users set encrypted_password = 'made-up', raw_user_meta_data = '{}' where email = 'al-ana@test';
select set_config('t.n', pg_temp.entries()::text, false);
-- What the owner can't see elsewhere, the log doesn't tell.
insert into auth.mfa_factors (user_id, status) select pg_temp.uid(e), 'verified' from unnest(array['al-cy@test', 'al-zed@test']) e;
select pg_temp.act_as('al-cy@test', 'aal2');
set role authenticated;
select public.sync_two_step();
select pg_temp.act_as('al-zed@test', 'aal2');
select public.sync_two_step();
reset role;
select pg_temp.act_as('');
update auth.users set encrypted_password = 'other' where email in ('al-cy@test', 'al-zed@test');
update auth.users set email = 'al-zed2@test' where email = 'al-zed@test';
select pg_temp.check(pg_temp.entries()::text = current_setting('t.n'), 'nothing about a cleaner''s or client''s two-step sign-in, password or email');

-- ───────────────────────── Leaving ─────────────────────────

-- Bo worked, so the account is anonymised; Zed didn't, so it goes entirely. Either way: one entry, no name kept.
insert into public.contractor_agreements (org_id, version, title, body) select org, 1, 'T', 'Text' from t;
insert into public.agreement_acceptances (org_id, agreement_id, cleaner_id, signed_name)
select org, (select id from public.contractor_agreements where org_id = org and version = 1 and title = 'T' limit 1), pg_temp.uid('al-bo@test'), 'Bo' from t;
select pg_temp.act_as('al-bo@test');
set role authenticated;
select pg_temp.check(public.delete_my_account() = 'deactivated', 'a cleaner with records deletes their account');
reset role;
select pg_temp.check((select actor_id = subject_id and action = 'account_deleted' and subject_role = 'cleaner' from public.access_log
                       where org_id = (select org from t) order by at desc limit 1)
                 and pg_temp.entries() = current_setting('t.n')::bigint + 1, 'written once');
select pg_temp.act_as('al-zed2@test', 'aal2');
set role authenticated;
select pg_temp.check(public.delete_my_account() = 'deleted' and pg_temp.newest() = 'gone account_deleted client', 'so does a client, whose login is gone');
reset role;
select pg_temp.act_as('');
delete from public.org_members where user_id = pg_temp.uid('al-cy@test');
select pg_temp.check(pg_temp.newest() = '? member_removed al-cy cleaner', 'a removal outside the app doesn''t blame anyone');

select pg_temp.check(not exists (select 1 from public.access_log l where l::text ~* '@|secretname|bo\M|log.co'),
  'no name or email in any entry');
select pg_temp.check((select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.access_log'::regclass and attnum > 0)
                     = 'id,org_id,at,actor_id,action,subject_id,subject_role', 'and no column that could hold one');

-- ───────────────────────── Who reads it ─────────────────────────

select pg_temp.act_as('al-ana@test');
set role authenticated;
select pg_temp.check((select count(*) from public.access_log) = pg_temp.entries() and pg_temp.entries() > 8, 'an owner reads their own business''s log, all of it');
select pg_temp.act_as('ownerb@test');
select pg_temp.check(not exists (select 1 from public.access_log where org_id <> public.current_org()), 'another owner sees none of it');
reset role;
do $$
declare
  p record;
  n bigint;
begin
  for p in select m.user_id, m.role from public.org_members m join public.profiles pr on pr.id = m.user_id and pr.active_org_id = m.org_id
            where m.role <> 'owner' loop
    perform set_config('request.jwt.claim.sub', p.user_id::text, false);
    set local role authenticated;
    select count(*) into n from public.access_log;
    reset role;
    if n > 0 then raise exception 'FAIL: a % reads % log entries', p.role, n; end if;
  end loop;
end $$;
select pg_temp.check(true, 'cleaners, clients and people waiting read none');

-- ───────────────────────── Nobody changes it ─────────────────────────

create temp table log_before as select md5(string_agg(l::text, ',' order by l.id)) as d from public.access_log l;
do $$
declare
  r text;
  q text;
begin
  perform pg_temp.act_as('al-ana@test');
  foreach r in array array['authenticated', 'cleanops_definer', 'service_role', 'anon'] loop
    foreach q in array array[
      $q$update public.access_log set actor_id = null where true$q$,
      $q$delete from public.access_log where true$q$,
      $q$truncate public.access_log$q$,
      $q$insert into public.access_log (org_id, action) values (public.default_org_id(), 'invite_sent')$q$] loop
      begin
        execute format('set local role %I', r);
        execute q;
        raise exception 'reached';
      exception when insufficient_privilege then null;
      end;
      reset role;
    end loop;
  end loop;
end $$;
select pg_temp.check(true, 'no API role may insert, update, delete or truncate, the service key included');
select pg_temp.expect_error('update public.access_log set actor_id = null where true', 'the database owner''s own update is refused too');
select pg_temp.expect_error('delete from public.access_log where true', 'and a delete');
select pg_temp.expect_error('truncate public.access_log', 'and a truncate');
select pg_temp.check((select d from log_before) = (select md5(string_agg(l::text, ',' order by l.id)) from public.access_log l), 'and nothing changed');

rollback;
select pg_temp.act_as('');
\echo 'ALL ACCESS LOG CHECKS PASSED'
