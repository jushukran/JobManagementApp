-- Phase 4 checks: booking requests from clients and prospects, change requests, the owner's
-- answers (convert prospect, quote, schedule, decline), and who can see what.
-- Runs after 03 in the same database.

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

-- Booking with defaults; only the fields under test vary.
create function pg_temp.book(p_property uuid, p_address text, p_name text default 'Pat Prospect',
                             p_date date default null) returns uuid language sql as $$
  select submit_booking_request(p_property, p_address, p_name, '416-555-0101', 'deep', 'biweekly',
                                coalesce(p_date, toronto_today() + 3), 'morning', null, 'Two cats, please close doors')
$$;

-- ── Setup ──
insert into auth.users (email, raw_user_meta_data) values ('prospect1@test', '{"full_name":"Pat Prospect"}');
set role authenticated;
select pg_temp.act_as('owner@test');
-- prospect2 already exists as a client record the owner typed in, not yet linked to a login
insert into clients (name, email, phone) values ('Quinn Known', 'prospect2@test', '416-555-0202');
select pg_temp.put('carol', (select id from clients where name = 'Carol Client'));
select pg_temp.put('alice', (select id from clients where name = 'Alice Client'));
select pg_temp.put('carol_prop', (select id from properties where client_id = pg_temp.id('carol')));
select pg_temp.put('alice_prop', (select id from properties where client_id = pg_temp.id('alice') limit 1));
select pg_temp.put('carol_upcoming', (select id from jobs where title = 'Priced'));
select pg_temp.put('carol_done', (select id from jobs where title = 'J1'));
reset role;
insert into auth.users (email) values ('prospect2@test');
set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.check((select role = 'pending' from profiles where email = 'prospect1@test'), 'prospect1 signed up as pending');
-- signup matched the unlinked client by email, so prospect2 is already a client
select pg_temp.check((select role = 'client' from profiles where email = 'prospect2@test'), 'prospect2 was auto-linked to their client record at signup');
-- make a true "known email, signed up before the owner typed it in" case: unlink and reset
update clients set profile_id = null where email = 'prospect2@test';
reset role;
update profiles set role = 'pending' where email = 'prospect2@test';
set role authenticated;

-- ── Prospects ──
select pg_temp.act_as('prospect1@test');
select pg_temp.put('p1', pg_temp.book(null, '100 Queen St W, Toronto'));
select pg_temp.check((select client_id is null and status = 'new' and address = '100 Queen St W, Toronto'
                             and service = 'deep' and frequency = 'biweekly' and time_window = 'morning'
                        from booking_requests where id = pg_temp.id('p1')),
                     'prospect submits a booking with an address');
select pg_temp.expect_error('select pg_temp.book(null, ''   '')', 'prospect must give an address');
select pg_temp.expect_error('select pg_temp.book(null, ''1 Main St'', ''  '')', 'prospect must give a name');
select pg_temp.expect_error(format('select pg_temp.book(%L, null)', pg_temp.id('carol_prop')), 'prospect cannot pick an existing property');
select pg_temp.expect_error('select pg_temp.book(null, ''1 Main St'', ''Pat'', toronto_today() - 1)', 'preferred date cannot be in the past');
select pg_temp.book(null, '2 Main St');
select pg_temp.book(null, '3 Main St');
select pg_temp.expect_error('select pg_temp.book(null, ''4 Main St'')', 'a 4th open request is refused (limit 3)');
select pg_temp.check((select count(*) from booking_requests) = 3, 'prospect sees only their own 3 requests');
select pg_temp.check((select count(*) from clients) = 0 and (select count(*) from jobs) = 0, 'prospect still sees no clients or jobs');
select pg_temp.expect_error(format('insert into booking_requests (requester_id, address) values (%L, ''x'')', auth.uid()),
                            'requests cannot be inserted directly');
select withdraw_request((select id from booking_requests where address = '3 Main St'));
select pg_temp.check((select status = 'withdrawn' from booking_requests where address = '3 Main St'), 'prospect withdraws a request');
select pg_temp.expect_error(format('select withdraw_request(%L)', (select id from booking_requests where address = '3 Main St')),
                            'cannot withdraw twice');
select pg_temp.book(null, '4 Main St');
select pg_temp.check(true, 'withdrawing frees a slot under the limit');

-- ── Clients ──
select pg_temp.act_as('carol@test');
select pg_temp.put('c1', pg_temp.book(pg_temp.id('carol_prop'), null, null));
select pg_temp.check((select client_id = pg_temp.id('carol') and property_id = pg_temp.id('carol_prop') and address is null
                        from booking_requests where id = pg_temp.id('c1')),
                     'client books at their own property');
select pg_temp.put('c2', pg_temp.book(null, '9 Cottage Rd, Muskoka', null));
select pg_temp.check((select property_id is null and address = '9 Cottage Rd, Muskoka' from booking_requests where id = pg_temp.id('c2')),
                     'client books at a new address');
select pg_temp.expect_error(format('select pg_temp.book(%L, null, null)', pg_temp.id('alice_prop')), 'client cannot book at another client''s property');
select pg_temp.expect_error('select pg_temp.book(null, null, null)', 'client must choose a property or address');
select pg_temp.check((select count(*) from booking_requests) = 2, 'Carol sees only her own requests');

-- Change requests
select pg_temp.put('ch1', request_job_change(pg_temp.id('carol_upcoming'), 'Can we move this to Friday?', toronto_today() + 5, 'afternoon'));
select pg_temp.check((select kind = 'change' and job_id = pg_temp.id('carol_upcoming') and client_id = pg_temp.id('carol')
                        from booking_requests where id = pg_temp.id('ch1')),
                     'client asks to move an upcoming job');
select pg_temp.expect_error(format('select request_job_change(%L, ''again'')', pg_temp.id('carol_upcoming')),
                            'only one open change request per job');
select pg_temp.expect_error(format('select request_job_change(%L, ''redo'')', pg_temp.id('carol_done')),
                            'completed jobs cannot be changed');
select pg_temp.expect_error(format('select request_job_change(%L, ''  '')', pg_temp.id('carol_upcoming')),
                            'change request needs a message');
select pg_temp.act_as('ALICE@test');
select pg_temp.expect_error(format('select request_job_change(%L, ''mine?'')', pg_temp.id('carol_upcoming')),
                            'another client cannot request changes to Carol''s job');
select pg_temp.check((select count(*) from booking_requests) = 0, 'Alice sees none of the others'' requests');
select pg_temp.expect_error(format('select withdraw_request(%L)', pg_temp.id('c1')), 'cannot withdraw someone else''s request');

-- ── Staff cannot submit ──
select pg_temp.act_as('gps1@test');
select pg_temp.expect_error('select pg_temp.book(null, ''5 Main St'')', 'cleaners cannot submit bookings');
select pg_temp.check((select count(*) from booking_requests) = 0, 'cleaners see no requests');
select pg_temp.act_as('owner@test');
select pg_temp.expect_error('select pg_temp.book(null, ''5 Main St'')', 'the owner does not submit bookings');
select pg_temp.check((select count(*) from booking_requests where status = 'new') = 6, 'owner sees all 6 open requests');

-- ── Owner: converting prospects ──
select pg_temp.expect_error(format('select quote_request(%L)', pg_temp.id('p1')), 'cannot quote a prospect before creating the client');
select pg_temp.put('pat', convert_prospect_to_client(pg_temp.id('p1')));
select pg_temp.check((select name = 'Pat Prospect' and email = 'prospect1@test' and phone = '416-555-0101' and profile_id is not null
                        from clients where id = pg_temp.id('pat')),
                     'prospect becomes a client with their name, email and phone');
select pg_temp.check((select role = 'client' from profiles where email = 'prospect1@test'), 'requester now has client access');
select pg_temp.check((select property_id is not null and address is null and client_id = pg_temp.id('pat')
                        from booking_requests where id = pg_temp.id('p1')),
                     'the request now points at a new property made from its address');
select pg_temp.check((select address = '100 Queen St W, Toronto' from properties
                       where id = (select property_id from booking_requests where id = pg_temp.id('p1'))),
                     'property address copied from the request');
select pg_temp.check((select bool_and(client_id = pg_temp.id('pat')) from booking_requests
                       where requester_id = (select id from profiles where email = 'prospect1@test')),
                     'all of the prospect''s requests now belong to the new client');
select pg_temp.expect_error(format('select convert_prospect_to_client(%L)', pg_temp.id('p1')), 'a prospect is converted only once');

select pg_temp.act_as('prospect2@test');
select pg_temp.put('p2', pg_temp.book(null, '7 Elm St', 'Quinn K'));
select pg_temp.act_as('owner@test');
select pg_temp.check(convert_prospect_to_client(pg_temp.id('p2')) = (select id from clients where name = 'Quinn Known'),
                     'a prospect whose email the owner already entered is linked, not duplicated');
select pg_temp.check((select count(*) from clients where lower(email) = 'prospect2@test') = 1, 'still exactly one client for that email');

-- A prospect who was made a cleaner meanwhile is not turned into a client
reset role;
insert into auth.users (email) values ('prospect3@test');
set role authenticated;
select pg_temp.act_as('prospect3@test');
select pg_temp.put('p3', pg_temp.book(null, '8 Oak St', 'Robin'));
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner' where email = 'prospect3@test';
select pg_temp.expect_error(format('select convert_prospect_to_client(%L)', pg_temp.id('p3')), 'requester who became a cleaner is not converted');

-- ── Owner: quoting, scheduling, declining ──
select pg_temp.put('q', quote_request(pg_temp.id('c2')));
select pg_temp.check((select q.status = 'draft' and q.client_id = pg_temp.id('carol') and p.address = '9 Cottage Rd, Muskoka'
                        from quotes q join properties p on p.id = q.property_id where q.id = pg_temp.id('q')),
                     'quoting a new-address request makes a draft quote and a property for that address');
select pg_temp.check((select status = 'quoted' and quote_id = pg_temp.id('q') and responded_at is not null
                        from booking_requests where id = pg_temp.id('c2')),
                     'request marked quoted and linked to the quote');
select pg_temp.expect_error(format('select quote_request(%L)', pg_temp.id('c2')), 'a request is quoted only once');

select pg_temp.expect_error(format('select close_request(%L, ''scheduled'')', pg_temp.id('c1')),
                            'scheduling a booking must link the job or schedule');
select pg_temp.expect_error(format('select close_request(%L, ''scheduled'', null, %L)', pg_temp.id('c1'),
                                   (select id from jobs where property_id = pg_temp.id('alice_prop') limit 1)),
                            'cannot link another client''s job');
select pg_temp.expect_error(format('select close_request(%L, ''quoted'')', pg_temp.id('c1')), 'close_request does not do quotes');
select pg_temp.put('newjob', create_job(request_property(pg_temp.id('c1')), 'Deep clean', now() + interval '3 days',
                                        now() + interval '3 days 4 hours', null, '{}', null, 30000));
select close_request(pg_temp.id('c1'), 'scheduled', 'Booked for Thursday morning', pg_temp.id('newjob'));
select pg_temp.check((select status = 'scheduled' and scheduled_job_id = pg_temp.id('newjob')
                             and owner_response = 'Booked for Thursday morning'
                        from booking_requests where id = pg_temp.id('c1')),
                     'booking scheduled and linked to the new job');
select pg_temp.check(request_property(pg_temp.id('c1')) = pg_temp.id('carol_prop'), 'request_property returns the existing property');
select pg_temp.expect_error(format('select close_request(%L, ''declined'', ''too late'')', pg_temp.id('c1')),
                            'an answered request cannot be answered again');

select pg_temp.expect_error(format('select close_request(%L, ''declined'')', pg_temp.id('ch1')), 'declining needs a reason');
select close_request(pg_temp.id('ch1'), 'scheduled', 'Moved to Friday 1 pm');
select pg_temp.check((select status = 'scheduled' from booking_requests where id = pg_temp.id('ch1')),
                     'a change request can be marked done without linking a new job');

select close_request(pg_temp.id('p2'), 'declined', 'Sorry, we don''t serve that area yet');

select pg_temp.act_as('carol@test');
select pg_temp.check((select owner_response = 'Booked for Thursday morning' from booking_requests where id = pg_temp.id('c1')),
                     'client sees the owner''s reply');
select pg_temp.check((select count(*) from quotes where id = pg_temp.id('q')) = 0, 'client does not see the draft quote yet');
select pg_temp.act_as('prospect2@test');
select pg_temp.check((select status = 'declined' and owner_response like 'Sorry%' from booking_requests where id = pg_temp.id('p2')),
                     'declined prospect sees the reason');
select pg_temp.act_as('prospect1@test');
select pg_temp.check((select count(*) from properties) = 1, 'converted prospect now sees their own property');

-- ── Anonymous ──
reset role;
set role anon;
select pg_temp.act_as('');
select pg_temp.check((select count(*) from booking_requests) = 0, 'anon sees no requests');
select pg_temp.expect_error('select pg_temp.book(null, ''1 Anon St'')', 'anon cannot submit bookings');

reset role;
\echo 'ALL PHASE 4 CHECKS PASSED'
