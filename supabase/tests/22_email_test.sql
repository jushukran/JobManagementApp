-- Transactional email outbox: events enqueue once, the log is owner-read only and org-scoped, and only the
-- service role claims and finishes sends. Runs after 21 and reuses the fixture (org A = default org with
-- owner@test; org B = b0000000-…, ownerb@test / cleanerb@test / clientb@test, B client shared@test).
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

-- Rows of email_log the caller can see, by org (A, B).
create function pg_temp.seen(p_org uuid) returns bigint language sql as $$
  select count(*) from public.email_log where org_id = p_org
$$;
grant execute on function pg_temp.seen(uuid) to authenticated;

begin;
set client_min_messages = notice;

-- ───────────────────────── Grants ─────────────────────────

select pg_temp.check(
  not has_function_privilege('authenticated', 'public.claim_emails(integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_emails(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.finish_email(uuid, boolean, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.enqueue_email(uuid, text, uuid, text, text, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.enqueue_job_reminders(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.email_due()', 'execute')
  and has_function_privilege('service_role', 'public.claim_emails(integer)', 'execute')
  and has_function_privilege('service_role', 'public.finish_email(uuid, boolean, text, text)', 'execute'),
  'only the service role can claim and finish emails; nobody can enqueue through the API');

select pg_temp.check(
  not has_table_privilege('authenticated', 'public.email_log', 'insert')
  and not has_table_privilege('authenticated', 'public.email_log', 'update')
  and not has_table_privilege('authenticated', 'public.email_log', 'delete')
  and not has_table_privilege('anon', 'public.email_log', 'select'),
  'email_log is read-only for signed-in users and invisible to anon');

-- ───────────────────────── Events enqueue (org B, through the real RPCs) ─────────────────────────

update public.business_settings set email = 'office@orgb.test'
 where org_id = 'b0000000-0000-4000-8000-000000000000';

select pg_temp.check(
  exists (select 1 from public.email_log where org_id = 'b0000000-0000-4000-8000-000000000000'
             and kind = 'request_new' and to_email = 'ownerb@test')
  and exists (select 1 from public.email_log where org_id = public.default_org_id()
                 and kind = 'request_new' and to_email = 'owner@test'),
  'a new booking request emails the owners of its own org');

select pg_temp.check(
  not exists (select 1 from public.email_log e join public.booking_requests r on r.id = e.ref_id
               where e.kind = 'request_new' and e.org_id <> r.org_id)
  and not exists (select 1 from public.email_log e
                   where e.kind = 'request_new'
                     and not exists (select 1 from public.org_members m join public.profiles p on p.id = m.user_id
                                      where m.org_id = e.org_id and m.role = 'owner' and p.email = e.to_email)),
  'request emails never go to another org or to a non-owner');

set role authenticated;
select pg_temp.act_as('ownerb@test');

create temp table ids (k text primary key, v uuid);
insert into ids select 'client', id from public.clients where email = 'shared@test';
insert into ids select 'quote', public.create_quote((select v from ids where k = 'client'));
select public.save_line_item(p_id => null, p_invoice_id => null, p_quote_id => (select v from ids where k = 'quote'), p_description => 'Deep clean',
                             p_quantity => 1, p_unit_price_cents => 20000);
select public.send_quote((select v from ids where k = 'quote'));

select pg_temp.check(
  (select count(*) = 1 and bool_and(to_email = 'shared@test' and payload->>'number' like 'Q%'
                                     and (payload->>'total_cents')::bigint = 22600
                                     and payload->>'reply_to' = 'office@orgb.test'
                                     and payload->>'path' = '/quote/' || ref_id
                                     and jsonb_array_length(payload->'lines') = 1)
     from public.email_log where kind = 'quote_sent' and ref_id = (select v from ids where k = 'quote')),
  'sending a quote emails the client once, with the total, lines, link and the org''s reply-to');

insert into ids select 'invoice', public.create_invoice((select v from ids where k = 'client'));
select public.save_line_item(p_id => null, p_quote_id => null, p_invoice_id => (select v from ids where k = 'invoice'), p_description => 'Standard clean',
                             p_quantity => 2, p_unit_price_cents => 5000);
select public.send_invoice((select v from ids where k = 'invoice'));

select pg_temp.check(
  (select count(*) = 1 and bool_and(to_email = 'shared@test' and (payload->>'total_cents')::bigint = 11300
                                     and payload->>'due_date' is not null
                                     and (payload->>'pay_online')::boolean = false
                                     and payload->>'path' = '/invoice/' || ref_id)
     from public.email_log where kind = 'invoice_sent' and ref_id = (select v from ids where k = 'invoice')),
  'sending an invoice emails the client once (no card link while the business can''t take cards)');

insert into ids select 'request', id from public.booking_requests
 where org_id = 'b0000000-0000-4000-8000-000000000000' and status = 'new' limit 1;
select public.close_request((select v from ids where k = 'request'), 'declined', 'Fully booked that week');

select pg_temp.check(
  (select count(*) = 1 and bool_and(to_email = 'clientb@test' and payload->>'outcome' = 'declined'
                                     and payload->>'response' = 'Fully booked that week')
     from public.email_log where kind = 'request_answered' and ref_id = (select v from ids where k = 'request')),
  'answering a request emails the person who asked');

-- ───────────────────────── Cross-org leak ─────────────────────────

select pg_temp.check(pg_temp.seen('b0000000-0000-4000-8000-000000000000') >= 4
                     and pg_temp.seen(public.default_org_id()) = 0,
  'org B owner sees org B''s email log and none of org A''s');

select pg_temp.act_as('owner@test');
select pg_temp.check(pg_temp.seen(public.default_org_id()) > 0
                     and pg_temp.seen('b0000000-0000-4000-8000-000000000000') = 0,
  'org A owner sees org A''s email log and none of org B''s');

select pg_temp.act_as('clientb@test');
select pg_temp.check((select count(*) from public.email_log) = 0, 'a client sees no email log, not even their own');
select pg_temp.act_as('cleanerb@test');
select pg_temp.check((select count(*) from public.email_log) = 0, 'a cleaner sees no email log');
select pg_temp.act_as('');
select pg_temp.check((select count(*) from public.email_log) = 0, 'a caller with no org sees no email log');

select pg_temp.act_as('ownerb@test');
select pg_temp.expect_error($$insert into public.email_log (org_id, kind, dedupe_key, to_email, payload)
  values ('b0000000-0000-4000-8000-000000000000', 'quote_sent', 'x', 'victim@test', '{}')$$,
  'an owner cannot write to the email log');
select pg_temp.expect_error($$update public.email_log set to_email = 'victim@test' where kind = 'quote_sent'$$,
  'an owner cannot redirect a queued email');
select pg_temp.expect_error('select public.claim_emails(10)', 'an owner cannot claim emails');
select pg_temp.expect_error($$select public.enqueue_email('b0000000-0000-4000-8000-000000000000', 'quote_sent',
  null, 'y', 'victim@test', '{}')$$, 'an owner cannot enqueue an email');

reset role;

-- ───────────────────────── Idempotency ─────────────────────────

select public.enqueue_email('b0000000-0000-4000-8000-000000000000', 'quote_sent',
  (select v from ids where k = 'quote'), 'quote_sent:' || (select v from ids where k = 'quote'), 'shared@test', '{}');
update public.quotes set status = 'draft' where id = (select v from ids where k = 'quote');
update public.quotes set status = 'sent' where id = (select v from ids where k = 'quote');
select pg_temp.check(
  (select count(*) from public.email_log where kind = 'quote_sent' and ref_id = (select v from ids where k = 'quote')) = 1,
  'the same event never queues a second email');

select pg_temp.check(
  (select count(*) from public.email_log
    where dedupe_key = 'quote_sent:' || (select v from ids where k = 'quote')
      and org_id = public.default_org_id()) = 0,
  'a dedupe key is per org');

-- ───────────────────────── Job reminders ─────────────────────────

update public.organizations set timezone = 'America/Vancouver' where id = 'b0000000-0000-4000-8000-000000000000';
insert into ids
select 'job', j.id from public.jobs j where j.org_id = 'b0000000-0000-4000-8000-000000000000' limit 1;
update public.jobs set status = 'scheduled',
       scheduled_start = timestamp '2030-01-02 12:00' at time zone 'America/Vancouver',
       scheduled_end   = timestamp '2030-01-02 14:00' at time zone 'America/Vancouver'
 where id = (select v from ids where k = 'job');

select pg_temp.check(
  public.enqueue_job_reminders(timestamp '2030-01-01 08:00' at time zone 'America/Vancouver') = 0,
  'no reminder before 09:00 (org time) the day before');
select pg_temp.check(
  public.enqueue_job_reminders(timestamp '2030-01-01 10:00' at time zone 'America/Vancouver') >= 1
  and public.enqueue_job_reminders(timestamp '2030-01-01 11:00' at time zone 'America/Vancouver') = 0,
  'one reminder the day before, never twice');
select pg_temp.check(
  (select bool_and(to_email = 'shared@test' and payload->>'starts' like 'Wednesday, January 2 at 12:00 PM'
                   and org_id = 'b0000000-0000-4000-8000-000000000000')
     from public.email_log where kind = 'job_reminder' and ref_id = (select v from ids where k = 'job')),
  'the reminder goes to the job''s client with the start in the org''s time zone');
select pg_temp.check(
  public.enqueue_job_reminders(timestamp '2030-01-02 10:00' at time zone 'America/Vancouver') = 0,
  'no reminder on the day itself');

update public.jobs set scheduled_start = timestamp '2030-01-03 12:00' at time zone 'America/Vancouver',
                       scheduled_end   = timestamp '2030-01-03 14:00' at time zone 'America/Vancouver'
 where id = (select v from ids where k = 'job');
select pg_temp.check(
  public.enqueue_job_reminders(timestamp '2030-01-02 10:00' at time zone 'America/Vancouver') = 1,
  'a rescheduled job gets a reminder for its new day');

update public.jobs set status = 'cancelled', scheduled_start = timestamp '2030-01-04 12:00' at time zone 'America/Vancouver',
                       scheduled_end = timestamp '2030-01-04 14:00' at time zone 'America/Vancouver'
 where id = (select v from ids where k = 'job');
select pg_temp.check(
  public.enqueue_job_reminders(timestamp '2030-01-03 10:00' at time zone 'America/Vancouver') = 0,
  'a cancelled job gets no reminder');

-- ───────────────────────── Sending (service role) ─────────────────────────

-- Only this test's rows are fresh enough to claim.
update public.email_log set created_at = now() - interval '3 days' where created_at < now() - interval '1 second'
   and ref_id is distinct from (select v from ids where k = 'quote');

set role service_role;
create temp table claimed as select * from public.claim_emails(100);
select pg_temp.check(
  (select count(*) from claimed) >= 1 and (select bool_and(status = 'sending' and attempts = 1) from claimed),
  'claiming marks emails as sending');
select pg_temp.check((select count(*) from public.claim_emails(100)) = 0 and not public.email_due(),
  'a claimed email is not claimed again right away');

select public.finish_email((select id from claimed where kind = 'quote_sent'), true, 're_123');
select pg_temp.check(
  (select status = 'sent' and provider_id = 're_123' and sent_at is not null from public.email_log
    where id = (select id from claimed where kind = 'quote_sent')),
  'a delivered email is marked sent');
select public.finish_email((select id from claimed where kind = 'quote_sent'), false, null, 'late duplicate');
select pg_temp.check(
  (select status = 'sent' from public.email_log where id = (select id from claimed where kind = 'quote_sent')),
  'a sent email is never set back to failed');
reset role;

update public.email_log set status = 'failed', claimed_at = now() - interval '11 minutes'
 where id in (select id from claimed where kind <> 'quote_sent');
set role service_role;
select pg_temp.check(public.email_due() and (select count(*) from public.claim_emails(100)) >= 1,
  'a failed email is retried after 10 minutes');
reset role;
update public.email_log set status = 'failed', attempts = 3, claimed_at = now() - interval '11 minutes'
 where id in (select id from claimed where kind <> 'quote_sent');
set role service_role;
select pg_temp.check(not public.email_due() and (select count(*) from public.claim_emails(100)) = 0,
  'after 3 attempts an email is given up');
reset role;

-- ───────────────────────── Quota (Resend free plan: 90/day, 2,900/month with margin) ─────────────────────────

select pg_temp.check(
  not has_function_privilege('authenticated', 'public.email_quota_left()', 'execute')
  and not has_function_privilege('anon', 'public.email_quota_left()', 'execute'),
  'the quota is not visible through the API');

create temp table quota0 as select public.email_quota_left() as n;
grant select on quota0 to service_role;
select public.enqueue_email(public.default_org_id(), 'quote_sent', null, 'quota-probe', 'probe@test', '{}');
insert into public.email_log (org_id, kind, dedupe_key, to_email, payload, status, sent_at)
select public.default_org_id(), 'quote_sent', 'quota-day-' || g, 'x@test', '{}', 'sent', now()
  from generate_series(1, 90) g;
select pg_temp.check(public.email_quota_left() = 0, '90 sent today use up the daily quota');
set role service_role;
select pg_temp.check(not public.email_due() and (select count(*) from public.claim_emails(100)) = 0,
  'over the daily quota nothing is claimed, and the cron does not call the sender');
reset role;
select pg_temp.check((select status from public.email_log where dedupe_key = 'quota-probe') = 'queued',
  'an email over the quota stays queued for later');

update public.email_log set sent_at = date_trunc('day', now(), 'UTC') - interval '1 minute'
 where dedupe_key like 'quota-day-%';
select pg_temp.check(public.email_quota_left() > 0 or date_trunc('day', now(), 'UTC') = date_trunc('month', now(), 'UTC'),
  'yesterday''s emails don''t count against today');

insert into public.email_log (org_id, kind, dedupe_key, to_email, payload, status, sent_at)
select public.default_org_id(), 'quote_sent', 'quota-month-' || g, 'x@test', '{}', 'sent',
       date_trunc('month', now(), 'UTC') + interval '1 second'
  from generate_series(1, 2900) g;
select pg_temp.check(public.email_quota_left() = 0, '2,900 sent this month use up the monthly quota');

delete from public.email_log where dedupe_key like 'quota-%' and dedupe_key <> 'quota-probe';
select pg_temp.check(public.email_quota_left() = (select n from quota0), 'the quota frees up again');
set role service_role;
select pg_temp.check(public.email_due() and exists (select 1 from public.claim_emails(100) where dedupe_key = 'quota-probe'),
  'under the quota the waiting email is claimed');
select pg_temp.check(public.email_quota_left() = (select n from quota0) - (select count(*) from public.email_log
                       where status = 'sending' and claimed_at >= date_trunc('day', now(), 'UTC')
                         and dedupe_key = 'quota-probe'),
  'an email being sent counts against the quota');
reset role;

rollback;

\echo 'ALL EMAIL CHECKS PASSED'
