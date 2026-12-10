-- Job chat: who can read and post, the open window (first check-in → 2 h after completion), the body cap,
-- names only (no client contact details) and retention. Runs after 10 in the same database.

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
create function pg_temp.send(p_body text) returns jsonb language sql as $$
  select public.send_job_message(current_setting('t.job')::uuid, p_body)
$$;
set client_min_messages = notice;

-- ── Setup ──
insert into clients (name, email, phone, share_phone)
  values ('Carla Chatwell', 'chat-client@test', '555-0101', false), ('Other Person', 'chat-other@test', '555-0199', true);
insert into auth.users (email, raw_user_meta_data) values
  ('chat-client@test', '{}'), ('chat-other@test', '{}'),
  ('chat-c1@test', '{"full_name":"Cam One"}'), ('chat-c2@test', '{}'), ('chat-out@test', '{"full_name":"Outsider"}');
set role authenticated;
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner' where email in ('chat-c1@test', 'chat-c2@test', 'chat-out@test');
insert into properties (client_id, label, address)
  select id, 'Home', '7 Chat Lane' from clients where email = 'chat-client@test';
select pg_temp.put('prop', (select id from properties where address = '7 Chat Lane'));
select pg_temp.put('c1', (select id from profiles where email = 'chat-c1@test'));
select pg_temp.put('c2', (select id from profiles where email = 'chat-c2@test'));
insert into jobs (property_id, title, scheduled_start, scheduled_end, cleaners_needed)
  values (pg_temp.id('prop'), 'Chat visit', now() - interval '10 minutes', now() + interval '3 hours', 2);
select pg_temp.put('job', (select id from jobs where title = 'Chat visit'));
insert into job_assignments (job_id, cleaner_id) values (pg_temp.id('job'), pg_temp.id('c1')), (pg_temp.id('job'), pg_temp.id('c2'));
select pg_temp.check((select role from profiles where email = 'chat-client@test') = 'client', 'chat client signed up as client');

select pg_temp.act_as('chat-c1@test');
select accept_agreement(current_agreement_id(), 'Cam One') where current_agreement_id() is not null;

-- ── Closed before the first check-in ──
select pg_temp.check((pg_temp.send('On my way') ->> 'reason') = 'closed', 'cleaner refused before first check-in');
select pg_temp.act_as('chat-client@test');
select pg_temp.check((pg_temp.send('Key is under the mat') ->> 'reason') = 'closed', 'client refused before first check-in');
select pg_temp.check((job_chat(pg_temp.id('job')) ->> 'open')::boolean = false, 'job_chat reports closed');
select pg_temp.act_as('owner@test');
select pg_temp.check((pg_temp.send('Office here') ->> 'ok')::boolean, 'owner can always post');

-- ── Open after check-in ──
select pg_temp.act_as('chat-c1@test');
select pg_temp.check((check_in(pg_temp.id('job'), null, null, null, 'test') ->> 'ok')::boolean, 'cleaner checks in');
select pg_temp.check((pg_temp.send('  Arrived  ') ->> 'ok')::boolean, 'cleaner posts after check-in');
select pg_temp.check(exists (select 1 from job_messages where body = 'Arrived'), 'body is trimmed');
select pg_temp.check((pg_temp.send('   ') ->> 'reason') = 'empty', 'blank message refused');
select pg_temp.check((pg_temp.send(repeat('x', 501)) ->> 'reason') = 'too_long', 'body over 500 refused');
select pg_temp.check((pg_temp.send(repeat('x', 500)) ->> 'ok')::boolean, 'body of exactly 500 accepted');
select pg_temp.act_as('chat-c2@test');
select pg_temp.check((pg_temp.send('Running 10 min late') ->> 'ok')::boolean, 'buddy cleaner (not checked in) can post');
select pg_temp.act_as('chat-client@test');
select pg_temp.check((pg_temp.send('Thanks!') ->> 'ok')::boolean, 'client posts during visit');

-- ── Strangers ──
select pg_temp.act_as('chat-out@test');
select pg_temp.expect_error($q$select public.send_job_message(current_setting('t.job')::uuid, 'hi')$q$, 'unassigned cleaner refused');
select pg_temp.check((select count(*) from job_messages) = 0, 'unassigned cleaner reads no messages');
select pg_temp.check(job_chat(pg_temp.id('job')) is null, 'unassigned cleaner gets no job_chat');
select pg_temp.act_as('chat-other@test');
select pg_temp.expect_error($q$select public.send_job_message(current_setting('t.job')::uuid, 'hi')$q$, 'another client refused');
select pg_temp.check((select count(*) from job_messages) = 0, 'another client reads no messages');
select pg_temp.act_as('stranger@test');
select pg_temp.expect_error($q$select public.send_job_message(current_setting('t.job')::uuid, 'hi')$q$, 'pending user refused');
select pg_temp.expect_error($q$insert into job_messages (job_id, sender_id, body) values (current_setting('t.job')::uuid, auth.uid(), 'x')$q$,
                            'no direct insert (pending)');
select pg_temp.act_as('chat-c1@test');
select pg_temp.expect_error($q$insert into job_messages (job_id, sender_id, body) values (current_setting('t.job')::uuid, auth.uid(), 'x')$q$,
                            'no direct insert (cleaner)');
select pg_temp.expect_error($q$select public.purge_old_job_messages()$q$, 'cleaner cannot run retention');
select pg_temp.expect_error($q$select public.job_chat_open(current_setting('t.job')::uuid)$q$, 'job_chat_open is internal');
update job_messages set body = 'edited' where job_id = pg_temp.id('job');
delete from job_messages where job_id = pg_temp.id('job');
select pg_temp.check((select count(*) from job_messages where job_id = pg_temp.id('job')) = 5, 'cleaner cannot edit or delete messages');
select pg_temp.check(not exists (select 1 from job_messages where body = 'edited'), 'no message was edited');

-- ── Who sees what ──
select pg_temp.check((select count(*) from job_messages where job_id = pg_temp.id('job')) = 5, 'assigned cleaner reads all 5');
select pg_temp.check((select string_agg(e ->> 'name', ',' order by e ->> 'name')
                        from jsonb_array_elements(job_chat(pg_temp.id('job')) -> 'messages') e) = 'Cam One,Cam One,Carla,Office,Teammate',
                     'names only: client first name, cleaner name or Teammate, Office');
select pg_temp.check(job_chat(pg_temp.id('job'))::text !~ '(chat-client@test|555-0101|Chatwell)', 'no client email, phone or surname in chat');
select pg_temp.check((select count(*) from jsonb_array_elements(job_chat(pg_temp.id('job')) -> 'messages') e
                       where (e ->> 'mine')::boolean) = 2, 'mine marks the caller''s own messages');
select pg_temp.act_as('chat-client@test');
select pg_temp.check((select count(*) from job_messages where job_id = pg_temp.id('job')) = 5, 'job''s client reads all 5');
select pg_temp.act_as('owner@test');
select pg_temp.check((select count(*) from job_messages where job_id = pg_temp.id('job')) = 5, 'owner reads all 5');

-- ── Window after completion ──
select pg_temp.act_as('chat-c1@test');
select pg_temp.check((check_out(pg_temp.id('job'), null, null, null, 'test', true) ->> 'completed')::boolean, 'job completed');
select pg_temp.check((pg_temp.send('All done') ->> 'ok')::boolean, 'still open right after completion');
reset role;
update jobs set completed_at = now() - interval '119 minutes' where id = pg_temp.id('job');
set role authenticated;
select pg_temp.check((pg_temp.send('Forgot the mop?') ->> 'ok')::boolean, 'open until 2 h after completion');
reset role;
update jobs set completed_at = now() - interval '121 minutes' where id = pg_temp.id('job');
set role authenticated;
select pg_temp.check((pg_temp.send('late') ->> 'reason') = 'closed', 'cleaner refused 2 h after completion');
select pg_temp.act_as('chat-client@test');
select pg_temp.check((pg_temp.send('late') ->> 'reason') = 'closed', 'client refused 2 h after completion');
select pg_temp.check((select count(*) from job_messages where job_id = pg_temp.id('job')) = 7, 'history still readable after close');
select pg_temp.act_as('owner@test');
select pg_temp.check((pg_temp.send('Owner follow-up') ->> 'ok')::boolean, 'owner can post after close');
reset role;
update jobs set status = 'cancelled' where id = pg_temp.id('job');
select pg_temp.act_as('chat-c1@test');
set role authenticated;
select pg_temp.check((job_chat(pg_temp.id('job')) ->> 'open')::boolean = false, 'cancelled job chat is closed');

-- ── Body cap at the table ──
reset role;
select pg_temp.expect_error($q$insert into job_messages (job_id, body) values (current_setting('t.job')::uuid, repeat('y', 501))$q$,
                            'table rejects body over 500');
select pg_temp.expect_error($q$insert into job_messages (job_id, body) values (current_setting('t.job')::uuid, '')$q$,
                            'table rejects empty body');

-- ── Retention ──
update job_messages set created_at = now() - interval '91 days' where body = 'Office here';
select pg_temp.check(public.purge_old_job_messages() = 1, 'retention deletes only messages older than 90 days');
select pg_temp.check((select count(*) from job_messages where job_id = pg_temp.id('job')) = 7, 'newer messages kept');
select pg_temp.check(not has_function_privilege('authenticated', 'public.purge_old_job_messages()', 'execute')
                     and not has_function_privilege('anon', 'public.purge_old_job_messages()', 'execute'),
                     'retention is not callable by API roles');
select pg_temp.check(not has_function_privilege('anon', 'public.send_job_message(uuid, text)', 'execute'),
                     'anon cannot send');
select pg_temp.check(not exists (select 1 from pg_policies where tablename = 'job_messages' and cmd <> 'SELECT'
                                    and permissive = 'PERMISSIVE' and roles <> '{cleanops_definer}'),
                     'job_messages policies are SELECT-only');

-- ── Deleting a sender keeps the message ──
insert into job_messages (job_id, sender_id, body)
  select pg_temp.id('job'), id, 'bye' from profiles where email = 'chat-out@test';
delete from auth.users where email = 'chat-out@test';
select pg_temp.check((select sender_id from job_messages where body = 'bye') is null, 'deleted sender leaves an anonymous message');

\echo 'ALL JOB CHAT CHECKS PASSED'
