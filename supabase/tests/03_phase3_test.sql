-- Phase 3 checks: totals and HST, invoice/quote lifecycles, payments (manual + Stripe),
-- contractor agreements gating check-in, pay statements.
-- Runs after 02 in the same database (reuses owner, Carol, Alice, gps1/gps2 and their jobs).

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

-- Fills a quote or invoice with the same four lines. Expected:
--   14000 + round(1.5 × 3333 = 4999.5) = 5000 + 2500 (not taxable) − 1000
--   subtotal 20500, taxable 18000, HST 13 % = 2340, total 22840
create function pg_temp.fill(p_quote uuid, p_invoice uuid) returns void language plpgsql as $$
begin
  perform set_config('t.l1', save_line_item(null, p_quote, p_invoice, 'Standard clean', 1, 14000, true)::text, false);
  perform set_config('t.l2', save_line_item(null, p_quote, p_invoice, 'Inside oven', 1.5, 3333, true)::text, false);
  perform set_config('t.l3', save_line_item(null, p_quote, p_invoice, 'Key cutting', 1, 2500, false)::text, false);
  perform set_config('t.l4', save_line_item(null, p_quote, p_invoice, 'Loyalty discount', 1, -1000, true)::text, false);
end $$;
set client_min_messages = notice;

-- ── Pure maths ──
select pg_temp.check(tax_on(18000, 1300) = 2340, 'HST on $180.00 = $23.40');
select pg_temp.check(tax_on(19666, 1300) = 2557, 'HST on $196.66 = $25.57 (2556.58 rounds up)');
select pg_temp.check(tax_on(1, 5000) = 1 and tax_on(-1, 5000) = -1, 'half-cent rounds away from zero, both signs');
select pg_temp.check(tax_on(20500, 0) = 0, 'zero rate gives zero tax');
select pg_temp.check(pay_for(450, 2550) = 19125, '7.5 h at $25.50 = $191.25');
select pg_temp.check(pay_for(1, 2550) = 43, '1 minute at $25.50 = 42.5¢ → 43¢');

-- ── Setup ──
set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.put('carol', (select id from clients where name = 'Carol Client'));
select pg_temp.put('alice', (select id from clients where name = 'Alice Client'));
select pg_temp.put('carol_prop', (select id from properties where client_id = pg_temp.id('carol')));
select pg_temp.put('alice_prop', (select id from properties where client_id = pg_temp.id('alice') limit 1));
select pg_temp.put('j1', (select id from jobs where title = 'J1'));
select pg_temp.put('j2', (select id from jobs where title = 'J2'));
select pg_temp.put('j4', (select id from jobs where title = 'J4'));
select pg_temp.put('gps1', (select id from profiles where email = 'gps1@test'));
select pg_temp.put('gps2', (select id from profiles where email = 'gps2@test'));
update jobs set price_cents = 14000 where id = pg_temp.id('j1');
select pg_temp.check((select status = 'completed' from jobs where id = pg_temp.id('j1'))
                 and (select status = 'completed' from jobs where id = pg_temp.id('j2')),
                     'J1 and J2 are completed (from phase 2)');

-- ── Invoice totals ──
select pg_temp.put('inv1', create_invoice(pg_temp.id('carol')));
select pg_temp.check((select status = 'draft' and tax_rate_bp = 1300 and total_cents = 0 and number is null
                        from invoices where id = pg_temp.id('inv1')),
                     'new invoice: draft, 13 % snapshot, no number, $0');
select pg_temp.fill(null, pg_temp.id('inv1'));
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (20500::bigint, 2340::bigint, 22840::bigint)
                        from invoices where id = pg_temp.id('inv1')),
                     'invoice: subtotal 205.00, HST 23.40, total 228.40');
select pg_temp.check((select amount_cents = 5000 from line_items where id = pg_temp.id('l2')),
                     '1.5 × $33.33 line = $50.00');
select save_line_item(pg_temp.id('l2'), null, null, 'Inside oven', 2, 3333, true);
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (22166::bigint, 2557::bigint, 24723::bigint)
                        from invoices where id = pg_temp.id('inv1')),
                     'edit line to 2 × $33.33: subtotal 221.66, HST 25.57, total 247.23');
select delete_line_item(pg_temp.id('l4'));
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (23166::bigint, 2687::bigint, 25853::bigint)
                        from invoices where id = pg_temp.id('inv1')),
                     'remove discount: subtotal 231.66, HST 26.87, total 258.53');
select update_invoice_draft(pg_temp.id('inv1'), null, 'Thanks!', 0);
select pg_temp.check((select tax_cents = 0 and total_cents = 23166 from invoices where id = pg_temp.id('inv1')),
                     'tax-exempt (0 %) invoice: no HST');
select update_invoice_draft(pg_temp.id('inv1'), null, 'Thanks!', 1300);
select pg_temp.check((select total_cents = 25853 from invoices where id = pg_temp.id('inv1')),
                     'back to 13 %: total 258.53 again');

-- ── Money tables are function-only ──
with u as (update invoices set total_cents = 1 returning 1) select pg_temp.check((select count(*) from u) = 0, 'owner cannot set an invoice total directly');
with u as (update invoices set status = 'paid' returning 1) select pg_temp.check((select count(*) from u) = 0, 'owner cannot mark an invoice paid directly');
select pg_temp.expect_error(format('insert into invoices (client_id, tax_rate_bp) values (%L, 1300)', pg_temp.id('carol')),
                            'owner cannot insert invoices directly');
select pg_temp.expect_error(format('insert into payments (invoice_id, amount_cents, method, paid_on) values (%L, 100, ''cash'', current_date)', pg_temp.id('inv1')),
                            'owner cannot insert payments directly');
select pg_temp.expect_error('select next_number(''invoice'')', 'numbering function is internal only');
select pg_temp.expect_error(format('select recalc_totals(null, %L)', pg_temp.id('inv1')), 'recalc function is internal only');

select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from invoices) = 0 and (select count(*) from line_items) = 0,
                     'client cannot see a draft invoice or its lines');

-- ── Sending ──
select pg_temp.act_as('owner@test');
select pg_temp.check(send_invoice(pg_temp.id('inv1')) = 'INV-0001', 'first invoice sent as INV-0001');
select pg_temp.check((select status = 'sent' and issue_date = (now() at time zone 'America/Toronto')::date
                             and due_date = issue_date + 14 and sent_at is not null
                        from invoices where id = pg_temp.id('inv1')),
                     'sent invoice dated today, due in 14 days');
select pg_temp.expect_error(format('select save_line_item(null, null, %L, ''Extra'', 1, 100, true)', pg_temp.id('inv1')),
                            'cannot add lines to a sent invoice');
select pg_temp.expect_error(format('select delete_line_item(%L)', pg_temp.id('l1')), 'cannot delete lines from a sent invoice');
select pg_temp.expect_error(format('select update_invoice_draft(%L, null, ''x'', 0)', pg_temp.id('inv1')), 'cannot change tax on a sent invoice');
select pg_temp.expect_error(format('select delete_draft(null, %L)', pg_temp.id('inv1')), 'cannot delete a sent invoice');
select pg_temp.put('empty', create_invoice(pg_temp.id('carol')));
select pg_temp.expect_error(format('select send_invoice(%L)', pg_temp.id('empty')), 'cannot send a $0 invoice');
select delete_draft(null, pg_temp.id('empty'));
select pg_temp.check((select count(*) from invoices where id = pg_temp.id('empty')) = 0, 'draft invoice can be deleted');

select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from invoices) = 1 and (select count(*) from line_items) = 3,
                     'client sees the sent invoice and its 3 lines');
select pg_temp.act_as('ALICE@test');
select pg_temp.check((select count(*) from invoices) = 0, 'other client sees none of Carol''s invoices');
select pg_temp.act_as('gps1@test');
select pg_temp.check((select count(*) from invoices) = 0 and (select count(*) from line_items) = 0, 'cleaner sees no invoices');

-- ── Manual payments ──
select pg_temp.act_as('carol@test');
select pg_temp.expect_error(format('select record_payment(%L, 100, ''cash'', current_date)', pg_temp.id('inv1')),
                            'client cannot record a payment');
select pg_temp.act_as('owner@test');
select record_payment(pg_temp.id('inv1'), 10000, 'etransfer', current_date, ' ref 123 ');
select pg_temp.check((select status = 'sent' and paid_cents = 10000 and paid_at is null from invoices where id = pg_temp.id('inv1')),
                     'partial e-transfer: still sent, $100.00 paid');
select pg_temp.expect_error(format('select record_payment(%L, 15854, ''cash'', current_date)', pg_temp.id('inv1')),
                            'cannot record more than the $158.53 balance');
select pg_temp.expect_error(format('select record_payment(%L, 100, ''stripe'', current_date)', pg_temp.id('inv1')),
                            'cannot hand-record a Stripe payment');
select record_payment(pg_temp.id('inv1'), 15853, 'cash', current_date);
select pg_temp.check((select status = 'paid' and paid_cents = 25853 and paid_at is not null from invoices where id = pg_temp.id('inv1')),
                     'balance paid in cash: invoice paid');
select pg_temp.expect_error(format('select record_payment(%L, 1, ''cash'', current_date)', pg_temp.id('inv1')),
                            'cannot pay a paid invoice');
select pg_temp.expect_error(format('select void_invoice(%L)', pg_temp.id('inv1')), 'cannot void an invoice with payments');
select delete_payment((select id from payments where invoice_id = pg_temp.id('inv1') and method = 'cash'));
select pg_temp.check((select status = 'sent' and paid_cents = 10000 and paid_at is null from invoices where id = pg_temp.id('inv1')),
                     'deleting the cash payment reopens the balance');
select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from payments) = 1, 'client sees payments on their invoice');

-- ── Stripe payments (service role only, idempotent) ──
select pg_temp.expect_error(format('select record_stripe_payment(%L, 15853, ''cs_1'', ''pi_1'')', pg_temp.id('inv1')),
                            'signed-in client cannot call the Stripe recorder');
select pg_temp.act_as('owner@test');
select pg_temp.expect_error(format('select record_stripe_payment(%L, 15853, ''cs_1'', ''pi_1'')', pg_temp.id('inv1')),
                            'owner cannot call the Stripe recorder');
reset role;
set role service_role;
select pg_temp.check((record_stripe_payment(pg_temp.id('inv1'), 15853, 'cs_1', 'pi_1') ->> 'recorded')::boolean,
                     'service role records a Stripe payment');
select pg_temp.check(record_stripe_payment(pg_temp.id('inv1'), 15853, 'cs_1', 'pi_1') ->> 'reason' = 'duplicate',
                     'repeated webhook for the same session is ignored');
select pg_temp.check((select count(*) from payments where invoice_id = pg_temp.id('inv1')) = 2,
                     'still exactly 2 payments after the retry');
select pg_temp.check((select status = 'paid' and paid_cents = 25853 from invoices where id = pg_temp.id('inv1')),
                     'Stripe payment settles the invoice');
reset role;
set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.expect_error(format('select delete_payment(%L)', (select id from payments where stripe_session_id = 'cs_1')),
                            'Stripe payments cannot be deleted here');

-- ── Billing completed jobs ──
select pg_temp.put('inv2', create_invoice(pg_temp.id('carol')));
select pg_temp.check(add_jobs_to_invoice(pg_temp.id('inv2'),
                       array[pg_temp.id('j1'), pg_temp.id('j2'), pg_temp.id('j4'),
                             (select id from jobs where property_id = pg_temp.id('alice_prop') and status = 'completed' limit 1)]) = 2,
                     'only Carol''s completed jobs J1 and J2 are added (not scheduled J4, not Alice''s job)');
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (14000::bigint, 1820::bigint, 15820::bigint)
                        from invoices where id = pg_temp.id('inv2')),
                     'J1 at $140 + J2 unpriced at $0: total 158.20');
select pg_temp.check((select bool_and(description like '% – %') from line_items where invoice_id = pg_temp.id('inv2')),
                     'job lines describe title – date – address');
select pg_temp.put('inv3', create_invoice(pg_temp.id('carol')));
select pg_temp.check(add_jobs_to_invoice(pg_temp.id('inv3'), array[pg_temp.id('j1')]) = 0,
                     'J1 is not billed twice while on another invoice');
select send_invoice(pg_temp.id('inv2'));
select pg_temp.check((select number = 'INV-0002' from invoices where id = pg_temp.id('inv2')), 'second invoice is INV-0002');
select void_invoice(pg_temp.id('inv2'));
select pg_temp.check((select status = 'void' and voided_at is not null from invoices where id = pg_temp.id('inv2')), 'unpaid invoice voided');
select pg_temp.check(add_jobs_to_invoice(pg_temp.id('inv3'), array[pg_temp.id('j1')]) = 1,
                     'after voiding, J1 can be billed again');
select pg_temp.expect_error(format('select record_payment(%L, 100, ''cash'', current_date)', pg_temp.id('inv2')),
                            'cannot pay a void invoice');
select delete_draft(null, pg_temp.id('inv3'));

-- ── Quotes: same totals rule as invoices ──
select pg_temp.expect_error(format('select create_quote(%L, %L)', pg_temp.id('carol'), pg_temp.id('alice_prop')),
                            'quote property must belong to the client');
select pg_temp.put('q1', create_quote(pg_temp.id('carol'), pg_temp.id('carol_prop')));
select pg_temp.fill(pg_temp.id('q1'), null);
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (20500::bigint, 2340::bigint, 22840::bigint)
                        from quotes where id = pg_temp.id('q1')),
                     'quote with the same lines as the invoice: 205.00 + 23.40 = 228.40');
select save_line_item(pg_temp.id('l2'), null, null, 'Inside oven', 2, 3333, true);
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (22166::bigint, 2557::bigint, 24723::bigint)
                        from quotes where id = pg_temp.id('q1')),
                     'quote line edit mirrors invoice: 221.66 + 25.57 = 247.23');
select delete_line_item(pg_temp.id('l4'));
select pg_temp.check((select (subtotal_cents, tax_cents, total_cents) = (23166::bigint, 2687::bigint, 25853::bigint)
                        from quotes where id = pg_temp.id('q1')),
                     'quote line delete mirrors invoice: 231.66 + 26.87 = 258.53');

select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from quotes) = 0, 'client cannot see a draft quote');
select pg_temp.expect_error(format('select respond_to_quote(%L, true)', pg_temp.id('q1')), 'client cannot accept a draft quote');

select pg_temp.act_as('owner@test');
select pg_temp.check(send_quote(pg_temp.id('q1')) = 'Q-0001', 'first quote sent as Q-0001');
select pg_temp.check((select valid_until = issue_date + 30 from quotes where id = pg_temp.id('q1')), 'quote valid 30 days by default');
select pg_temp.expect_error(format('select convert_quote_to_invoice(%L)', pg_temp.id('q1')), 'cannot invoice a quote that is not accepted');

select pg_temp.act_as('ALICE@test');
select pg_temp.expect_error(format('select respond_to_quote(%L, true)', pg_temp.id('q1')), 'another client cannot accept Carol''s quote');
select pg_temp.act_as('gps1@test');
select pg_temp.expect_error(format('select respond_to_quote(%L, true)', pg_temp.id('q1')), 'a cleaner cannot accept a quote');
select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from quotes) = 1 and (select count(*) from line_items where quote_id = pg_temp.id('q1')) = 3,
                     'client sees the sent quote and its lines');
select pg_temp.check(respond_to_quote(pg_temp.id('q1'), true) = 'accepted', 'client accepts the quote');
select pg_temp.check((select responded_by = auth.uid() and responded_at is not null from quotes where id = pg_temp.id('q1')),
                     'acceptance records who and when');
select pg_temp.expect_error(format('select respond_to_quote(%L, false)', pg_temp.id('q1')), 'cannot change an answered quote');

select pg_temp.act_as('owner@test');
select pg_temp.put('inv_from_q', convert_quote_to_invoice(pg_temp.id('q1')));
select pg_temp.check((select status = 'draft' and quote_id = pg_temp.id('q1') and total_cents = 25853
                        from invoices where id = pg_temp.id('inv_from_q')),
                     'accepted quote becomes a draft invoice with the same $258.53 total');
select pg_temp.check((select count(*) from line_items where invoice_id = pg_temp.id('inv_from_q')) = 3, 'quote lines copied to the invoice');
select pg_temp.expect_error(format('select convert_quote_to_invoice(%L)', pg_temp.id('q1')), 'a quote is invoiced only once');

select pg_temp.put('q2', create_quote(pg_temp.id('carol')));
select save_line_item(null, pg_temp.id('q2'), null, 'Deep clean', 1, 30000, true);
select update_quote_draft(pg_temp.id('q2'), (now() at time zone 'America/Toronto')::date - 1, null, 1300);
select send_quote(pg_temp.id('q2'));
select pg_temp.check((select number = 'Q-0002' from quotes where id = pg_temp.id('q2')), 'second quote is Q-0002');
select pg_temp.act_as('carol@test');
select pg_temp.expect_error(format('select respond_to_quote(%L, true)', pg_temp.id('q2')), 'cannot accept an expired quote');
select pg_temp.check(respond_to_quote(pg_temp.id('q2'), false) = 'declined', 'an expired quote can still be declined');
select pg_temp.act_as('owner@test');
select pg_temp.expect_error(format('select convert_quote_to_invoice(%L)', pg_temp.id('q2')), 'a declined quote cannot be invoiced');

-- ── Job prices ──
select pg_temp.put('priced', create_job(pg_temp.id('carol_prop'), 'Priced', now() + interval '2 days',
                       now() + interval '2 days 2 hours', null, '{}', null, 9900));
select pg_temp.check((select price_cents = 9900 from jobs where id = pg_temp.id('priced')), 'create_job stores the price');
update recurrences set price_cents = 15000 where title = 'Weekly clean';
select generate_recurring_jobs(current_date + 42);
select pg_temp.check((select count(*) = 1 and bool_and(price_cents = 15000) from jobs
                       where title = 'Weekly clean' and occurrence_date = current_date + 42),
                     'newly generated recurring job carries the schedule price');
select pg_temp.check((select bool_and(price_cents is null) from jobs
                       where title = 'Weekly clean' and occurrence_date < current_date + 42),
                     'previously generated jobs are not repriced');

-- ── Contractor agreement gates check-in ──
select pg_temp.act_as('gps1@test');
select pg_temp.check(not needs_agreement(auth.uid()), 'no agreement published: nothing to sign');
select pg_temp.expect_error('select publish_agreement(''Mine'', ''I agree to give myself a raise of one million dollars'')',
                            'cleaner cannot publish an agreement');
select pg_temp.act_as('owner@test');
select pg_temp.expect_error('select publish_agreement(''Short'', ''too short'')', 'agreement text must be substantial');
select pg_temp.check(publish_agreement('Independent contractor agreement', 'SAMPLE TEXT for testing: the contractor sets their own methods.') = 1,
                     'owner publishes agreement v1');
select pg_temp.act_as('gps1@test');
select pg_temp.check(check_in(pg_temp.id('j4'), 43.6427, -79.3870, 5) ->> 'reason' = 'agreement_required',
                     'cleaner must sign before checking in');
select pg_temp.check((select count(*) from time_entries where job_id = pg_temp.id('j4')) = 0, 'gated check-in wrote no entry');
select pg_temp.expect_error(format('select accept_agreement(%L, ''Gina Pierce'')', gen_random_uuid()), 'cannot accept a non-current agreement');
select pg_temp.expect_error(format('select accept_agreement(%L, ''G'')', current_agreement_id()), 'signature needs a real name');
select accept_agreement(current_agreement_id(), '  Gina Pierce ');
select pg_temp.check((select signed_name = 'Gina Pierce' from agreement_acceptances), 'signature stored trimmed');
select pg_temp.check((check_in(pg_temp.id('j4'), 43.6427, -79.3870, 5) ->> 'ok')::boolean, 'after signing, check-in works');

select pg_temp.act_as('owner@test');
select pg_temp.check(publish_agreement('Independent contractor agreement', 'SAMPLE TEXT v2: updated insurance clause for testing.') = 2,
                     'owner publishes v2');
with u as (update contractor_agreements set body = 'changed' returning 1) select pg_temp.check((select count(*) from u) = 0, 'published agreements cannot be edited');
select pg_temp.act_as('gps1@test');
select pg_temp.check(needs_agreement(auth.uid()), 'v2 must be signed again');
select pg_temp.check((check_out(pg_temp.id('j4'), 43.6427, -79.3870, 5, null, true) ->> 'ok')::boolean,
                     'an unsigned new version does not block checking out');
select pg_temp.check((select count(*) from agreement_acceptances) = 1, 'cleaner sees only their own signatures');
select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from contractor_agreements) = 0, 'clients cannot read contractor agreements');
select pg_temp.expect_error(format('select accept_agreement(%L, ''Carol C'')', current_agreement_id()), 'clients cannot sign it');

-- ── Contractor pay ──
-- gps1 has three closed entries checked in today: J1, J3, J4. Make them 330 + 120 + ~0 minutes = 450.
select pg_temp.act_as('owner@test');
update time_entries set check_out_at = check_in_at + interval '330 minutes' where job_id = pg_temp.id('j1');
select pg_temp.check((select sum(round(extract(epoch from (check_out_at - check_in_at)) / 60)) = 450
                        from time_entries where cleaner_id = pg_temp.id('gps1')),
                     'gps1 has 450 closed minutes');
select set_config('t.from', ((now() at time zone 'America/Toronto')::date - 1)::text, false);
select set_config('t.to',   ((now() at time zone 'America/Toronto')::date + 1)::text, false);

select pg_temp.check((preview_pay(pg_temp.id('gps1'), current_setting('t.from')::date, current_setting('t.to')::date) ->> 'hourly_rate_cents') is null,
                     'preview shows no rate before one is set');
select pg_temp.expect_error(format('select create_pay_statement(%L, %L, %L)', pg_temp.id('gps1'), current_setting('t.from'), current_setting('t.to')),
                            'cannot issue pay without an hourly rate');
update profiles set hourly_rate_cents = 2550 where id = pg_temp.id('gps1');
select set_config('t.r', preview_pay(pg_temp.id('gps1'), current_setting('t.from')::date, current_setting('t.to')::date)::text, false);
select pg_temp.check((current_setting('t.r')::jsonb ->> 'entries')::int = 3
                 and (current_setting('t.r')::jsonb ->> 'minutes')::int = 450
                 and (current_setting('t.r')::jsonb ->> 'total_cents')::int = 19125
                 and (current_setting('t.r')::jsonb ->> 'open_entries')::int = 0,
                     'preview: 3 entries, 450 min, $191.25, none open');

select pg_temp.act_as('gps1@test');
select pg_temp.expect_error(format('select preview_pay(%L, current_date, current_date)', pg_temp.id('gps1')), 'cleaner cannot run pay previews');

select pg_temp.act_as('owner@test');
select pg_temp.put('pay1', create_pay_statement(pg_temp.id('gps1'), current_setting('t.from')::date, current_setting('t.to')::date));
select pg_temp.check((select number = 'PAY-0001' and total_minutes = 450 and total_cents = 19125 and hourly_rate_cents = 2550
                             and status = 'issued'
                        from pay_statements where id = pg_temp.id('pay1')),
                     'PAY-0001: 450 min × $25.50 = $191.25');
select pg_temp.check((select count(*) from time_entries where pay_statement_id = pg_temp.id('pay1')) = 3, 'its 3 entries are attached');
select pg_temp.check((select edited_at is null from time_entries where job_id = pg_temp.id('j4')),
                     'attaching to a statement does not mark entries as edited');
select pg_temp.expect_error(format('select create_pay_statement(%L, %L, %L)', pg_temp.id('gps1'), current_setting('t.from'), current_setting('t.to')),
                            'the same time cannot be paid twice');
select pg_temp.expect_error(format('update time_entries set check_out_at = check_out_at + interval ''1 hour'' where job_id = %L', pg_temp.id('j1')),
                            'paid-period time cannot be edited');
select pg_temp.expect_error(format('delete from time_entries where job_id = %L', pg_temp.id('j1')), 'paid-period time cannot be deleted');

update profiles set hourly_rate_cents = 3000 where id = pg_temp.id('gps1');
select pg_temp.check((select total_cents = 19125 from pay_statements where id = pg_temp.id('pay1')),
                     'raising the rate later does not change an issued statement');

select pg_temp.act_as('gps1@test');
select pg_temp.check((select count(*) from pay_statements) = 1, 'cleaner sees their own statement');
select pg_temp.act_as('gps2@test');
select pg_temp.check((select count(*) from pay_statements) = 0, 'another cleaner does not');
select pg_temp.act_as('carol@test');
select pg_temp.check((select count(*) from pay_statements) = 0, 'clients do not');

select pg_temp.act_as('owner@test');
select delete_pay_statement(pg_temp.id('pay1'));
select pg_temp.check((select count(*) from time_entries where pay_statement_id is not null) = 0, 'withdrawing the statement frees its time');
update profiles set hourly_rate_cents = 2550 where id = pg_temp.id('gps1');
select pg_temp.put('pay2', create_pay_statement(pg_temp.id('gps1'), current_setting('t.from')::date, current_setting('t.to')::date, 'Week 49'));
select pg_temp.check((select number = 'PAY-0002' and total_cents = 19125 from pay_statements where id = pg_temp.id('pay2')),
                     'reissued as PAY-0002 with the same $191.25');
select mark_pay_statement_paid(pg_temp.id('pay2'), 'etransfer', 'conf 77');
select pg_temp.check((select status = 'paid' and paid_method = 'etransfer' and paid_reference = 'conf 77' and paid_at is not null
                        from pay_statements where id = pg_temp.id('pay2')),
                     'statement marked paid by e-transfer');
select pg_temp.expect_error(format('select delete_pay_statement(%L)', pg_temp.id('pay2')), 'a paid statement cannot be withdrawn');
select pg_temp.expect_error(format('select mark_pay_statement_paid(%L, ''cash'', null)', pg_temp.id('pay2')), 'cannot mark paid twice');

-- ── Anonymous ──
reset role;
set role anon;
select pg_temp.act_as('');
select pg_temp.check((select count(*) from invoices) = 0 and (select count(*) from quotes) = 0
                     and (select count(*) from pay_statements) = 0 and (select count(*) from business_settings) = 0,
                     'anon sees no money data');
select pg_temp.expect_error(format('select respond_to_quote(%L, true)', pg_temp.id('q1')), 'anon cannot answer quotes');

reset role;
\echo 'ALL PHASE 3 CHECKS PASSED'
