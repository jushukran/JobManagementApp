-- Previous visits (property_history) and on-site supplies (set_property_supplies). Reuses org B from 13.
-- Everything below is rolled back.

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

create function pg_temp.prop() returns uuid language sql as $$
  select id from public.properties where address = '7 History St'
$$;

begin;
set client_min_messages = notice;

-- ── Setup (as the database owner) ──
select pg_temp.act_as('');
insert into auth.users (email) values ('ph-a@test'), ('ph-b@test'), ('ph-c@test');
select pg_temp.act_as('owner@test');
update public.profiles set role = 'cleaner', full_name = 'Ana' where email = 'ph-a@test';
update public.profiles set role = 'cleaner', full_name = 'Ben' where email = 'ph-b@test';
update public.profiles set role = 'cleaner', full_name = 'Cy'  where email = 'ph-c@test';

insert into public.clients (name, email) values ('PH Client', 'ph-client@test');
select pg_temp.act_as('');
insert into auth.users (email) values ('ph-client@test');
select pg_temp.act_as('owner@test');
insert into public.properties (client_id, label, address)
select id, 'Home', '7 History St' from public.clients where name = 'PH Client';
insert into public.properties (client_id, label, address)
select id, 'Cottage', '8 Other Rd' from public.clients where name = 'PH Client';

-- PH-1 (Ben, 120 min, notes, unticked item, issue, photo), PH-2 (Ben 60 + Cy 30 = 90 labour minutes),
-- PH-3 (auto-closed estimate), PH-4 (owner-added 45 min), PH-5 cancelled, PH-6 future: Ana's next visit.
insert into public.jobs (property_id, title, status, scheduled_start, scheduled_end, completed_at, notes)
select pg_temp.prop(), v.t, v.s::public.job_status, now() + v.d::interval, now() + v.d::interval + interval '2 hours',
       case when v.s = 'completed' then now() + v.d::interval + interval '2 hours' end, v.n
  from (values ('PH-1', 'completed', '-40 days', 'Side door only'),
               ('PH-2', 'completed', '-30 days', null),
               ('PH-3', 'completed', '-20 days', null),
               ('PH-4', 'completed', '-10 days', null),
               ('PH-5', 'cancelled', '-5 days', null),
               ('PH-6', 'scheduled', '+2 days', null)) v(t, s, d, n);
insert into public.jobs (property_id, title, status, scheduled_start, scheduled_end, completed_at)
select id, 'PH-OTHER', 'completed', now() - interval '3 days', now() - interval '3 days' + interval '1 hour', now()
  from public.properties where address = '8 Other Rd';

insert into public.job_assignments (job_id, cleaner_id)
select j.id, p.id from public.jobs j join public.profiles p
    on (j.title, p.email) in (('PH-1', 'ph-b@test'), ('PH-2', 'ph-b@test'), ('PH-2', 'ph-c@test'),
                              ('PH-3', 'ph-b@test'), ('PH-4', 'ph-b@test'), ('PH-6', 'ph-a@test'),
                              ('PH-OTHER', 'ph-c@test'));

insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at, check_in_note, check_out_note,
                                 auto_closed_at, added_at)
select j.id, p.id, j.scheduled_start + v.a::interval, j.scheduled_start + v.b::interval, v.ni, v.no,
       case when v.auto then j.scheduled_end end, case when v.added then j.scheduled_end end
  from (values ('PH-1', 'ph-b@test', '0 min', '120 min', 'Dog in yard', 'Vacuum is in the hall closet', false, false),
               ('PH-2', 'ph-b@test', '0 min', '60 min', null, '  ', false, false),
               ('PH-2', 'ph-c@test', '0 min', '30 min', null, null, false, false),
               ('PH-3', 'ph-b@test', '0 min', '12 hours', null, null, true, false),
               ('PH-4', 'ph-b@test', '0 min', '45 min', 'forgot to check in', null, false, true)) v(t, e, a, b, ni, no, auto, added)
  join public.jobs j on j.title = v.t
  join public.profiles p on p.email = v.e;

insert into public.job_checklist_items (job_id, position, label, done)
select id, v.pos, v.l, v.d from public.jobs, (values (1, 'Kitchen', true), (2, 'Windows', false)) v(pos, l, d)
 where title = 'PH-1';
insert into public.job_issues (job_id, kind, note) select id, 'supplies', 'Out of dish soap' from public.jobs where title = 'PH-1';
insert into public.job_photos (job_id, kind, storage_path) select id, 'after', id || '/a.jpg' from public.jobs where title = 'PH-1';

-- ── Grants ──
select pg_temp.check(not has_function_privilege('anon', 'public.property_history(uuid, integer)', 'execute'),
                     'anon cannot call property_history');
select pg_temp.check(not has_function_privilege('anon', 'public.set_property_supplies(uuid, text)', 'execute'),
                     'anon cannot call set_property_supplies');
select pg_temp.check((select bool_and(pg_get_userbyid(proowner) = 'cleanops_definer') from pg_proc
                       where proname in ('property_history', 'set_property_supplies', 'can_see_property_history')),
                     'history functions run as cleanops_definer');

set role authenticated;

-- ── Anon (no caller) ──
select pg_temp.act_as('');
select pg_temp.expect_error(format('select public.property_history(%L)', pg_temp.prop()), 'no caller: history refused');

-- ── Ana: assigned only to the upcoming visit ──
select pg_temp.act_as('ph-a@test');
select set_config('t.h', public.property_history(pg_temp.prop())::text, true);

select pg_temp.check(jsonb_array_length(current_setting('t.h')::jsonb -> 'visits') = 4,
                     'assigned cleaner sees the 4 completed visits (not cancelled, not upcoming, not other property)');
select pg_temp.check((select array_agg(x ->> 'title') from jsonb_array_elements(current_setting('t.h')::jsonb -> 'visits') x)
                     = array['PH-4', 'PH-3', 'PH-2', 'PH-1'], 'newest first');
select pg_temp.check((current_setting('t.h')::jsonb ->> 'avg_minutes')::int = 85
                     and (current_setting('t.h')::jsonb ->> 'timed_visits')::int = 3
                     and (current_setting('t.h')::jsonb ->> 'estimated_visits')::int = 1,
                     'average = (120 + 90 + 45) / 3 = 85; auto-closed visit excluded and counted as estimated');
select pg_temp.check((select (x ->> 'estimated')::boolean and (x ->> 'minutes')::int = 720
                        from jsonb_array_elements(current_setting('t.h')::jsonb -> 'visits') x where x ->> 'title' = 'PH-3'),
                     'auto-closed visit is flagged estimated');
select pg_temp.check((select x -> 'cleaners' = '["Ben", "Cy"]'::jsonb and (x ->> 'minutes')::int = 90
                        from jsonb_array_elements(current_setting('t.h')::jsonb -> 'visits') x where x ->> 'title' = 'PH-2'),
                     'buddy visit: both names, labour minutes summed');
select pg_temp.check((select x -> 'notes' = '[]'::jsonb
                        from jsonb_array_elements(current_setting('t.h')::jsonb -> 'visits') x where x ->> 'title' = 'PH-2'),
                     'blank notes left out');
select pg_temp.check((select x -> 'notes' = '[]'::jsonb and (x ->> 'minutes')::int = 45
                        from jsonb_array_elements(current_setting('t.h')::jsonb -> 'visits') x where x ->> 'title' = 'PH-4'),
                     'owner-added time counts, its reason is not shown as a note');
select pg_temp.check((select x -> 'notes' -> 0 ->> 'text' = 'Dog in yard' and x -> 'notes' -> 1 ->> 'kind' = 'check_out'
                             and x -> 'notes' -> 1 ->> 'by' = 'Ben'
                             and x ->> 'job_notes' = 'Side door only'
                             and x -> 'checklist_skipped' = '["Windows"]'::jsonb
                             and (x ->> 'checklist_total')::int = 2
                             and x -> 'issues' -> 0 ->> 'note' = 'Out of dish soap'
                             and (x ->> 'photo_count')::int = 1
                        from jsonb_array_elements(current_setting('t.h')::jsonb -> 'visits') x where x ->> 'title' = 'PH-1'),
                     'visit carries notes with author, job notes, unticked items, problem report, photo count');
select pg_temp.check(position('ph-b@test' in current_setting('t.h')) = 0, 'no cleaner emails in the history');

select pg_temp.expect_error(format('select public.property_history(%L, 0)', pg_temp.prop()), 'limit 0 refused');
select pg_temp.check(jsonb_array_length(public.property_history(pg_temp.prop(), 2) -> 'visits') = 2, 'limit respected');

-- Supplies: an assigned cleaner can write them.
select public.set_property_supplies(pg_temp.prop(), '  Vacuum, mop, bucket  ');
select pg_temp.check((select public.property_history(pg_temp.prop()) -> 'property' ->> 'onsite_supplies') = 'Vacuum, mop, bucket',
                     'assigned cleaner saves the on-site supplies (trimmed)');
select pg_temp.expect_error(format('select public.set_property_supplies(%L, repeat(''x'', 501))', pg_temp.prop()),
                            'over 500 characters refused');

-- Ana is not assigned at '8 Other Rd'.
select pg_temp.expect_error(
  $$select public.property_history((select id from public.properties where address = '8 Other Rd'))$$,
  'cleaner not assigned at a property: history refused');

-- ── Cy assigned only at '8 Other Rd' and the past buddy visit: sees this one; unassigned cleaner sees nothing ──
reset role;
delete from public.job_assignments where cleaner_id = (select id from public.profiles where email = 'ph-c@test')
   and job_id = (select id from public.jobs where title = 'PH-2');
set role authenticated;
select pg_temp.act_as('ph-c@test');
select pg_temp.expect_error(format('select public.property_history(%L)', pg_temp.prop()),
                            'unassigned cleaner (only past time, no assignment) refused');
select pg_temp.expect_error(format('select public.set_property_supplies(%L, ''hijacked'')', pg_temp.prop()),
                            'unassigned cleaner cannot set supplies');

select pg_temp.act_as('ph-client@test');
select pg_temp.check(public.my_role() = 'client', 'fixture: property client signed up as client');
select pg_temp.expect_error(format('select public.property_history(%L)', pg_temp.prop()), 'the property''s client refused');
select pg_temp.expect_error(format('select public.set_property_supplies(%L, ''hijacked'')', pg_temp.prop()),
                            'the property''s client cannot set supplies');

-- ── Org B: owner and cleaner ──
select pg_temp.act_as('ownerb@test');
select pg_temp.expect_error(format('select public.property_history(%L)', pg_temp.prop()), 'other org owner refused');
select pg_temp.expect_error(format('select public.set_property_supplies(%L, ''hijacked'')', pg_temp.prop()),
                            'other org owner cannot set supplies');
select pg_temp.act_as('cleanerb@test');
select pg_temp.expect_error(format('select public.property_history(%L)', pg_temp.prop()), 'other org cleaner refused');
reset role;
select pg_temp.check((select onsite_supplies = 'Vacuum, mop, bucket' from public.properties where id = pg_temp.prop()),
                     'refused supply writes changed nothing');
set role authenticated;

-- ── Owner ──
select pg_temp.act_as('owner@test');
select pg_temp.check(jsonb_array_length(public.property_history(pg_temp.prop()) -> 'visits') = 4, 'owner sees the history');
select public.set_property_supplies(pg_temp.prop(), '');
select pg_temp.check((select onsite_supplies is null and onsite_supplies_updated_at is not null
                        from public.properties where id = pg_temp.prop()), 'owner clears supplies (stamped)');

reset role;
select pg_temp.act_as('');

rollback;

\echo 'ALL PROPERTY HISTORY CHECKS PASSED'
