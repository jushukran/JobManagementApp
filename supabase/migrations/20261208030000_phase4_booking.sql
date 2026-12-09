-- Phase 4: booking requests.
--
-- Clients request a cleaning (at one of their properties or a new address) or a change to an
-- upcoming job. People who signed up without a client record ("pending", i.e. prospects) may
-- request a cleaning too; the owner turns them into a client with one call.
-- Like the money tables, requests are SELECT-only under RLS; every write is a function below.

create type public.request_kind    as enum ('booking', 'change');
create type public.request_status  as enum ('new', 'quoted', 'scheduled', 'declined', 'withdrawn');
create type public.service_type    as enum ('standard', 'deep', 'move', 'other');
create type public.time_window     as enum ('morning', 'afternoon', 'evening', 'any');

create table public.booking_requests (
  id                uuid primary key default gen_random_uuid(),
  requester_id      uuid not null references public.profiles (id) on delete cascade,
  -- null while the requester is a prospect with no client record
  client_id         uuid references public.clients (id) on delete cascade,
  kind              public.request_kind not null default 'booking',
  property_id       uuid references public.properties (id) on delete set null,
  job_id            uuid references public.jobs (id) on delete set null,
  address           text,
  contact_name      text,
  contact_phone     text,
  service           public.service_type not null default 'standard',
  -- null = one-time
  frequency         public.recurrence_freq,
  preferred_date    date,
  time_window       public.time_window not null default 'any',
  alternate_date    date,
  message           text,
  status            public.request_status not null default 'new',
  owner_response    text,
  quote_id          uuid references public.quotes (id) on delete set null,
  scheduled_job_id  uuid references public.jobs (id) on delete set null,
  recurrence_id     uuid references public.recurrences (id) on delete set null,
  created_at        timestamptz not null default now(),
  responded_at      timestamptz
);
create index on public.booking_requests (status, created_at);
create index on public.booking_requests (requester_id);
create index on public.booking_requests (client_id);
-- one open change request per job
create unique index booking_requests_one_open_change on public.booking_requests (job_id)
  where kind = 'change' and status = 'new';

-- Requests a requester may have open at once, so a signup can't flood the owner's inbox.
create function public.max_open_requests() returns integer
language sql immutable as $$ select 3 $$;

create function public.toronto_today() returns date
language sql stable as $$ select (now() at time zone 'America/Toronto')::date $$;

create function public.submit_booking_request(
  p_property_id     uuid,
  p_address         text,
  p_contact_name    text,
  p_contact_phone   text,
  p_service         public.service_type,
  p_frequency       public.recurrence_freq,
  p_preferred_date  date,
  p_time_window     public.time_window,
  p_alternate_date  date,
  p_message         text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role    public.user_role := public.my_role();
  v_client  uuid;
  v_address text := nullif(trim(p_address), '');
  v_id      uuid;
begin
  if v_role is distinct from 'client' and v_role is distinct from 'pending' then
    raise exception 'only clients and new customers can request a booking';
  end if;
  if (select count(*) from public.booking_requests where requester_id = auth.uid() and status = 'new')
     >= public.max_open_requests() then
    raise exception 'you already have % open requests; wait for a reply or withdraw one', public.max_open_requests();
  end if;
  if p_preferred_date is not null and p_preferred_date < public.toronto_today() then
    raise exception 'preferred date is in the past';
  end if;
  if p_alternate_date is not null and p_alternate_date < public.toronto_today() then
    raise exception 'alternate date is in the past';
  end if;

  if v_role = 'client' then
    v_client := public.my_client_id();
    if p_property_id is not null
       and not exists (select 1 from public.properties where id = p_property_id and client_id = v_client) then
      raise exception 'that property is not yours';
    end if;
    if p_property_id is null and v_address is null then
      raise exception 'choose one of your properties or enter an address';
    end if;
  else
    if p_property_id is not null then
      raise exception 'new customers enter an address';
    end if;
    if v_address is null then
      raise exception 'an address is required';
    end if;
    if nullif(trim(p_contact_name), '') is null then
      raise exception 'your name is required';
    end if;
  end if;

  insert into public.booking_requests (requester_id, client_id, kind, property_id, address, contact_name, contact_phone,
                                       service, frequency, preferred_date, time_window, alternate_date, message)
  values (auth.uid(), v_client, 'booking', p_property_id,
          case when p_property_id is null then v_address end,
          nullif(trim(p_contact_name), ''), nullif(trim(p_contact_phone), ''),
          p_service, p_frequency, p_preferred_date, coalesce(p_time_window, 'any'), p_alternate_date,
          nullif(trim(p_message), ''))
  returning id into v_id;
  return v_id;
end $$;

-- A client asks to move or cancel one of their upcoming scheduled jobs. The owner makes the change.
create function public.request_job_change(
  p_job_id          uuid,
  p_message         text,
  p_preferred_date  date default null,
  p_time_window     public.time_window default 'any'
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_job public.jobs;
  v_id  uuid;
begin
  if public.my_role() is distinct from 'client' then
    raise exception 'only clients can request changes to their jobs';
  end if;
  select j.* into v_job from public.jobs j join public.properties p on p.id = j.property_id
   where j.id = p_job_id and p.client_id = public.my_client_id();
  if v_job.id is null then
    raise exception 'job not found';
  end if;
  if v_job.status is distinct from 'scheduled' or v_job.scheduled_start <= now() then
    raise exception 'only upcoming scheduled jobs can be changed';
  end if;
  if nullif(trim(p_message), '') is null then
    raise exception 'say what you would like changed';
  end if;
  if p_preferred_date is not null and p_preferred_date < public.toronto_today() then
    raise exception 'preferred date is in the past';
  end if;
  if exists (select 1 from public.booking_requests where job_id = p_job_id and kind = 'change' and status = 'new') then
    raise exception 'there is already an open change request for this job';
  end if;

  insert into public.booking_requests (requester_id, client_id, kind, property_id, job_id, preferred_date, time_window, message)
  values (auth.uid(), public.my_client_id(), 'change', v_job.property_id, p_job_id, p_preferred_date,
          coalesce(p_time_window, 'any'), trim(p_message))
  returning id into v_id;
  return v_id;
end $$;

create function public.withdraw_request(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.booking_requests set status = 'withdrawn', responded_at = now()
   where id = p_id and requester_id = auth.uid() and status = 'new';
  if not found then
    raise exception 'request not found or already answered';
  end if;
end $$;

-- Owner: turn a prospect's request into a client (+ property from the address) and give the
-- requester client access. Reuses an unlinked client record with the same email if one exists.
create function public.convert_prospect_to_client(p_request_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_req      public.booking_requests;
  v_profile  public.profiles;
  v_client   uuid;
  v_property uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_req from public.booking_requests where id = p_request_id for update;
  if v_req.id is null then raise exception 'request not found'; end if;
  if v_req.client_id is not null then raise exception 'this request already belongs to a client'; end if;
  select * into v_profile from public.profiles where id = v_req.requester_id;
  if v_profile.role is distinct from 'pending' then
    raise exception 'the requester is now a %, not a new customer', v_profile.role;
  end if;

  select id into v_client from public.clients where lower(email) = lower(v_profile.email) and profile_id is null;
  if v_client is null then
    insert into public.clients (name, email, phone)
    values (coalesce(v_req.contact_name, v_profile.full_name, v_profile.email), v_profile.email,
            coalesce(v_req.contact_phone, v_profile.phone))
    returning id into v_client;
  end if;
  update public.clients set profile_id = v_profile.id where id = v_client;
  update public.profiles set role = 'client' where id = v_profile.id;

  insert into public.properties (client_id, address) values (v_client, v_req.address)
  returning id into v_property;

  -- every open booking from this person now belongs to the new client
  update public.booking_requests set client_id = v_client
   where requester_id = v_profile.id and client_id is null;
  update public.booking_requests set property_id = v_property, address = null where id = p_request_id;
  return v_client;
end $$;

-- Owner: makes sure a booking request has a property (creating one from its address) so a job
-- or schedule can be created for it. Returns the property id.
create function public.request_property(p_request_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_req public.booking_requests;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_req from public.booking_requests where id = p_request_id for update;
  if v_req.id is null then raise exception 'request not found'; end if;
  if v_req.client_id is null then raise exception 'create the client from this request first'; end if;
  if v_req.property_id is null then
    insert into public.properties (client_id, address) values (v_req.client_id, v_req.address)
    returning id into v_req.property_id;
    update public.booking_requests set property_id = v_req.property_id, address = null where id = p_request_id;
  end if;
  return v_req.property_id;
end $$;

-- Owner: start a draft quote for a request and mark it quoted, in one step.
create function public.quote_request(p_request_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_req   public.booking_requests;
  v_quote uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_req from public.booking_requests where id = p_request_id for update;
  if v_req.id is null then raise exception 'request not found'; end if;
  if v_req.status is distinct from 'new' then raise exception 'this request is already %', v_req.status; end if;
  v_quote := public.create_quote(v_req.client_id, public.request_property(p_request_id));
  update public.booking_requests set status = 'quoted', quote_id = v_quote, responded_at = now() where id = p_request_id;
  return v_quote;
end $$;

-- Owner: answer a request. 'scheduled' must point at a job or schedule for the same client.
create function public.close_request(
  p_request_id     uuid,
  p_outcome        public.request_status,
  p_response       text default null,
  p_job_id         uuid default null,
  p_recurrence_id  uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_req public.booking_requests;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if p_outcome not in ('scheduled', 'declined') then
    raise exception 'close a request as scheduled or declined (quotes use quote_request)';
  end if;
  select * into v_req from public.booking_requests where id = p_request_id for update;
  if v_req.id is null then raise exception 'request not found'; end if;
  if v_req.status not in ('new', 'quoted') then
    raise exception 'this request is already %', v_req.status;
  end if;
  if p_outcome = 'declined' and nullif(trim(p_response), '') is null then
    raise exception 'give the customer a short reason when declining';
  end if;
  if p_job_id is not null and not exists (
       select 1 from public.jobs j join public.properties p on p.id = j.property_id
        where j.id = p_job_id and p.client_id = v_req.client_id) then
    raise exception 'that job is not for this customer';
  end if;
  if p_recurrence_id is not null and not exists (
       select 1 from public.recurrences r join public.properties p on p.id = r.property_id
        where r.id = p_recurrence_id and p.client_id = v_req.client_id) then
    raise exception 'that schedule is not for this customer';
  end if;
  if p_outcome = 'scheduled' and v_req.kind = 'booking' and p_job_id is null and p_recurrence_id is null then
    raise exception 'link the job or schedule you created';
  end if;

  update public.booking_requests set
    status = p_outcome,
    owner_response = nullif(trim(p_response), ''),
    scheduled_job_id = coalesce(p_job_id, scheduled_job_id),
    recurrence_id = coalesce(p_recurrence_id, recurrence_id),
    responded_at = now()
  where id = p_request_id;
end $$;

alter table public.booking_requests enable row level security;
create policy owner_read on public.booking_requests
  for select to authenticated using (public.is_owner());
create policy requester_read on public.booking_requests
  for select to authenticated using (requester_id = auth.uid());

revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
revoke execute on function public.handle_new_user()          from authenticated;
revoke execute on function public.guard_profile_role()       from authenticated;
revoke execute on function public.stamp_time_entry_edit()    from authenticated;
revoke execute on function public.guard_paid_time_entry()    from authenticated;
revoke execute on function public.guard_time_entry_delete()  from authenticated;
revoke execute on function public.next_number(text)                    from authenticated;
revoke execute on function public.recalc_totals(uuid, uuid)            from authenticated;
revoke execute on function public.refresh_invoice_payment_status(uuid) from authenticated;
revoke execute on function public.payable_entries(uuid, date, date)    from authenticated;
revoke execute on function public.record_stripe_payment(uuid, bigint, text, text) from authenticated;
grant  execute on function public.record_stripe_payment(uuid, bigint, text, text) to service_role;
