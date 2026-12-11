-- Stripe Connect (phase 6): each business's card payments are recorded only from its own Stripe account.
-- Runs after 18 and reuses the fixture (org A = default org, no account; org B = b0000000-… with acct_testorgb
-- from test 14; newbie-clean from test 17). Everything below is rolled back.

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

-- Runs a statement that may be refused or silently filtered; either way the check after it decides.
create function pg_temp.attempt(p_sql text) returns void language plpgsql as $$
begin
  execute p_sql;
exception when others then
  raise notice 'note (refused: %)', sqlerrm;
end $$;

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
end $$;

begin;
select pg_temp.act_as('');
create temp table k (key text primary key, v text);
insert into k select 'inv_a', id::text from public.invoices where org_id = public.default_org_id() order by (status = 'sent') desc limit 1;
insert into k select 'inv_b', id::text from public.invoices where org_id = 'b0000000-0000-4000-8000-000000000000' order by (status = 'sent') desc limit 1;
create function pg_temp.v(p text) returns text language sql security definer as $$ select v from k where key = p $$;
grant execute on function pg_temp.v(text) to service_role, authenticated;
set client_min_messages = notice;

-- ───────────────────────── Grants and shape ─────────────────────────

select pg_temp.check(not has_function_privilege('authenticated', 'public.record_stripe_payment(uuid, bigint, text, text, text)', 'execute')
                     and not has_function_privilege('anon', 'public.record_stripe_payment(uuid, bigint, text, text, text)', 'execute')
                     and has_function_privilege('service_role', 'public.record_stripe_payment(uuid, bigint, text, text, text)', 'execute'),
                     'only the service role records Stripe payments');
select pg_temp.check(not has_function_privilege('authenticated', 'public.set_stripe_account(uuid, text)', 'execute')
                     and not has_function_privilege('authenticated', 'public.set_stripe_charges_enabled(text, boolean)', 'execute'),
                     'the app cannot set a business''s Stripe account or its status');
select pg_temp.check(not exists (select 1 from pg_proc where proname = 'record_stripe_payment' and pronargs = 4),
                     'the account-blind 4-argument version is gone');
select pg_temp.check(pg_get_function_result('public.org_public(text)'::regprocedure) not like '%stripe%',
                     'the public booking page does not expose Stripe details');
select pg_temp.expect_error($$update public.organizations set stripe_account_id = 'not-an-account' where id = public.default_org_id()$$,
                            'a malformed account id is refused');

-- ───────────────────────── Recording payments ─────────────────────────

set role service_role;
select pg_temp.check((public.record_stripe_payment(pg_temp.v('inv_a')::uuid, 100, 'cs_t19_a1', 'pi_t19_a1') ->> 'recorded')::boolean,
                     'org #1 without a connected account: platform-account payments are recorded');
select pg_temp.expect_error(format('select public.record_stripe_payment(%L, 100, ''cs_t19_a2'', null, ''acct_someoneelse'')', pg_temp.v('inv_a')),
                            'org #1: a payment from some connected account is refused');
select pg_temp.check((public.record_stripe_payment(pg_temp.v('inv_b')::uuid, 100, 'cs_t19_b1', 'pi_t19_b1', 'acct_testorgb') ->> 'recorded')::boolean,
                     'org B: a payment from its own account is recorded');
select pg_temp.check(public.record_stripe_payment(pg_temp.v('inv_b')::uuid, 100, 'cs_t19_b1', 'pi_t19_b1', 'acct_testorgb') ->> 'reason' = 'duplicate',
                     'the same session again is a duplicate');
select pg_temp.expect_error(format('select public.record_stripe_payment(%L, 100, ''cs_t19_b2'', null, ''acct_someoneelse'')', pg_temp.v('inv_b')),
                            'org B: a payment from another business''s account is refused');
select pg_temp.expect_error(format('select public.record_stripe_payment(%L, 100, ''cs_t19_b3'', null)', pg_temp.v('inv_b')),
                            'org B: a platform-account payment is refused');
reset role;

select pg_temp.act_as('');
update public.organizations set stripe_account_id = 'acct_orga' where id = public.default_org_id();
set role service_role;
select pg_temp.expect_error(format('select public.record_stripe_payment(%L, 100, ''cs_t19_a3'', null)', pg_temp.v('inv_a')),
                            'once org #1 connects an account, platform-account payments are refused');
select pg_temp.check((public.record_stripe_payment(pg_temp.v('inv_a')::uuid, 100, 'cs_t19_a4', null, 'acct_orga') ->> 'recorded')::boolean,
                     'and its connected account''s payments are recorded');
reset role;
update public.organizations set stripe_account_id = null where id = public.default_org_id();

-- ───────────────────────── Service-role writers ─────────────────────────

set role service_role;
select pg_temp.check(public.set_stripe_account((select id from public.organizations where slug = 'newbie-clean'), 'acct_newbie1') = 'acct_newbie1',
                     'connecting stores the account');
select pg_temp.check(public.set_stripe_account((select id from public.organizations where slug = 'newbie-clean'), 'acct_newbie2') = 'acct_newbie1',
                     'a second connect keeps the first account (no silent switch)');
select pg_temp.check(public.set_stripe_charges_enabled('acct_newbie1', true)
                     and not public.set_stripe_charges_enabled('acct_unknown', true),
                     'charges_enabled is set by account; unknown accounts change nothing');
reset role;

-- ───────────────────────── What the app sees ─────────────────────────

set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.check(public.card_payments_ready(), 'org #1 on the platform account is ready for card payments');
select pg_temp.attempt($$update public.organizations set stripe_account_id = 'acct_hijack', stripe_charges_enabled = true
                           where id = public.default_org_id()$$);
select pg_temp.check((select stripe_account_id is null from public.organizations where id = public.default_org_id()),
                     'an owner cannot set the Stripe account directly');
select pg_temp.act_as('ownerb@test');
select pg_temp.check(public.card_payments_ready(), 'a business with a connected, enabled account is ready');
select pg_temp.act_as('newbie@test');
select public.switch_org((select id from public.organizations where slug = 'newbie-clean'));
select pg_temp.check(public.card_payments_ready(), 'readiness follows the account status');
reset role;
select pg_temp.act_as('');
set role service_role;
select public.set_stripe_charges_enabled('acct_newbie1', false);
reset role;
set role authenticated;
select pg_temp.act_as('newbie@test');
select pg_temp.check(not public.card_payments_ready(), 'an account that cannot take charges is not ready');
select pg_temp.act_as('slugwins@test');
select pg_temp.check(not exists (select 1 from public.organizations where stripe_account_id = 'acct_testorgb'),
                     'Stripe details stay inside the business (others cannot read them)');
reset role;

rollback;

\echo 'ALL STRIPE CONNECT CHECKS PASSED'
