-- Two-step sign-in: once a user has a confirmed authenticator, a session that gave only the password (aal1) is nobody.
-- Walks every table, view and function there is, as an owner, two cleaners, a client and someone waiting for access, so a
-- new table or function is covered (or fails here) without being remembered. Then the same with the code, which must find
-- rows and get answers: otherwise an empty result would prove nothing. Everything below is rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

-- p_aal: what the token says about the sign-in; '' = a token without the claim.
create function pg_temp.act_as(p_email text, p_aal text default '') returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email = p_email), ''), false);
  perform set_config('request.jwt.claims', case when p_aal = '' then '{}' else jsonb_build_object('aal', p_aal)::text end, false);
end $$;

create function pg_temp.uid(p_email text) returns uuid language sql security definer as $$
  select id from auth.users where email = p_email
$$;

-- Rows the caller sees in each public table and view, and in storage.
create function pg_temp.visible() returns table (tbl text, n bigint) language plpgsql as $$
begin
  for tbl in select format('%I.%I', c.relnamespace::regnamespace, c.relname) from pg_class c
              where c.relkind in ('r', 'v', 'm', 'p') and c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace)
                and c.relname <> 'buckets' order by 1
  loop
    execute format('select count(*) from %s', tbl) into n;
    return next;
  end loop;
end $$;

-- Fingerprint of everything: every public table, the logins and the files.
create function pg_temp.digest() returns text language plpgsql security definer as $$
declare
  t text;
  d text;
  v text := '';
begin
  for t in select format('%I.%I', c.relnamespace::regnamespace, c.relname) from pg_class c
            where c.relkind = 'r' and (c.relnamespace = 'public'::regnamespace
                                       or c.oid in ('auth.users'::regclass, 'auth.mfa_factors'::regclass, 'storage.objects'::regclass))
            order by 1
  loop
    execute format('select md5(coalesce(string_agg(x::text, '','' order by x::text), '''')) from %s x', t) into d;
    v := v || d;
  end loop;
  return md5(v);
end $$;

-- What a call answers: 'refused' (an error), 'nothing' (null, false, 0, no rows, or {"ok": false}), else the answer.
-- Whatever it changed is undone when p_undo is set.
create function pg_temp.ask(p_fn text, p_args text, p_undo boolean) returns text language plpgsql as $$
declare
  v    text;
  v_no boolean;
begin
  begin
    execute format('select string_agg(x::text, '','') from public.%I(%s) x', p_fn, p_args) into v;
    v_no := coalesce(v ~ '^[(),]*$' and v <> '', true) or v in ('f', 'false', '0', '[]', '{}') or v ~ '"ok": false';
    -- A function that returns void answers '' when it went through.
    if v = '' then v := 'done'; v_no := false; end if;
    if p_undo then raise exception 'undo' using errcode = 'P0999'; end if;
  exception
    when sqlstate 'P0999' then null;
    when others then return 'refused: ' || sqlerrm;
  end;
  return case when v_no then 'nothing' else v end;
end $$;

grant execute on function pg_temp.visible(), pg_temp.ask(text, text, boolean), pg_temp.uid(text) to authenticated;

-- ───────────────────────── Catalog ─────────────────────────

create temp view own_functions as
select p.* from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
   and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');

set client_min_messages = notice;
\o
select proname as asks_auth_directly from own_functions
 where prosrc ~* '\mauth\.(uid|jwt|role|email)\s*\(|request\.jwt' and proname not in ('needs_code', 'caller_id');
\o /dev/null
select pg_temp.check(
  not exists (select 1 from own_functions
               where prosrc ~* '\mauth\.(uid|jwt|role|email)\s*\(|request\.jwt' and proname not in ('needs_code', 'caller_id')),
  'functions ask caller_id(), never auth.uid() or the token');
select pg_temp.check(
  not exists (select 1 from pg_policies where schemaname in ('public', 'storage')
                 and coalesce(qual, '') || coalesce(with_check, '') ~* '\mauth\.(uid|jwt|role|email)\s*\(|request\.jwt'),
  'so do policies');
select pg_temp.check(
  not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
                 and pg_get_viewdef(c.oid) ~* '\mauth\.')
  and not exists (select 1 from pg_attrdef d join pg_class c on c.oid = d.adrelid
                   where c.relnamespace = 'public'::regnamespace and pg_get_expr(d.adbin, d.adrelid) ~* '\mauth\.'),
  'and views and column defaults');
select pg_temp.check(
  not exists (select 1 from own_functions p where has_function_privilege('anon', p.oid, 'execute')
                 and p.proname not in ('org_public', 'org_timezone')),
  'anonymous visitors can call only the public business page and its time zone');

-- ───────────────────────── A business with one of everything ─────────────────────────

begin;
set local client_min_messages = warning;
select pg_temp.act_as('');
insert into auth.users (email, raw_user_meta_data) values ('sw-owner@test', '{"intent": "business"}');
select pg_temp.act_as('sw-owner@test');
set role authenticated;
select public.create_organization('Sweep Co', 'sweep-co', 'America/Toronto', 1300);
reset role;
create temp table k as select (select active_org_id from public.profiles where email = 'sw-owner@test') as org,
  gen_random_uuid() as client, gen_random_uuid() as spare_client, gen_random_uuid() as prop, gen_random_uuid() as spare_prop,
  gen_random_uuid() as job, gen_random_uuid() as open_job, gen_random_uuid() as done_job, gen_random_uuid() as item,
  gen_random_uuid() as template, gen_random_uuid() as rec, gen_random_uuid() as issue, gen_random_uuid() as agreement,
  gen_random_uuid() as draft_inv, gen_random_uuid() as sent_inv, gen_random_uuid() as paid_inv, gen_random_uuid() as draft_quote,
  gen_random_uuid() as sent_quote, gen_random_uuid() as won_quote, gen_random_uuid() as line, gen_random_uuid() as payment, gen_random_uuid() as stmt,
  gen_random_uuid() as req, gen_random_uuid() as new_req, gen_random_uuid() as invite, gen_random_uuid() as other_invite;
grant select on k to authenticated;

insert into public.clients (id, name, email) select client, 'Sweep Client', 'sw-client@test' from k;
insert into public.clients (id, name) select spare_client, 'Spare Client' from k;
insert into public.org_invites (email, role, client_id)
select v.e, v.r::public.user_role, v.c from k, lateral (values ('sw-cleaner@test', 'cleaner', null), ('sw-clock@test', 'cleaner', null),
                                                              ('sw-client@test', 'client', k.client)) v (e, r, c);
select pg_temp.act_as('');
insert into auth.users (email) values ('sw-cleaner@test'), ('sw-clock@test'), ('sw-client@test');
insert into auth.users (email, raw_user_meta_data) values ('sw-waiting@test', '{"org_slug": "sweep-co"}');
select pg_temp.act_as('sw-owner@test');
update public.profiles set hourly_rate_cents = 2500 where email in ('sw-cleaner@test', 'sw-clock@test');

insert into public.properties (id, client_id, address, latitude, longitude, photo_rule) select prop, client, '1 Sweep St', 43.7, -79.4, 'required' from k;
insert into public.properties (id, client_id, address) select spare_prop, spare_client, '2 Sweep St' from k;
insert into public.checklist_templates (id, name) select template, 'Sweep list' from k;
insert into public.checklist_template_items (template_id, position, label) select template, 1, 'Floors' from k;
insert into public.recurrences (id, property_id, title, freq, weekday, start_date, start_time, duration_min)
select rec, prop, 'Weekly', 'weekly', 1, current_date, '09:00', 120 from k;
insert into public.jobs (id, property_id, title, status, scheduled_start, scheduled_end, started_at, completed_at)
select v.id, prop, v.t, v.s::public.job_status, now() + v.d, now() + v.d + interval '2 hours', v.st, v.c
  from k, lateral (values (k.job, 'Next', 'scheduled', interval '1 day', null::timestamptz, null::timestamptz),
                          (k.open_job, 'Now', 'in_progress', interval '-1 hour', now() - interval '1 hour', null),
                          (k.done_job, 'Before', 'completed', interval '-9 days', now() - interval '9 days', now() - interval '8 days 22 hours')) v (id, t, s, d, st, c);
insert into public.job_assignments (job_id, cleaner_id)
select v.j, pg_temp.uid(v.e) from k, lateral (values (k.job, 'sw-cleaner@test'), (k.open_job, 'sw-clock@test'), (k.open_job, 'sw-cleaner@test'),
                                                     (k.done_job, 'sw-cleaner@test'), (k.done_job, 'sw-clock@test')) v (j, e);
insert into public.job_checklist_items (id, job_id, position, label) select item, open_job, 1, 'Floors' from k;
insert into public.job_photos (job_id, kind, storage_path, taken_by)
select done_job, 'after', org || '/' || done_job || '/a.jpg', pg_temp.uid('sw-cleaner@test') from k;
insert into storage.objects (bucket_id, name, owner_id)
select 'job-photos', org || '/' || done_job || '/a.jpg', pg_temp.uid('sw-cleaner@test')::text from k;
insert into public.job_issues (id, job_id, reported_by, kind) select issue, open_job, pg_temp.uid('sw-clock@test'), 'supplies' from k;
insert into public.job_messages (job_id, sender_id, body) select open_job, pg_temp.uid('sw-client@test'), 'Hello' from k;
insert into public.contractor_agreements (id, version, title, body) select agreement, 1, 'Terms', 'Text' from k;
insert into public.agreement_acceptances (agreement_id, cleaner_id, signed_name) select agreement, pg_temp.uid('sw-cleaner@test'), 'Cleaner' from k;
insert into public.pay_statements (id, number, cleaner_id, period_start, period_end, hourly_rate_cents, total_minutes, total_cents)
select stmt, 'PAY-SW', pg_temp.uid('sw-cleaner@test'), current_date - 60, current_date - 50, 2500, 60, 2500 from k;
insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at)
select done_job, pg_temp.uid('sw-cleaner@test'), now() - interval '9 days', now() - interval '8 days 22 hours' from k;
insert into public.time_entries (job_id, cleaner_id, check_in_at) select open_job, pg_temp.uid('sw-clock@test'), now() - interval '1 hour' from k;
insert into public.quotes (id, number, client_id, status, tax_rate_bp, sent_at)
select v.id, v.n, client, v.s::public.quote_status, 1300, v.a
  from k, lateral (values (k.draft_quote, null, 'draft', null::timestamptz), (k.sent_quote, 'QUO-SW1', 'sent', now()), (k.won_quote, 'QUO-SW2', 'accepted', now())) v (id, n, s, a);
insert into public.invoices (id, number, client_id, status, tax_rate_bp, subtotal_cents, total_cents, paid_cents, sent_at)
select v.id, v.n, client, v.s::public.invoice_status, 0, 1000, 1000, v.p, now()
  from k, lateral (values (k.draft_inv, null, 'draft', 0), (k.sent_inv, 'INV-SW1', 'sent', 0), (k.paid_inv, 'INV-SW2', 'paid', 1000)) v (id, n, s, p);
insert into public.line_items (id, invoice_id, position, description, quantity, unit_price_cents) select line, draft_inv, 1, 'Clean', 1, 1000 from k;
insert into public.line_items (quote_id, position, description, quantity, unit_price_cents)
select v.q, 1, 'Clean', 1, 1000 from k, lateral (values (k.draft_quote), (k.sent_quote), (k.won_quote)) v (q);
update public.quotes set subtotal_cents = 1000, total_cents = 1130, tax_cents = 130 where org_id = (select org from k);
insert into public.payments (id, invoice_id, amount_cents, method, paid_on) select payment, paid_inv, 1000, 'cash', current_date from k;
insert into public.booking_requests (id, requester_id, client_id, address, contact_name) select req, pg_temp.uid('sw-client@test'), client, '3 Sweep St', 'C' from k;
insert into public.booking_requests (id, requester_id, address, contact_name) select new_req, pg_temp.uid('sw-waiting@test'), '4 Sweep St', 'W' from k;
insert into public.org_invites (id, email, role) select invite, 'sw-friend@test', 'cleaner' from k;
insert into public.email_log (org_id, kind, dedupe_key, to_email, payload) select org, 'job_reminder', 'sw', 'sw-client@test', '{}' from k;
-- An open invitation from another business, for everyone.
insert into public.org_invites (org_id, id, email, role)
select 'b0000000-0000-4000-8000-000000000000', case when v.e = 'sw-owner@test' then k.other_invite else gen_random_uuid() end, v.e, 'cleaner'
  from k, lateral (values ('sw-owner@test'), ('sw-cleaner@test'), ('sw-clock@test'), ('sw-client@test'), ('sw-waiting@test')) v (e);
select pg_temp.act_as('');

-- ───────────────────────── Every function, with arguments that work for `who` ─────────────────────────

-- `open`: the same answer for everybody (arithmetic, constants, the public page), so not a refusal.
create temp table calls (fn text primary key, who text, args text not null default '', open boolean not null default false);
insert into calls (fn, open, args) values
  ('default_org_id', true, ''), ('max_open_requests', true, ''), ('toronto_today', true, ''), ('org_timezone', true, ''),
  ('distance_m', true, '43.7, -79.4, 43.8, -79.4'), ('pay_for', true, '60, 2500'), ('tax_on', true, '1000, 1300'),
  ('org_public', true, '''sweep-co'''), ('job_id_from_path', true, format('%L', (select org || '/' || job || '/a.jpg' from k)));
insert into calls (fn, who, args)
select v.fn, v.who || '@test', format(v.args, variadic coalesce(v.ids, '{}')::text[]) from k, lateral (values
  ('needs_code', 'sw-owner', '', null::uuid[]),
  ('caller_id', 'sw-owner', '', null),
  ('sync_two_step', 'sw-owner', '', null),
  ('current_org', 'sw-owner', '', null),
  ('my_role', 'sw-owner', '', null),
  ('is_owner', 'sw-owner', '', null),
  ('org_active', 'sw-owner', '', null),
  ('is_org_member', 'sw-owner', '%L', array[org]),
  ('switch_org', 'sw-owner', '%L', array[org]),
  ('my_invites', 'sw-owner', '', null),
  ('accept_invite', 'sw-owner', '%L', array[other_invite]),
  ('join_org', 'sw-owner', format('%L', (select slug from public.organizations where id = 'b0000000-0000-4000-8000-000000000000')), null),
  ('create_organization', 'sw-cleaner', '''Second'', ''sweep-two'', ''UTC'', 0', null),
  ('create_invite', 'sw-owner', '''sw-new@test'', ''cleaner''', null),
  ('revoke_invite', 'sw-owner', '%L', array[invite]),
  ('update_organization', 'sw-owner', '''sweep-co'', ''UTC'', '''', '''', '''', null', null),
  ('delete_my_account', 'sw-client', '', null),
  ('photo_path_in_org', 'sw-owner', '''%s/%s/a.jpg''', array[org, job]),
  -- Jobs
  ('can_view_job', 'sw-owner', '%L', array[job]),
  ('can_work_job', 'sw-owner', '%L', array[job]),
  ('is_assigned', 'sw-cleaner', '%L', array[job]),
  ('job_photo_rule', 'sw-owner', '%L', array[job]),
  ('after_photo_missing', 'sw-owner', '%L', array[job]),
  ('job_team', 'sw-cleaner', '%L', array[open_job]),
  ('job_chat', 'sw-owner', '%L', array[open_job]),
  ('send_job_message', 'sw-owner', '%L, ''Hi''', array[open_job]),
  ('create_job', 'sw-owner', '%L, ''New'', now(), now() + interval ''1 hour''', array[prop]),
  ('set_job_status', 'sw-owner', '%L, ''cancelled''', array[job]),
  ('set_job_times', 'sw-owner', '%L, now() + interval ''2 days'', now() + interval ''50 hours''', array[job]),
  ('set_job_client_note', 'sw-client', '%L, ''Note''', array[job]),
  ('apply_checklist_template', 'sw-owner', '%L, %L', array[job, template]),
  ('set_checklist_item', 'sw-owner', '%L, true', array[item]),
  ('report_issue', 'sw-clock', '%L, ''other'', ''x''', array[open_job]),
  ('resolve_issue', 'sw-owner', '%L', array[issue]),
  ('geofence_check', 'sw-owner', '%L, 43.7, -79.4, 5', array[prop]),
  ('check_in', 'sw-cleaner', '%L, 43.7, -79.4, 5, ''x''', array[job]),
  ('check_out', 'sw-clock', '%L, 43.7, -79.4, 5, ''x''', array[open_job]),
  ('add_time_entry', 'sw-owner', '%L, %L, now() - interval ''30 hours'', now() - interval ''29 hours'', ''x''', array[done_job, pg_temp.uid('sw-clock@test')]),
  -- Schedules
  ('generate_recurring_jobs', 'sw-owner', 'current_date + 60', null),
  ('set_recurrence_active', 'sw-owner', '%L, false', array[rec]),
  ('delete_recurrence', 'sw-owner', '%L', array[rec]),
  ('update_recurrence', 'sw-owner', '%L, ''Weekly'', ''weekly'', 2::smallint, null, ''10:00'', 60, 1::smallint, null, null, null, null, null', array[rec]),
  -- Clients and properties
  ('my_client_id', 'sw-client', '', null),
  ('cleaner_clients', 'sw-cleaner', '', null),
  ('cleaner_can_see_property', 'sw-cleaner', '%L', array[prop]),
  ('can_see_property_history', 'sw-owner', '%L', array[prop]),
  ('property_history', 'sw-owner', '%L', array[prop]),
  ('set_property_supplies', 'sw-owner', '%L, ''Mop''', array[prop]),
  ('set_property_instructions', 'sw-client', '%L, ''Side door''', array[prop]),
  ('set_property_household', 'sw-client', '%L, 1::smallint, 0::smallint, null, null, null, null, null', array[prop]),
  ('delete_property', 'sw-owner', '%L', array[spare_prop]),
  ('delete_client', 'sw-owner', '%L', array[spare_client]),
  ('owner_insights', 'sw-owner', 'current_date - 60, current_date', null),
  -- Requests
  ('submit_booking_request', 'sw-client', '%L, null, null, null, ''standard'', null, null, ''any'', null, null', array[prop]),
  ('request_job_change', 'sw-client', '%L, ''Later please''', array[job]),
  ('set_request_household', 'sw-client', '%L, 1::smallint, 0::smallint, null, null, null, null, null', array[req]),
  ('withdraw_request', 'sw-client', '%L', array[req]),
  ('close_request', 'sw-owner', '%L, ''declined'', ''Full''', array[req]),
  ('request_property', 'sw-owner', '%L', array[req]),
  ('quote_request', 'sw-owner', '%L', array[req]),
  ('convert_prospect_to_client', 'sw-owner', '%L', array[new_req]),
  -- Money
  ('create_quote', 'sw-owner', '%L', array[client]),
  ('update_quote_draft', 'sw-owner', '%L, current_date + 30, ''x'', 0', array[draft_quote]),
  ('send_quote', 'sw-owner', '%L', array[draft_quote]),
  ('respond_to_quote', 'sw-client', '%L, true', array[sent_quote]),
  ('convert_quote_to_invoice', 'sw-owner', '%L', array[won_quote]),
  ('assert_draft', 'sw-owner', 'null, %L', array[draft_inv]),
  ('create_invoice', 'sw-owner', '%L', array[client]),
  ('add_jobs_to_invoice', 'sw-owner', '%L, array[%L::uuid]', array[draft_inv, done_job]),
  ('save_line_item', 'sw-owner', 'null, null, %L, ''x'', 1, 100', array[draft_inv]),
  ('delete_line_item', 'sw-owner', '%L', array[line]),
  ('update_invoice_draft', 'sw-owner', '%L, current_date + 30, ''x'', 0', array[draft_inv]),
  ('send_invoice', 'sw-owner', '%L', array[draft_inv]),
  ('delete_draft', 'sw-owner', 'null, %L', array[draft_inv]),
  ('void_invoice', 'sw-owner', '%L', array[sent_inv]),
  ('record_payment', 'sw-owner', '%L, 100, ''cash'', current_date', array[sent_inv]),
  ('delete_payment', 'sw-owner', '%L', array[payment]),
  -- Pay and agreements
  ('my_hours', 'sw-cleaner', 'current_date - 30, current_date', null),
  ('preview_pay', 'sw-owner', '%L, current_date - 30, current_date', array[pg_temp.uid('sw-cleaner@test')]),
  ('create_pay_statement', 'sw-owner', '%L, current_date - 30, current_date', array[pg_temp.uid('sw-cleaner@test')]),
  ('mark_pay_statement_paid', 'sw-owner', '%L, ''cash'', null', array[stmt]),
  ('delete_pay_statement', 'sw-owner', '%L', array[stmt]),
  ('current_agreement_id', 'sw-cleaner', '', null),
  ('needs_agreement', 'sw-clock', '%L', array[pg_temp.uid('sw-clock@test')]),
  ('accept_agreement', 'sw-clock', '%L, ''Clock''', array[agreement]),
  ('publish_agreement', 'sw-owner', '''Terms'', repeat(''New text. '', 20)', null)
) v (fn, who, args, ids);
-- With a card account, so the owner's answer below isn't false for want of one.
insert into calls (fn, who) values ('card_payments_ready', 'sw-owner@test');
update public.organizations set stripe_account_id = 'acct_sweep', stripe_charges_enabled = true where id = (select org from k);
grant select on calls to authenticated;

set local client_min_messages = notice;
\o
select p.proname as not_tried from own_functions p
 where has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in (select fn from calls);
\o /dev/null
select pg_temp.check(not exists (select 1 from own_functions p where has_function_privilege('authenticated', p.oid, 'execute')
                                    and p.proname not in (select fn from calls)),
  'every function a signed-in user may call is tried below');

create temp table people (email text primary key);
insert into people select distinct who from calls where who is not null union select 'sw-waiting@test';
create temp table seen (what text, who text, tbl text, n bigint);
create temp table answers (what text, who text, fn text, answer text);
grant all on seen, answers to authenticated;
grant select on people to authenticated;

create function pg_temp.look(p_what text, p_aal text) returns void language plpgsql as $$
declare
  p record;
begin
  for p in select * from people loop
    perform pg_temp.act_as(p.email, p_aal);
    set local role authenticated;
    insert into seen select p_what, p.email, * from pg_temp.visible();
    reset role;
  end loop;
end $$;

-- ───────────────────────── Before it is on ─────────────────────────

select pg_temp.look('before', 'aal1');
insert into auth.mfa_factors (user_id, status) select pg_temp.uid(email), 'unverified' from people;
select pg_temp.look('unconfirmed', 'aal1');
select pg_temp.check(not exists (select who, tbl, n from seen where what = 'unconfirmed' except select who, tbl, n from seen where what = 'before'),
  'a set-up that was never confirmed changes nothing');

update auth.mfa_factors set status = 'verified' where true;
create temp table untouched as select pg_temp.digest() as d;

-- ───────────────────────── Password only ─────────────────────────

select pg_temp.look('password', 'aal1');
\o
select who, tbl, n from seen where what = 'password' and n > 0;
\o /dev/null
select pg_temp.check(not exists (select 1 from seen where what = 'password' and n > 0)
                 and (select count(distinct tbl) from seen where what = 'password') > 28,
  'password only: no row in any table, view or bucket, for any role');

do $$
declare
  p record;
  c record;
  t text;
begin
  for p in select * from people loop
    perform pg_temp.act_as(p.email, 'aal1');
    set local role authenticated;
    for c in select * from calls loop
      insert into answers values ('password', p.email, c.fn, pg_temp.ask(c.fn, c.args, false));
    end loop;
    -- Every kind of write, on every table and on the files.
    for t in select tbl from seen where what = 'password' and who = p.email loop
      begin execute format('delete from %s where true', t); exception when others then null; end;
    end loop;
    begin update public.profiles set full_name = 'changed' where true; exception when others then null; end;
    begin insert into public.clients (name) values ('planted'); exception when others then null; end;
    begin insert into public.job_photos (job_id, kind, storage_path, taken_by)
            select job, 'after', 'planted.jpg', pg_temp.uid(p.email) from k; exception when others then null; end;
    begin insert into storage.objects (bucket_id, name)
            select b, org || '/' || job || '/planted.jpg' from k, unnest(array['job-photos', 'org-assets']) b; exception when others then null; end;
    reset role;
  end loop;
end $$;
\o
select a.who, a.fn, a.answer from answers a join calls c using (fn)
 where a.what = 'password' and not c.open and a.answer not like 'refused:%' and a.answer <> 'nothing' and a.fn <> 'needs_code';
\o /dev/null
select pg_temp.check(not exists (select 1 from answers a join calls c using (fn)
                                  where a.what = 'password' and not c.open and a.fn <> 'needs_code'
                                    and a.answer not like 'refused:%' and a.answer <> 'nothing')
                 and not exists (select 1 from answers where fn = 'needs_code' and answer <> 'true')
                 and (select count(*) from answers where what = 'password') = 5 * (select count(*) from calls),
  'password only: every function refuses or knows nothing, for every role');
select pg_temp.check((select d = pg_temp.digest() from untouched), 'password only: nothing was changed, added or deleted');

-- A token without the claim, or with an unknown one, counts as password only.
select pg_temp.act_as('sw-owner@test', '');
set role authenticated;
select pg_temp.check(public.needs_code() and public.current_org() is null, 'a token that doesn''t say is password only');
reset role;
select pg_temp.act_as('sw-owner@test', 'aal3');
set role authenticated;
select pg_temp.check(public.needs_code() and public.current_org() is null, 'so is an unknown level');
reset role;

-- ───────────────────────── Password and code: the same sweep finds everything ─────────────────────────

select pg_temp.look('code', 'aal2');
select pg_temp.check(not exists (select who, tbl, n from seen where what = 'before' except select who, tbl, n from seen where what = 'code'),
  'with the code: every role sees exactly what it saw before');
\o
select tbl as empty_for_the_owner from seen where what = 'code' and who = 'sw-owner@test' and n = 0;
\o /dev/null
select pg_temp.check(not exists (select 1 from seen where what = 'code' and who = 'sw-owner@test' and n = 0),
  'and there was a row to find in every table');
do $$
declare
  c record;
begin
  for c in select * from calls where not open loop
    perform pg_temp.act_as(c.who, 'aal2');
    set local role authenticated;
    insert into answers values ('code', c.who, c.fn, pg_temp.ask(c.fn, c.args, true));
    reset role;
  end loop;
end $$;
\o
select who, fn, answer from answers where what = 'code' and fn <> 'needs_code' and (answer like 'refused:%' or answer = 'nothing');
\o /dev/null
select pg_temp.check(not exists (select 1 from answers where what = 'code' and fn <> 'needs_code'
                                    and (answer like 'refused:%' or answer = 'nothing')),
  'and every function answers someone who may call it');
select pg_temp.check((select answer = 'nothing' from answers where what = 'code' and fn = 'needs_code'), 'no code is owed any more');

-- ───────────────────────── Everyone else ─────────────────────────

select pg_temp.act_as('ownerb@test', 'aal1');
set role authenticated;
select pg_temp.check(not public.needs_code() and public.is_owner() and (select count(*) from public.clients) > 0,
  'an owner who didn''t turn it on is unaffected');
reset role;
select pg_temp.act_as('');
set role authenticated;
select pg_temp.check(not public.needs_code() and public.caller_id() is null, 'nobody signed in: no code to ask for');
reset role;
delete from auth.mfa_factors where user_id = pg_temp.uid('sw-owner@test');
select pg_temp.act_as('sw-owner@test', 'aal1');
set role authenticated;
select pg_temp.check(not public.needs_code() and public.is_owner(), 'turned off: the password is enough again');
reset role;

rollback;
select pg_temp.act_as('');
\echo 'ALL TWO-STEP CHECKS PASSED'
