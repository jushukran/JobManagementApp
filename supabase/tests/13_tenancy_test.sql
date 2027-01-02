-- Multi-tenant isolation (the "must never break" invariant). Adds a second org (B) with a row in every tenant
-- table, then checks the catalog shape and that no role in either org can read, write or reference the
-- other org's rows. Runs after 12 in the same database, so org #1 (A) already holds every earlier test's data.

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

create function pg_temp.uid(p_email text) returns uuid language sql as $$
  select id from auth.users where email = p_email
$$;

-- Every table that must carry org_id (everything in public except identity and the org tables).
create function pg_temp.tenant_tables() returns setof text language sql as $$
  select c.relname::text from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
     and c.relname not in ('profiles', 'organizations', 'org_members')
   order by 1
$$;

-- Rows of each tenant table the caller can see that are NOT in the caller's current org.
create function pg_temp.foreign_rows() returns table (tbl text, n bigint) language plpgsql as $$
declare
  t text;
begin
  for t in select pg_temp.tenant_tables() loop
    tbl := t;
    execute format('select count(*) from public.%I where org_id is distinct from public.current_org()', t) into n;
    return next;
  end loop;
end $$;

grant execute on function pg_temp.foreign_rows(), pg_temp.tenant_tables() to authenticated;
set client_min_messages = notice;

-- ───────────────────────── Catalog shape ─────────────────────────

select pg_temp.check(
  not exists (select 1 from pg_temp.tenant_tables() t
               where not exists (select 1 from information_schema.columns c
                                  where c.table_schema = 'public' and c.table_name = t
                                    and c.column_name = 'org_id' and c.is_nullable = 'NO')),
  'every tenant table has a not-null org_id');

select pg_temp.check(
  not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
                 and not c.relrowsecurity),
  'every public table has RLS on');

select pg_temp.check(
  not exists (select 1 from pg_temp.tenant_tables() t
               where not exists (select 1 from pg_policies p
                                  where p.schemaname = 'public' and p.tablename = t and p.policyname = 'org_scope'
                                    and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
                                    and p.qual like '%current_org()%' and p.with_check like '%current_org()%')),
  'every tenant table has the restrictive org_scope policy');

-- Every single-column FK out of a tenant table (other than to organizations) has an (org_id, col) twin.
select pg_temp.check(
  not exists (
    select 1 from pg_constraint c
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace and cardinality(c.conkey) = 1
       and c.conrelid::regclass::text in (select 'public.' || t from pg_temp.tenant_tables() t
                                          union select t from pg_temp.tenant_tables() t)
       and c.confrelid <> 'public.organizations'::regclass
       and not exists (
         select 1 from pg_constraint d
          where d.contype = 'f' and d.conrelid = c.conrelid and cardinality(d.conkey) = 2
            and d.conkey[2] = c.conkey[1]
            and d.conkey[1] = (select attnum from pg_attribute where attrelid = c.conrelid and attname = 'org_id'))),
  'every reference out of a tenant table stays inside the row''s org');

-- Unique indexes without org_id are global on purpose; a new one must be added here after review.
select pg_temp.check(
  not exists (
    select 1 from pg_index i
      join pg_class ix on ix.oid = i.indexrelid
      join pg_class t on t.oid = i.indrelid
     where i.indisunique and t.relnamespace = 'public'::regnamespace
       and t.relname in (select pg_temp.tenant_tables())
       and not exists (select 1 from pg_attribute a where a.attrelid = t.oid and a.attname = 'org_id'
                          and a.attnum = any (i.indkey))
       and ix.relname not in (
         -- random-uuid keys and globally unique external ids
         'agreement_acceptances_pkey', 'booking_requests_pkey', 'checklist_template_items_pkey',
         'checklist_templates_pkey', 'clients_pkey', 'contractor_agreements_pkey', 'invoices_pkey',
         'job_assignments_pkey', 'job_checklist_items_pkey', 'job_issues_pkey', 'job_messages_pkey',
         'job_photos_pkey', 'jobs_pkey', 'line_items_pkey', 'pay_statements_pkey', 'payments_pkey',
         'properties_pkey', 'quotes_pkey', 'recurrences_pkey', 'time_entries_pkey', 'org_invites_pkey', 'email_log_pkey', 'access_log_pkey',
         'org_subscriptions_stripe_customer_id_key', 'org_subscriptions_stripe_subscription_id_key',
         'job_photos_storage_path_key', 'payments_stripe_session_id_key',
         -- scoped by a parent that is itself org-scoped, or per person on purpose
         'checklist_template_items_template_id_position_key', 'jobs_recurrence_occurrence_key',
         'booking_requests_one_open_change', 'time_entries_one_open_per_cleaner')),
  'no unexpected global unique key on a tenant table (numbers, versions, emails are per org)');

-- ───────────────────────── Org B fixture ─────────────────────────

select pg_temp.act_as('');
insert into auth.users (email) values ('ownerb@test'), ('cleanerb@test'), ('clientb@test'), ('both@test'), ('late@test');
select pg_temp.check(
  (select count(*) from public.org_members m join public.profiles p on p.id = m.user_id
    where p.email = 'late@test' and m.org_id = public.default_org_id() and m.role = 'pending') = 1,
  'signups still join org #1 as pending');

insert into public.organizations (id, slug, name) values ('b0000000-0000-4000-8000-000000000000', 'org-b', 'Org B');
insert into public.business_settings (org_id, business_name) values ('b0000000-0000-4000-8000-000000000000', 'Org B');

-- Move the B users (postgres, no caller: the guard would refuse role changes, so it is off for the fixture).
alter table public.profiles disable trigger profiles_guard_role;
insert into public.org_members (org_id, user_id)
  select 'b0000000-0000-4000-8000-000000000000', id from public.profiles
   where email in ('ownerb@test', 'cleanerb@test', 'clientb@test', 'both@test');
update public.profiles set active_org_id = 'b0000000-0000-4000-8000-000000000000', role = 'owner'   where email = 'ownerb@test';
update public.profiles set active_org_id = 'b0000000-0000-4000-8000-000000000000', role = 'cleaner', hourly_rate_cents = 2500 where email = 'cleanerb@test';
update public.profiles set active_org_id = 'b0000000-0000-4000-8000-000000000000', role = 'client'  where email = 'clientb@test';
update public.profiles set active_org_id = 'b0000000-0000-4000-8000-000000000000', role = 'cleaner' where email = 'both@test';
alter table public.profiles enable trigger profiles_guard_role;
delete from public.org_members where org_id = public.default_org_id()
   and user_id in (select id from public.profiles where email in ('ownerb@test', 'cleanerb@test', 'clientb@test'));
-- both@test: cleaner in org B and (still) pending in org A.

select pg_temp.check(
  (select role from public.org_members where user_id = pg_temp.uid('cleanerb@test')
      and org_id = 'b0000000-0000-4000-8000-000000000000') = 'cleaner'
  and (select hourly_rate_cents from public.org_members where user_id = pg_temp.uid('cleanerb@test')) = 2500,
  'profile changes are mirrored into the membership of the profile''s org');

-- One row in every tenant table for org B.
do $$
declare
  b uuid := 'b0000000-0000-4000-8000-000000000000';
  ob uuid := pg_temp.uid('ownerb@test');
  cb uuid := pg_temp.uid('cleanerb@test');
  kb uuid := pg_temp.uid('clientb@test');
  v_client uuid; v_prop uuid; v_tpl uuid; v_rec uuid; v_job uuid; v_quote uuid; v_inv uuid; v_pay uuid; v_agr uuid;
begin
  insert into public.clients (org_id, name, email, profile_id) values (b, 'B Client', 'shared@test', kb) returning id into v_client;
  insert into public.properties (org_id, client_id, address) values (b, v_client, '1 B St') returning id into v_prop;
  insert into public.checklist_templates (org_id, name) values (b, 'B tpl') returning id into v_tpl;
  insert into public.checklist_template_items (org_id, template_id, position, label) values (b, v_tpl, 1, 'Dust');
  insert into public.recurrences (org_id, property_id, title, freq, weekday, start_date, start_time)
    values (b, v_prop, 'B weekly', 'weekly', 1, current_date, '09:00') returning id into v_rec;
  insert into public.jobs (org_id, property_id, title, scheduled_start, scheduled_end)
    values (b, v_prop, 'B job', now(), now() + interval '2 hours') returning id into v_job;
  insert into public.job_assignments (org_id, job_id, cleaner_id) values (b, v_job, cb);
  insert into public.job_checklist_items (org_id, job_id, position, label) values (b, v_job, 1, 'Dust');
  insert into public.time_entries (org_id, job_id, cleaner_id, check_out_at) values (b, v_job, cb, now() + interval '1 hour');
  insert into public.job_photos (org_id, job_id, kind, storage_path, taken_by) values (b, v_job, 'after', v_job || '/b.jpg', cb);
  insert into public.job_issues (org_id, job_id, kind, reported_by) values (b, v_job, 'other', cb);
  insert into public.job_messages (org_id, job_id, body, sender_id) values (b, v_job, 'hi from B', cb);
  insert into public.quotes (org_id, client_id, tax_rate_bp) values (b, v_client, 1300) returning id into v_quote;
  insert into public.invoices (org_id, client_id, tax_rate_bp, status) values (b, v_client, 1300, 'sent') returning id into v_inv;
  insert into public.line_items (org_id, invoice_id, description, position, unit_price_cents, quantity) values (b, v_inv, 'Clean', 1, 1000, 1);
  insert into public.payments (org_id, invoice_id, amount_cents, paid_on, method) values (b, v_inv, 500, current_date, 'cash');
  insert into public.pay_statements (org_id, number, cleaner_id, period_start, period_end, total_minutes, hourly_rate_cents, total_cents)
    values (b, 'PAY-0001', cb, current_date, current_date, 60, 2500, 2500);
  insert into public.contractor_agreements (org_id, version, title, body) values (b, 1, 'B agreement', 'text') returning id into v_agr;
  insert into public.agreement_acceptances (org_id, agreement_id, cleaner_id, signed_name) values (b, v_agr, cb, 'Cleaner B');
  insert into public.booking_requests (org_id, requester_id, client_id) values (b, kb, v_client);
  insert into storage.objects (bucket_id, name, owner_id) values ('job-photos', v_job || '/b.jpg', cb::text);
  insert into public.org_invites (org_id, email, role) values (b, 'invite-b@test', 'cleaner'),
    (public.default_org_id(), 'invite-a@test', 'cleaner');
end $$;

select pg_temp.check(
  (select bool_and(n > 0) from (
         select (xpath('/row/c/text()', query_to_xml(format(
           'select count(*) as c from public.%I where org_id = ''b0000000-0000-4000-8000-000000000000''', t), false, true, '')))[1]::text::int as n
           from pg_temp.tenant_tables() t) x)
  and (select bool_and(n > 0) from (
         select (xpath('/row/c/text()', query_to_xml(format(
           'select count(*) as c from public.%I where org_id = public.default_org_id()', t), false, true, '')))[1]::text::int as n
           from pg_temp.tenant_tables() t) x),
  'both orgs have rows in every tenant table (so the sweeps below are not vacuous)');

-- An org-A storage object to aim at.
insert into storage.objects (bucket_id, name, owner_id)
  select 'job-photos', id || '/a.jpg', null from public.jobs where org_id = public.default_org_id() limit 1;

-- ───────────────────────── Nobody sees another org's rows ─────────────────────────

set role authenticated;

select pg_temp.act_as('owner@test');
select pg_temp.check(public.current_org() = public.default_org_id(), 'org A owner acts in org A');
select pg_temp.check(not exists (select 1 from pg_temp.foreign_rows() where n > 0), 'org A owner: no org B row in any table');
select pg_temp.check((select count(*) from public.business_settings) = 1, 'org A owner sees only its own settings row');
select pg_temp.check(not exists (select 1 from public.profiles where email like '%b@test'), 'org A owner sees no org B profiles');
select pg_temp.check(not exists (select 1 from public.org_members where org_id <> public.default_org_id()),
                     'org A owner sees no org B memberships');
select pg_temp.check((select count(*) from public.organizations) = 1, 'org A owner sees only org A');

select pg_temp.act_as('ownerb@test');
select pg_temp.check(public.current_org() = 'b0000000-0000-4000-8000-000000000000' and public.is_owner(),
                     'org B owner acts in org B as owner');
select pg_temp.check(not exists (select 1 from pg_temp.foreign_rows() where n > 0), 'org B owner: no org A row in any table');
select pg_temp.check((select count(*) from public.jobs) = 1 and (select count(*) from public.clients) = 1,
                     'org B owner sees its own job and client');
select pg_temp.check((select count(*) from public.profiles) = 4, 'org B owner sees exactly org B members'' profiles');

select pg_temp.act_as('cleanerb@test');
select pg_temp.check(not exists (select 1 from pg_temp.foreign_rows() where n > 0), 'org B cleaner: no org A row in any table');
select pg_temp.check((select count(*) from public.jobs) = 1, 'org B cleaner sees the assigned job');

select pg_temp.act_as('clientb@test');
select pg_temp.check(not exists (select 1 from pg_temp.foreign_rows() where n > 0), 'org B client: no org A row in any table');
select pg_temp.check((select count(*) from public.jobs) = 1 and public.my_client_id() is not null,
                     'org B client sees their own job');

select pg_temp.act_as('chat-c1@test');
select pg_temp.check(public.my_role() = 'cleaner' and not exists (select 1 from pg_temp.foreign_rows() where n > 0),
                     'org A cleaner: no org B row in any table');
select pg_temp.act_as('chat-client@test');
select pg_temp.check(public.my_role() = 'client' and not exists (select 1 from pg_temp.foreign_rows() where n > 0),
                     'org A client: no org B row in any table');

-- And every user of either org, whatever their role (owners, cleaners, clients, pending, deactivated).
reset role;
create temp table all_users as select id from public.profiles;
grant select on all_users to authenticated;
set role authenticated;
create function pg_temp.users_seeing_foreign_rows() returns bigint language plpgsql as $$
declare
  u uuid;
  v_bad bigint := 0;
begin
  for u in select id from all_users loop
    perform set_config('request.jwt.claim.sub', u::text, false);
    if exists (select 1 from pg_temp.foreign_rows() where n > 0) then
      v_bad := v_bad + 1;
      raise warning 'user % sees foreign rows in %', u, (select string_agg(tbl, ', ') from pg_temp.foreign_rows() where n > 0);
    end if;
  end loop;
  return v_bad;
end $$;
select pg_temp.check((select count(*) from all_users) >= 25, 'sweep covers every user of both orgs (25+)');
select pg_temp.check(pg_temp.users_seeing_foreign_rows() = 0,
                     'no user of either org sees a row outside their current org in any table');

-- ───────────────────────── No writes or references across orgs ─────────────────────────

select pg_temp.act_as('ownerb@test');
select pg_temp.expect_error(
  $$insert into public.clients (org_id, name) values (public.default_org_id(), 'smuggled')$$,
  'org B owner cannot insert a row into org A');
insert into public.checklist_templates (name) values ('B second tpl');
select pg_temp.check((select org_id from public.checklist_templates where name = 'B second tpl') = 'b0000000-0000-4000-8000-000000000000',
                     'a row inserted without org_id lands in the caller''s org');
select pg_temp.expect_error(
  $$update public.checklist_templates set org_id = public.default_org_id() where name = 'B second tpl'$$,
  'org B owner cannot move a row into org A');
reset role;
select set_config('cleanops.a_client', (select id::text from public.clients where org_id = public.default_org_id() limit 1), false);
select set_config('cleanops.a_job', (select id::text from public.jobs where org_id = public.default_org_id() limit 1), false);
select set_config('cleanops.a_cleaner', pg_temp.uid('chat-c1@test')::text, false);
set role authenticated;
select pg_temp.expect_error(
  $$insert into public.properties (client_id, address) values (current_setting('cleanops.a_client')::uuid, 'x')$$,
  'org B owner cannot attach a property to an org A client');
select pg_temp.expect_error(
  $$insert into public.job_assignments (job_id, cleaner_id)
      values ((select id from public.jobs limit 1), current_setting('cleanops.a_cleaner')::uuid)$$,
  'org B owner cannot assign a cleaner who is not an org B member');
with u as (update public.jobs set title = 'hijacked' where id = current_setting('cleanops.a_job')::uuid returning 1)
select pg_temp.check((select count(*) from u) = 0, 'org B owner cannot update an org A job');
with d as (delete from public.clients where id = current_setting('cleanops.a_client')::uuid returning 1)
select pg_temp.check((select count(*) from d) = 0, 'org B owner cannot delete an org A client');
with u as (update public.profiles set role = 'pending' where email = 'gps1@test' returning 1)
select pg_temp.check((select count(*) from u) = 0, 'org B owner cannot change an org A member''s profile');
with u as (update public.business_settings set business_name = 'hijacked' where org_id = public.default_org_id() returning 1)
select pg_temp.check((select count(*) from u) = 0, 'org B owner cannot change org A settings');

-- ───────────────────────── Helpers and storage ─────────────────────────

select pg_temp.check(not public.can_view_job(current_setting('cleanops.a_job')::uuid)
                     and not public.can_work_job(current_setting('cleanops.a_job')::uuid),
                     'org B owner cannot view or work an org A job');
select pg_temp.check((select count(*) from storage.objects where bucket_id = 'job-photos') = 1,
                     'org B owner reads only org B photo files');
with d as (delete from storage.objects where name like current_setting('cleanops.a_job') || '/%' returning 1)
select pg_temp.check((select count(*) from d) = 0, 'org B owner cannot delete an org A photo file');
select pg_temp.expect_error(
  $$insert into storage.objects (bucket_id, name) values ('job-photos', current_setting('cleanops.a_job') || '/evil.jpg')$$,
  'org B owner cannot upload into an org A job');

select pg_temp.act_as('cleanerb@test');
select pg_temp.check(public.is_assigned((select id from public.jobs limit 1)), 'org B cleaner is assigned to the org B job');
select pg_temp.check(public.needs_agreement(auth.uid()) = false, 'agreement status is read from the cleaner''s own org');

-- ───────────────────────── Numbering and uniqueness per org ─────────────────────────

-- next_number is internal (not callable by API roles): call it as the database with each owner's identity.
reset role;
select pg_temp.act_as('ownerb@test');
select pg_temp.check(public.next_number('invoice') = 'INV-0001', 'org B''s first invoice number is INV-0001');
select pg_temp.check(public.next_number('quote') = 'Q-0001', 'org B''s first quote number is Q-0001');
select pg_temp.act_as('owner@test');
select pg_temp.check(public.next_number('invoice') <> 'INV-0001', 'org A''s counter is untouched');
reset role;
select pg_temp.check(
  (select count(*) from public.clients where lower(email) = 'shared@test') = 1, 'fixture: one shared@test client');
insert into public.clients (org_id, name, email) values (public.default_org_id(), 'A twin', 'SHARED@test');
select pg_temp.check((select count(*) from public.clients where lower(email) = 'shared@test') = 2,
                     'the same client email can exist in two orgs');
select pg_temp.expect_error(
  $$insert into public.clients (org_id, name, email) values (public.default_org_id(), 'A dup', 'shared@test')$$,
  'but only once per org');

-- ───────────────────────── Switching orgs ─────────────────────────

set role authenticated;
select pg_temp.act_as('both@test');
select pg_temp.check(public.current_org() = 'b0000000-0000-4000-8000-000000000000' and public.my_role() = 'cleaner',
                     'a two-org user acts in their active org with that org''s role');
select pg_temp.check((select count(*) from public.organizations) = 2, 'they see both of their orgs');
select pg_temp.check((select count(*) from public.org_members) = 2, 'they see their own two memberships');
select public.switch_org(public.default_org_id());
select pg_temp.check(public.current_org() = public.default_org_id() and public.my_role() = 'pending',
                     'after switching, the other org''s role applies');
select pg_temp.check(not exists (select 1 from pg_temp.foreign_rows() where n > 0), 'after switching: no org B row in any table');
reset role;
insert into public.organizations (id, slug, name) values ('c0000000-0000-4000-8000-000000000000', 'org-c', 'Org C');
set role authenticated;
select pg_temp.expect_error($$select public.switch_org('c0000000-0000-4000-8000-000000000000')$$,
                            'cannot switch to an org they are not a member of');
select pg_temp.expect_error(
  $$update public.profiles set active_org_id = 'c0000000-0000-4000-8000-000000000000' where id = auth.uid()$$,
  'cannot point active_org_id at a non-member org directly');

select pg_temp.act_as('ownerb@test');
select pg_temp.expect_error($$select public.switch_org(public.default_org_id())$$, 'org B owner cannot switch into org A');
select pg_temp.expect_error($$insert into public.org_members (org_id, user_id) values (public.default_org_id(), auth.uid())$$,
                            'members cannot add themselves to an org');

-- Removed from their active org (both@test, now active in org A): current_org() is null, nothing is visible.
reset role;
delete from public.org_members where org_id = public.default_org_id() and user_id = pg_temp.uid('both@test');
set role authenticated;
select pg_temp.act_as('both@test');
select pg_temp.check(public.current_org() is null and public.my_role() is null, 'a removed member has no current org');
select pg_temp.check((select count(*) from public.jobs) + (select count(*) from public.business_settings)
                     + (select count(*) from public.booking_requests) = 0,
                     'a removed member sees nothing');

select pg_temp.act_as('');
reset role;
set role anon;
select pg_temp.check((select count(*) from public.organizations) + (select count(*) from public.org_members) = 0,
                     'anon sees no orgs or memberships');
reset role;

\echo 'ALL TENANCY CHECKS PASSED'
