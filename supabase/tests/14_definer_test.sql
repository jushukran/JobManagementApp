-- Security-definer functions stay inside the caller's org (phase 2). Runs after 13 and reuses its org B
-- fixture: org B's owner, cleaner and client call every RPC with org A ids. Org A's data must be byte-for-byte
-- unchanged afterwards, and read functions must return nothing of org A.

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

-- Runs an attack; errors and refusals are both fine (the digest decides).
create function pg_temp.try(p_sql text) returns void language plpgsql as $$
begin
  execute p_sql;
exception when others then
  null;
end $$;

-- Fingerprint of every org A row, plus org A's memberships and their profiles.
create function pg_temp.org_a_digest() returns text language plpgsql as $$
declare
  t text;
  v text := '';
  d text;
begin
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
              and c.relname not in ('profiles', 'organizations', 'org_members') order by 1
  loop
    execute format('select md5(coalesce(string_agg(x::text, '','' order by x::text), '''')) from public.%I x
                     where org_id = public.default_org_id()', t) into d;
    v := v || t || ':' || d || ';';
  end loop;
  select v || md5(coalesce(string_agg(m::text || p::text, ',' order by m::text), ''))
    into v from public.org_members m join public.profiles p on p.id = m.user_id
   where m.org_id = public.default_org_id();
  return v;
end $$;

grant execute on function pg_temp.try(text) to authenticated;
set client_min_messages = notice;

-- ───────────────────────── Catalog ─────────────────────────

select pg_temp.check(
  (select not rolsuper and not rolbypassrls and not rolcanlogin from pg_roles where rolname = 'cleanops_definer'),
  'cleanops_definer cannot log in and does not bypass RLS');

-- A new security-definer function must be owned by cleanops_definer, or reviewed and added here.
select pg_temp.check(
  not exists (
    select 1 from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prosecdef
       and pg_get_userbyid(p.proowner) <> 'cleanops_definer'
       and p.prorettype <> 'event_trigger'::regtype
       and p.proname not in (
         'copy_request_household', 'guard_paid_time_entry', 'guard_profile_role', 'guard_time_entry_delete',
         'handle_new_user', 'profiles_sync_member', 'stamp_time_entry_edit',
         'record_stripe_payment', 'purge_old_job_messages', 'purge_old_job_photos', 'photo_retention_days',
         'needs_code', 'caller_id', 'current_org', 'my_role', 'is_owner', 'is_org_member', 'switch_org',
         'delete_my_account', 'sync_org_name', 'org_public',
         'create_organization', 'accept_invite', 'my_invites', 'join_org', 'join_member', 'caller_email',
         'set_stripe_account', 'set_stripe_charges_enabled',
         'org_subscription_trial', 'org_active', 'set_billing_customer', 'set_org_subscription',
         'email_sender', 'enqueue_email', 'email_on_request', 'email_lines', 'email_on_quote_sent',
         'email_on_invoice_sent', 'enqueue_job_reminders', 'email_due', 'claim_emails', 'finish_email',
         'sync_two_step', 'guard_access_log', 'log_member_change', 'log_invite', 'log_login_change',
         'email_quota_left', 'auto_close_stale_entries', 'extend_recurring_jobs')),
  'every security-definer function runs as cleanops_definer unless reviewed');

select pg_temp.check(
  not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
                 and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                                    and p.roles = '{cleanops_definer}')),
  'every public table has a cleanops_definer policy');

-- ───────────────────────── Org A targets ─────────────────────────

select pg_temp.act_as('');
create temp table a (k text primary key, v text);
grant select on a to authenticated;
insert into a
select 'job', j.id::text from public.jobs j join public.job_assignments ja on ja.job_id = j.id
 join public.profiles p on p.id = ja.cleaner_id where p.email = 'chat-c1@test' limit 1;
insert into a select 'cleaner', id::text from public.profiles where email = 'chat-c1@test';
insert into a select 'prop', property_id::text from public.jobs where id = (select v::uuid from a where k = 'job');
insert into a select 'client', client_id::text from public.properties where id = (select v::uuid from a where k = 'prop');
insert into a select 'item', id::text from public.job_checklist_items where org_id = public.default_org_id() limit 1;
insert into a select 'template', id::text from public.checklist_templates where org_id = public.default_org_id() limit 1;
insert into a select 'invoice', id::text from public.invoices where org_id = public.default_org_id() and status = 'draft' limit 1;
insert into a select 'sent_invoice', id::text from public.invoices where org_id = public.default_org_id() and status = 'sent' limit 1;
insert into a select 'quote', id::text from public.quotes where org_id = public.default_org_id() limit 1;
insert into a select 'line', id::text from public.line_items where org_id = public.default_org_id() limit 1;
insert into a select 'payment', id::text from public.payments where org_id = public.default_org_id() and method <> 'stripe' limit 1;
insert into a select 'stmt', id::text from public.pay_statements where org_id = public.default_org_id() limit 1;
insert into a select 'req', id::text from public.booking_requests where org_id = public.default_org_id() limit 1;
insert into a select 'issue', id::text from public.job_issues where org_id = public.default_org_id() limit 1;
insert into a select 'agreement', id::text from public.contractor_agreements where org_id = public.default_org_id() limit 1;
do $$ begin
  if (select count(*) from a where v is not null) <> 15 then
    raise warning 'targets: %', (select string_agg(k || '=' || coalesce(v, 'NULL'), ' ') from a);
  end if;
end $$;
select pg_temp.check((select count(*) from a where v is not null) = 15, 'org A has a target of every kind');

create function pg_temp.a(p_k text) returns text language sql stable as $$ select quote_literal(v) || '::uuid' from a where k = p_k $$;
grant execute on function pg_temp.a(text) to authenticated;

create temp table a_names as
  select name as n from public.clients where org_id = public.default_org_id() and length(name) >= 4;
grant select on a_names to authenticated;
select set_config('t.digest', pg_temp.org_a_digest(), false);
select set_config('t.b_checklist', (select count(*)::text from public.job_checklist_items
                                     where org_id = 'b0000000-0000-4000-8000-000000000000'), false);
select set_config('t.b_lines', (select count(*)::text from public.line_items
                                 where org_id = 'b0000000-0000-4000-8000-000000000000'), false);

-- ───────────────────────── Org B owner attacks org A ─────────────────────────

set role authenticated;
select pg_temp.act_as('ownerb@test');
select pg_temp.try(format('select public.set_job_status(%s, ''cancelled'')', pg_temp.a('job')));
select pg_temp.try(format('select public.add_time_entry(%s, %s, now() - interval ''3 hours'', now() - interval ''2 hours'', ''x'')',
                          pg_temp.a('job'), pg_temp.a('cleaner')));
select pg_temp.try(format('select public.create_job(%s, ''x'', now(), now() + interval ''1 hour'', null, null, null, 0)', pg_temp.a('prop')));
select pg_temp.try(format('select public.apply_checklist_template((select id from public.jobs limit 1), %s)', pg_temp.a('template')));
select pg_temp.try('select public.generate_recurring_jobs(current_date + 60, ''America/Toronto'')');
select pg_temp.try(format('select public.create_invoice(%s)', pg_temp.a('client')));
select pg_temp.try(format('select public.create_quote(%s, null)', pg_temp.a('client')));
select pg_temp.try(format('select public.add_jobs_to_invoice((select id from public.invoices limit 1), array[%s])', pg_temp.a('job')));
select pg_temp.try(format('select public.save_line_item(null, null, %s, ''x'', 1, 100, true)', pg_temp.a('invoice')));
select pg_temp.try(format('select public.save_line_item(%s, null, %s, ''x'', 1, 100, true)', pg_temp.a('line'), pg_temp.a('invoice')));
select pg_temp.try(format('select public.delete_line_item(%s)', pg_temp.a('line')));
select pg_temp.try(format('select public.update_invoice_draft(%s, current_date, ''x'', 0)', pg_temp.a('invoice')));
select pg_temp.try(format('select public.update_quote_draft(%s, current_date, ''x'', 0)', pg_temp.a('quote')));
select pg_temp.try(format('select public.send_invoice(%s)', pg_temp.a('invoice')));
select pg_temp.try(format('select public.send_quote(%s)', pg_temp.a('quote')));
select pg_temp.try(format('select public.void_invoice(%s)', pg_temp.a('sent_invoice')));
select pg_temp.try(format('select public.delete_draft(null, %s)', pg_temp.a('invoice')));
select pg_temp.try(format('select public.delete_draft(%s, null)', pg_temp.a('quote')));
select pg_temp.try(format('select public.convert_quote_to_invoice(%s)', pg_temp.a('quote')));
select pg_temp.try(format('select public.record_payment(%s, 100, ''cash'', current_date, null)', pg_temp.a('sent_invoice')));
select pg_temp.try(format('select public.delete_payment(%s)', pg_temp.a('payment')));
select pg_temp.try(format('select public.refresh_invoice_payment_status(%s)', pg_temp.a('sent_invoice')));
select pg_temp.try(format('select public.recalc_totals(null, %s)', pg_temp.a('invoice')));
select pg_temp.try(format('select public.create_pay_statement(%s, current_date - 3650, current_date, null)', pg_temp.a('cleaner')));
select pg_temp.try(format('select public.mark_pay_statement_paid(%s, ''cash'', null)', pg_temp.a('stmt')));
select pg_temp.try(format('select public.delete_pay_statement(%s)', pg_temp.a('stmt')));
select pg_temp.try(format('select public.close_request(%s, ''declined'', ''no'', null, null)', pg_temp.a('req')));
select pg_temp.try(format('select public.convert_prospect_to_client(%s)', pg_temp.a('req')));
select pg_temp.try(format('select public.quote_request(%s)', pg_temp.a('req')));
select pg_temp.try(format('select public.request_property(%s)', pg_temp.a('req')));
select pg_temp.try(format('select public.resolve_issue(%s)', pg_temp.a('issue')));
select pg_temp.try(format('select public.set_property_instructions(%s, ''hijacked'')', pg_temp.a('prop')));
select pg_temp.try(format('select public.set_property_supplies(%s, ''hijacked'')', pg_temp.a('prop')));
select pg_temp.try(format('select public.report_issue(%s, ''other'', ''x'')', pg_temp.a('job')));
select pg_temp.try(format('select public.send_job_message(%s, ''hi'')', pg_temp.a('job')));
select pg_temp.try(format('select public.set_checklist_item(%s, true)', pg_temp.a('item')));
select pg_temp.try(format('select public.set_job_times(%s, now() + interval ''1 day'', now() + interval ''25 hours'')', pg_temp.a('job')));
select pg_temp.try(format('select public.delete_property(%s)', pg_temp.a('prop')));
select pg_temp.try(format('select public.delete_client(%s)', pg_temp.a('client')));

-- Reads return nothing of org A.
select pg_temp.check(
  (select (r ->> 'entries')::int = 0 and r ->> 'hourly_rate_cents' is null
     from public.preview_pay((select v::uuid from a where k = 'cleaner'), current_date - 3650, current_date) r),
  'preview_pay: no org A time and no org A pay rate');
select pg_temp.check((select count(*) from public.job_team((select v::uuid from a where k = 'job'))) = 0, 'job_team: no org A team');
select pg_temp.check(public.job_chat((select v::uuid from a where k = 'job')) is null, 'job_chat: no org A messages');
select pg_temp.check(public.job_photo_rule((select v::uuid from a where k = 'job')) is null, 'job_photo_rule: org A job not found');
select pg_temp.check(not public.can_see_property_history((select v::uuid from a where k = 'prop')),
  'property_history: org A property not found');
select pg_temp.check((public.geofence_check((select v::uuid from a where k = 'prop'), 43.7, -79.4, 5)).distance_m is null,
  'geofence_check: org A property location not used');
select pg_temp.check(
  not exists (select 1 from a_names where position(n in public.owner_insights(current_date - 200, current_date + 200)::text) > 0),
  'owner_insights mentions no org A client');

-- ───────────────────────── Org B cleaner and client attack org A ─────────────────────────

select pg_temp.act_as('cleanerb@test');
select pg_temp.try(format('select public.check_in(%s, null, null, null, ''x'')', pg_temp.a('job')));
select pg_temp.try(format('select public.check_out(%s, null, null, null, ''x'', true)', pg_temp.a('job')));
select pg_temp.try(format('select public.set_checklist_item(%s, true)', pg_temp.a('item')));
select pg_temp.try(format('select public.send_job_message(%s, ''hi'')', pg_temp.a('job')));
select pg_temp.try(format('select public.report_issue(%s, ''other'', ''x'')', pg_temp.a('job')));
select pg_temp.try(format('select public.set_job_status(%s, ''completed'')', pg_temp.a('job')));
select pg_temp.try(format('select public.accept_agreement(%s, ''Cleaner B'')', pg_temp.a('agreement')));
select pg_temp.check(not exists (select 1 from public.cleaner_clients() c
                                  where c.id::text = (select v from a where k = 'client')),
  'cleaner_clients: no org A client');

select pg_temp.act_as('clientb@test');
select pg_temp.try(format('select public.respond_to_quote(%s, true)', pg_temp.a('quote')));
select pg_temp.try(format('select public.request_job_change(%s, ''x'', null, null)', pg_temp.a('job')));
select pg_temp.try(format('select public.set_job_client_note(%s, ''hijacked'')', pg_temp.a('job')));
select pg_temp.try(format('select public.set_property_instructions(%s, ''hijacked'')', pg_temp.a('prop')));
select pg_temp.try(format('select public.set_property_supplies(%s, ''hijacked'')', pg_temp.a('prop')));
select pg_temp.try(format('select public.set_property_household(%s, 1::smallint, 0::smallint, null, null, null, null, null)', pg_temp.a('prop')));
select pg_temp.try(format('select public.set_request_household(%s, 1::smallint, 0::smallint, null, null, null, null, null)', pg_temp.a('req')));
select pg_temp.try(format('select public.withdraw_request(%s)', pg_temp.a('req')));
select pg_temp.try(format('select public.submit_booking_request(%s, null, ''x'', null, ''standard'', null, current_date + 7, ''any'', null, null)', pg_temp.a('prop')));
select pg_temp.try(format('select public.send_job_message(%s, ''hi'')', pg_temp.a('job')));

reset role;
select pg_temp.act_as('');
select pg_temp.check(pg_temp.org_a_digest() = current_setting('t.digest'), 'org A data is unchanged after every attack');
select pg_temp.check(
  (select count(*) from public.job_checklist_items where org_id = 'b0000000-0000-4000-8000-000000000000')::text
    = current_setting('t.b_checklist'),
  'an org A checklist template was not copied into an org B job');
select pg_temp.check(
  (select count(*) from public.line_items where org_id = 'b0000000-0000-4000-8000-000000000000')::text
    = current_setting('t.b_lines'),
  'an org A job was not billed on an org B invoice');
select pg_temp.check(
  not exists (select 1 from public.booking_requests r join public.properties p on p.id = r.property_id
               where r.org_id <> p.org_id),
  'no booking request points at another org''s property');

-- ───────────────────────── Org B still works on its own data ─────────────────────────

set role authenticated;
select pg_temp.act_as('ownerb@test');
select pg_temp.check(
  public.create_job((select id from public.properties limit 1), 'B second job', now() + interval '1 day',
                    now() + interval '1 day 2 hours', null, null, null, 5000) is not null,
  'org B owner can create a job on an org B property');
select set_config('t.b_inv', public.create_invoice((select id from public.clients limit 1))::text, false);
select public.save_line_item(null, null, current_setting('t.b_inv')::uuid, 'Clean', 1, 10000, true);
select public.send_invoice(current_setting('t.b_inv')::uuid);
select pg_temp.check((select number from public.invoices where id = current_setting('t.b_inv')::uuid) = 'INV-0002',
                     'org B''s numbering continues per org (INV-0002)');
select pg_temp.check((select org_id from public.invoices where id = current_setting('t.b_inv')::uuid)
                     = 'b0000000-0000-4000-8000-000000000000', 'RPC-created rows land in the caller''s org');

reset role;
select pg_temp.act_as('');
set role service_role;
reset role;
update public.organizations set stripe_account_id = 'acct_testorgb', stripe_charges_enabled = true
 where id = 'b0000000-0000-4000-8000-000000000000';
set role service_role;
select public.record_stripe_payment(current_setting('t.b_inv')::uuid, 500, 'cs_test_org_b', 'pi_test_org_b', 'acct_testorgb');
reset role;
select pg_temp.check((select org_id from public.payments where stripe_session_id = 'cs_test_org_b')
                     = 'b0000000-0000-4000-8000-000000000000',
                     'a Stripe payment (no caller org) is recorded in the invoice''s org');

\echo 'ALL DEFINER CHECKS PASSED'
