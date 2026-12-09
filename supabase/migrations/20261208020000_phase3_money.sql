-- Phase 3: business settings, job prices, quotes, invoices with HST, payments (manual + Stripe),
-- contractor agreements, contractor pay statements.
--
-- Money is integer cents everywhere. Tax rates are basis points (1300 = 13 %).
-- Money tables have SELECT policies only: every write goes through a security-definer
-- function below, so totals, numbers and statuses cannot be set directly through the API.

-- ───────────────────────── Settings ─────────────────────────

create table public.business_settings (
  id                         boolean primary key default true check (id),
  business_name              text not null default 'My Cleaning Co.',
  address                    text,
  phone                      text,
  email                      text,
  hst_number                 text,
  tax_rate_bp                integer not null default 1300 check (tax_rate_bp between 0 and 10000),
  payment_terms_days         integer not null default 14 check (payment_terms_days between 0 and 365),
  online_payments_enabled    boolean not null default false,
  next_invoice_no            integer not null default 1 check (next_invoice_no > 0),
  next_quote_no              integer not null default 1 check (next_quote_no > 0),
  next_pay_no                integer not null default 1 check (next_pay_no > 0)
);
insert into public.business_settings default values;

alter table public.business_settings enable row level security;
create policy owner_update on public.business_settings
  for update to authenticated using (public.is_owner()) with check (public.is_owner());
create policy members_read on public.business_settings
  for select to authenticated using (public.my_role() in ('owner', 'cleaner', 'client'));

-- Takes the next number for a series under a row lock so concurrent sends never share one.
create function public.next_number(p_series text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  perform 1 from public.business_settings for update;
  case p_series
    when 'invoice' then update public.business_settings set next_invoice_no = next_invoice_no + 1 returning next_invoice_no - 1 into v_n;
    when 'quote'   then update public.business_settings set next_quote_no   = next_quote_no + 1   returning next_quote_no - 1   into v_n;
    when 'pay'     then update public.business_settings set next_pay_no     = next_pay_no + 1     returning next_pay_no - 1     into v_n;
    else raise exception 'unknown number series %', p_series;
  end case;
  return case p_series when 'invoice' then 'INV-' when 'quote' then 'Q-' else 'PAY-' end || lpad(v_n::text, 4, '0');
end $$;

-- ───────────────────────── Prices on jobs ─────────────────────────

alter table public.jobs        add column price_cents bigint check (price_cents >= 0);
alter table public.recurrences add column price_cents bigint check (price_cents >= 0);

-- Unused until now; pay is computed in integer cents.
alter table public.profiles drop column hourly_rate;
alter table public.profiles add column hourly_rate_cents integer check (hourly_rate_cents >= 0);

drop function public.create_job(uuid, text, timestamptz, timestamptz, text, uuid[], uuid);
create function public.create_job(
  p_property_id  uuid,
  p_title        text,
  p_start        timestamptz,
  p_end          timestamptz,
  p_notes        text default null,
  p_cleaner_ids  uuid[] default '{}',
  p_template_id  uuid default null,
  p_price_cents  bigint default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_job_id uuid;
begin
  if not public.is_owner() then
    raise exception 'owner only';
  end if;
  if exists (select 1 from unnest(p_cleaner_ids) c
             where not exists (select 1 from public.profiles where id = c and role = 'cleaner')) then
    raise exception 'can only assign users with the cleaner role';
  end if;

  insert into public.jobs (property_id, title, scheduled_start, scheduled_end, notes, price_cents)
  values (p_property_id, p_title, p_start, p_end, nullif(trim(p_notes), ''), p_price_cents)
  returning id into v_job_id;

  insert into public.job_assignments (job_id, cleaner_id)
  select v_job_id, c from unnest(p_cleaner_ids) c;

  if p_template_id is not null then
    perform public.apply_checklist_template(v_job_id, p_template_id);
  end if;
  return v_job_id;
end $$;

-- Same as phase 1 plus copying the schedule's price onto each generated job.
create or replace function public.generate_recurring_jobs(
  p_until date,
  p_timezone text default 'America/Toronto'
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  if not public.is_owner() then
    raise exception 'owner only';
  end if;

  with occurrences as (
    select r.*, g.d::date as occ
      from public.recurrences r
      cross join lateral generate_series(
        greatest(r.start_date, (now() at time zone p_timezone)::date)::timestamp,
        least(coalesce(r.end_date, p_until), p_until)::timestamp,
        interval '1 day'
      ) as g(d)
     where r.active
       and case r.freq
             when 'weekly'   then extract(dow from g.d::date) = r.weekday
             -- matching weekdays are exactly 7 days apart, so this alternates 0,1,0,1… from start_date
             when 'biweekly' then extract(dow from g.d::date) = r.weekday
                                  and (floor((g.d::date - r.start_date) / 7.0)::int % 2) = 0
             when 'monthly'  then extract(day from g.d::date) = r.day_of_month
           end
  ),
  inserted as (
    insert into public.jobs (property_id, title, scheduled_start, scheduled_end, recurrence_id, occurrence_date, price_cents)
    select property_id,
           title,
           (occ + start_time) at time zone p_timezone,
           (occ + start_time) at time zone p_timezone + make_interval(mins => duration_min),
           id,
           occ,
           price_cents
      from occurrences
    on conflict (recurrence_id, occurrence_date) where recurrence_id is not null do nothing
    returning id, recurrence_id
  ),
  assigned as (
    insert into public.job_assignments (job_id, cleaner_id)
    select i.id, r.default_cleaner_id
      from inserted i join public.recurrences r on r.id = i.recurrence_id
     where r.default_cleaner_id is not null
    returning job_id
  ),
  checklisted as (
    insert into public.job_checklist_items (job_id, position, label)
    select i.id, t.position, t.label
      from inserted i
      join public.recurrences r on r.id = i.recurrence_id
      join public.checklist_template_items t on t.template_id = r.checklist_template_id
    returning job_id
  )
  select count(*) into v_count from inserted;

  return v_count;
end $$;

-- ───────────────────────── Quotes & invoices ─────────────────────────

create type public.quote_status   as enum ('draft', 'sent', 'accepted', 'declined');
create type public.invoice_status as enum ('draft', 'sent', 'paid', 'void');
create type public.payment_method as enum ('stripe', 'etransfer', 'cash', 'cheque', 'other');

create table public.quotes (
  id              uuid primary key default gen_random_uuid(),
  number          text unique,
  client_id       uuid not null references public.clients (id) on delete restrict,
  property_id     uuid references public.properties (id) on delete set null,
  status          public.quote_status not null default 'draft',
  issue_date      date,
  valid_until     date,
  notes           text,
  tax_rate_bp     integer not null check (tax_rate_bp between 0 and 10000),
  subtotal_cents  bigint not null default 0,
  tax_cents       bigint not null default 0,
  total_cents     bigint not null default 0,
  sent_at         timestamptz,
  responded_at    timestamptz,
  responded_by    uuid references public.profiles (id) on delete set null,
  invoice_id      uuid,
  created_at      timestamptz not null default now()
);
create index on public.quotes (client_id);

create table public.invoices (
  id              uuid primary key default gen_random_uuid(),
  number          text unique,
  client_id       uuid not null references public.clients (id) on delete restrict,
  quote_id        uuid references public.quotes (id) on delete set null,
  status          public.invoice_status not null default 'draft',
  issue_date      date,
  due_date        date,
  notes           text,
  tax_rate_bp     integer not null check (tax_rate_bp between 0 and 10000),
  subtotal_cents  bigint not null default 0,
  tax_cents       bigint not null default 0,
  total_cents     bigint not null default 0,
  paid_cents      bigint not null default 0,
  sent_at         timestamptz,
  paid_at         timestamptz,
  voided_at       timestamptz,
  created_at      timestamptz not null default now()
);
create index on public.invoices (client_id);
alter table public.quotes add foreign key (invoice_id) references public.invoices (id) on delete set null;

-- Quote and invoice lines share one table and one totals rule.
create table public.line_items (
  id                uuid primary key default gen_random_uuid(),
  quote_id          uuid references public.quotes (id) on delete cascade,
  invoice_id        uuid references public.invoices (id) on delete cascade,
  position          integer not null,
  description       text not null check (length(trim(description)) > 0),
  quantity          numeric(10, 2) not null check (quantity > 0),
  -- may be negative for a discount line
  unit_price_cents  bigint not null,
  amount_cents      bigint generated always as (round(quantity * unit_price_cents)::bigint) stored,
  taxable           boolean not null default true,
  job_id            uuid references public.jobs (id) on delete set null,
  check (num_nonnulls(quote_id, invoice_id) = 1)
);
create index on public.line_items (quote_id);
create index on public.line_items (invoice_id);
create index on public.line_items (job_id);

create table public.payments (
  id                  uuid primary key default gen_random_uuid(),
  invoice_id          uuid not null references public.invoices (id) on delete restrict,
  amount_cents        bigint not null check (amount_cents > 0),
  method              public.payment_method not null,
  paid_on             date not null,
  reference           text,
  stripe_session_id   text unique,
  stripe_payment_intent text,
  recorded_by         uuid references public.profiles (id) on delete set null,
  created_at          timestamptz not null default now()
);
create index on public.payments (invoice_id);

-- Tax on a taxable amount, rounded half away from zero to the cent.
create function public.tax_on(p_cents bigint, p_rate_bp integer) returns bigint
language sql immutable strict as $$
  select round(p_cents::numeric * p_rate_bp / 10000)::bigint
$$;

-- The single totals rule for both quotes and invoices.
create function public.recalc_totals(p_quote_id uuid, p_invoice_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_sub     bigint;
  v_taxable bigint;
  v_tax     bigint;
begin
  select coalesce(sum(amount_cents), 0), coalesce(sum(amount_cents) filter (where taxable), 0)
    into v_sub, v_taxable
    from public.line_items
   where (p_quote_id is not null and quote_id = p_quote_id)
      or (p_invoice_id is not null and invoice_id = p_invoice_id);

  if p_invoice_id is not null then
    select public.tax_on(v_taxable, tax_rate_bp) into v_tax from public.invoices where id = p_invoice_id;
    update public.invoices set subtotal_cents = v_sub, tax_cents = v_tax, total_cents = v_sub + v_tax
     where id = p_invoice_id;
  else
    select public.tax_on(v_taxable, tax_rate_bp) into v_tax from public.quotes where id = p_quote_id;
    update public.quotes set subtotal_cents = v_sub, tax_cents = v_tax, total_cents = v_sub + v_tax
     where id = p_quote_id;
  end if;
end $$;

-- Only drafts can change; returns the parent so callers can recalc it.
create function public.assert_draft(p_quote_id uuid, p_invoice_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_status text;
begin
  if p_invoice_id is not null then
    select status::text into v_status from public.invoices where id = p_invoice_id;
  else
    select status::text into v_status from public.quotes where id = p_quote_id;
  end if;
  if v_status is null then
    raise exception 'document not found';
  end if;
  if v_status <> 'draft' then
    raise exception 'only drafts can be changed (this one is %)', v_status;
  end if;
end $$;

create function public.save_line_item(
  p_id               uuid,
  p_quote_id         uuid,
  p_invoice_id       uuid,
  p_description      text,
  p_quantity         numeric,
  p_unit_price_cents bigint,
  p_taxable          boolean default true
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_line public.line_items;
  v_id   uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;

  if p_id is not null then
    select * into v_line from public.line_items where id = p_id;
    if v_line.id is null then raise exception 'line not found'; end if;
    perform public.assert_draft(v_line.quote_id, v_line.invoice_id);
    update public.line_items set description = trim(p_description), quantity = p_quantity,
           unit_price_cents = p_unit_price_cents, taxable = p_taxable
     where id = p_id;
    perform public.recalc_totals(v_line.quote_id, v_line.invoice_id);
    return p_id;
  end if;

  if num_nonnulls(p_quote_id, p_invoice_id) <> 1 then
    raise exception 'give exactly one of quote or invoice';
  end if;
  perform public.assert_draft(p_quote_id, p_invoice_id);
  insert into public.line_items (quote_id, invoice_id, position, description, quantity, unit_price_cents, taxable)
  values (p_quote_id, p_invoice_id,
          coalesce((select max(position) from public.line_items
                     where quote_id is not distinct from p_quote_id and invoice_id is not distinct from p_invoice_id), 0) + 1,
          trim(p_description), p_quantity, p_unit_price_cents, p_taxable)
  returning id into v_id;
  perform public.recalc_totals(p_quote_id, p_invoice_id);
  return v_id;
end $$;

create function public.delete_line_item(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_line public.line_items;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_line from public.line_items where id = p_id;
  if v_line.id is null then raise exception 'line not found'; end if;
  perform public.assert_draft(v_line.quote_id, v_line.invoice_id);
  delete from public.line_items where id = p_id;
  perform public.recalc_totals(v_line.quote_id, v_line.invoice_id);
end $$;

-- ── Invoices ──

create function public.create_invoice(p_client_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  insert into public.invoices (client_id, tax_rate_bp)
  select p_client_id, tax_rate_bp from public.business_settings
  returning id into v_id;
  return v_id;
end $$;

create function public.update_invoice_draft(p_id uuid, p_due_date date, p_notes text, p_tax_rate_bp integer)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.assert_draft(null, p_id);
  update public.invoices set due_date = p_due_date, notes = nullif(trim(p_notes), ''), tax_rate_bp = p_tax_rate_bp
   where id = p_id;
  perform public.recalc_totals(null, p_id);
end $$;

-- Bills completed jobs at their price. A job already on a non-void invoice is skipped,
-- so nothing is billed twice. Returns how many jobs were added.
create function public.add_jobs_to_invoice(p_invoice_id uuid, p_job_ids uuid[]) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_client uuid;
  v_count  integer;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.assert_draft(null, p_invoice_id);
  select client_id into v_client from public.invoices where id = p_invoice_id;

  insert into public.line_items (invoice_id, position, description, quantity, unit_price_cents, job_id)
  select p_invoice_id,
         coalesce((select max(position) from public.line_items where invoice_id = p_invoice_id), 0)
           + row_number() over (order by j.scheduled_start),
         j.title || ' – ' || to_char(j.scheduled_start at time zone 'America/Toronto', 'Mon DD, YYYY') || ' – ' || p.address,
         1,
         coalesce(j.price_cents, 0),
         j.id
    from public.jobs j
    join public.properties p on p.id = j.property_id
   where j.id = any (p_job_ids)
     and j.status = 'completed'
     and p.client_id = v_client
     and not exists (select 1 from public.line_items li join public.invoices i on i.id = li.invoice_id
                      where li.job_id = j.id and i.status <> 'void');
  get diagnostics v_count = row_count;
  perform public.recalc_totals(null, p_invoice_id);
  return v_count;
end $$;

create function public.send_invoice(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_inv    public.invoices;
  v_number text;
  v_terms  integer;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.assert_draft(null, p_id);
  select * into v_inv from public.invoices where id = p_id;
  if v_inv.total_cents <= 0 then
    raise exception 'an invoice needs a total above zero before it can be sent';
  end if;
  select payment_terms_days into v_terms from public.business_settings;
  v_number := public.next_number('invoice');
  update public.invoices set
    number = v_number, status = 'sent', sent_at = now(),
    issue_date = (now() at time zone 'America/Toronto')::date,
    due_date = coalesce(due_date, (now() at time zone 'America/Toronto')::date + v_terms)
  where id = p_id;
  return v_number;
end $$;

create function public.void_invoice(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.invoices;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_inv from public.invoices where id = p_id;
  if v_inv.id is null then raise exception 'invoice not found'; end if;
  if v_inv.status = 'draft' then
    raise exception 'delete a draft instead of voiding it';
  end if;
  if v_inv.paid_cents > 0 then
    raise exception 'this invoice has payments recorded; remove or refund them before voiding';
  end if;
  update public.invoices set status = 'void', voided_at = now() where id = p_id;
end $$;

create function public.delete_draft(p_quote_id uuid, p_invoice_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.assert_draft(p_quote_id, p_invoice_id);
  if p_invoice_id is not null then
    delete from public.invoices where id = p_invoice_id;
  else
    delete from public.quotes where id = p_quote_id;
  end if;
end $$;

-- Recomputes paid_cents and flips sent ⇄ paid. Void and draft invoices keep their status.
create function public.refresh_invoice_payment_status(p_invoice_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.invoices i set
    paid_cents = s.paid,
    status = case when i.status in ('sent', 'paid')
                  then (case when s.paid >= i.total_cents then 'paid' else 'sent' end)::public.invoice_status
                  else i.status end,
    paid_at = case when i.status in ('sent', 'paid') and s.paid >= i.total_cents
                   then coalesce(i.paid_at, now()) else null end
  from (select coalesce(sum(amount_cents), 0) as paid from public.payments where invoice_id = p_invoice_id) s
  where i.id = p_invoice_id;
end $$;

create function public.record_payment(
  p_invoice_id  uuid,
  p_amount_cents bigint,
  p_method      public.payment_method,
  p_paid_on     date,
  p_reference   text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.invoices;
  v_id  uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if p_method = 'stripe' then
    raise exception 'Stripe payments are recorded automatically';
  end if;
  select * into v_inv from public.invoices where id = p_invoice_id for update;
  if v_inv.status is distinct from 'sent' then
    raise exception 'payments can only be recorded on a sent, unpaid invoice (this one is %)', v_inv.status;
  end if;
  if p_amount_cents <= 0 or p_amount_cents > v_inv.total_cents - v_inv.paid_cents then
    raise exception 'amount must be between $0.01 and the balance due ($%)',
      to_char((v_inv.total_cents - v_inv.paid_cents) / 100.0, 'FM999999990.00');
  end if;
  insert into public.payments (invoice_id, amount_cents, method, paid_on, reference, recorded_by)
  values (p_invoice_id, p_amount_cents, p_method, p_paid_on, nullif(trim(p_reference), ''), auth.uid())
  returning id into v_id;
  perform public.refresh_invoice_payment_status(p_invoice_id);
  return v_id;
end $$;

create function public.delete_payment(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pay public.payments;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_pay from public.payments where id = p_id;
  if v_pay.id is null then raise exception 'payment not found'; end if;
  if v_pay.method = 'stripe' then
    raise exception 'refund Stripe payments in Stripe; they can''t be deleted here';
  end if;
  delete from public.payments where id = p_id;
  perform public.refresh_invoice_payment_status(v_pay.invoice_id);
end $$;

-- Called only by the stripe-webhook Edge Function with the service-role key.
-- Idempotent: Stripe retries webhooks, and a session is recorded at most once.
create function public.record_stripe_payment(
  p_invoice_id        uuid,
  p_amount_cents      bigint,
  p_session_id        text,
  p_payment_intent    text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.invoices where id = p_invoice_id) then
    raise exception 'invoice % not found', p_invoice_id;
  end if;
  insert into public.payments (invoice_id, amount_cents, method, paid_on, reference,
                               stripe_session_id, stripe_payment_intent)
  values (p_invoice_id, p_amount_cents, 'stripe', (now() at time zone 'America/Toronto')::date,
          'Stripe ' || coalesce(p_payment_intent, p_session_id), p_session_id, p_payment_intent)
  on conflict (stripe_session_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate');
  end if;
  perform public.refresh_invoice_payment_status(p_invoice_id);
  return jsonb_build_object('recorded', true, 'payment_id', v_id);
end $$;

-- ── Quotes ──

create function public.create_quote(p_client_id uuid, p_property_id uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if p_property_id is not null
     and not exists (select 1 from public.properties where id = p_property_id and client_id = p_client_id) then
    raise exception 'property does not belong to this client';
  end if;
  insert into public.quotes (client_id, property_id, tax_rate_bp)
  select p_client_id, p_property_id, tax_rate_bp from public.business_settings
  returning id into v_id;
  return v_id;
end $$;

create function public.update_quote_draft(p_id uuid, p_valid_until date, p_notes text, p_tax_rate_bp integer)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.assert_draft(p_id, null);
  update public.quotes set valid_until = p_valid_until, notes = nullif(trim(p_notes), ''), tax_rate_bp = p_tax_rate_bp
   where id = p_id;
  perform public.recalc_totals(p_id, null);
end $$;

create function public.send_quote(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_q      public.quotes;
  v_number text;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform public.assert_draft(p_id, null);
  select * into v_q from public.quotes where id = p_id;
  if v_q.total_cents <= 0 then
    raise exception 'a quote needs a total above zero before it can be sent';
  end if;
  v_number := public.next_number('quote');
  update public.quotes set
    number = v_number, status = 'sent', sent_at = now(),
    issue_date = (now() at time zone 'America/Toronto')::date,
    valid_until = coalesce(valid_until, (now() at time zone 'America/Toronto')::date + 30)
  where id = p_id;
  return v_number;
end $$;

-- The quote's client (or the owner on their behalf) accepts or declines a sent quote.
create function public.respond_to_quote(p_id uuid, p_accept boolean) returns public.quote_status
language plpgsql security definer set search_path = public as $$
declare
  v_q public.quotes;
begin
  select * into v_q from public.quotes where id = p_id for update;
  if v_q.id is null then raise exception 'quote not found'; end if;
  if not (public.is_owner()
          or (public.my_role() = 'client' and v_q.client_id = public.my_client_id())) then
    raise exception 'not your quote';
  end if;
  if v_q.status is distinct from 'sent' then
    raise exception 'this quote is % and can no longer be answered', v_q.status;
  end if;
  if v_q.valid_until < (now() at time zone 'America/Toronto')::date and p_accept then
    raise exception 'this quote expired on %', v_q.valid_until;
  end if;
  update public.quotes set
    status = case when p_accept then 'accepted' else 'declined' end::public.quote_status,
    responded_at = now(), responded_by = auth.uid()
  where id = p_id
  returning status into v_q.status;
  return v_q.status;
end $$;

create function public.convert_quote_to_invoice(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_q   public.quotes;
  v_inv uuid;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_q from public.quotes where id = p_id for update;
  if v_q.status is distinct from 'accepted' then
    raise exception 'only accepted quotes can be invoiced';
  end if;
  if v_q.invoice_id is not null then
    raise exception 'this quote was already invoiced';
  end if;
  insert into public.invoices (client_id, quote_id, tax_rate_bp, notes)
  values (v_q.client_id, v_q.id, v_q.tax_rate_bp, v_q.notes)
  returning id into v_inv;
  insert into public.line_items (invoice_id, position, description, quantity, unit_price_cents, taxable)
  select v_inv, position, description, quantity, unit_price_cents, taxable
    from public.line_items where quote_id = p_id;
  perform public.recalc_totals(null, v_inv);
  update public.quotes set invoice_id = v_inv where id = p_id;
  return v_inv;
end $$;

-- ───────────────────────── Contractor agreements ─────────────────────────

-- Published versions are immutable; publishing again creates a new version that every
-- cleaner must accept before their next check-in.
create table public.contractor_agreements (
  id            uuid primary key default gen_random_uuid(),
  version       integer not null unique,
  title         text not null,
  body          text not null,
  published_at  timestamptz not null default now(),
  published_by  uuid references public.profiles (id) on delete set null
);

create table public.agreement_acceptances (
  agreement_id  uuid not null references public.contractor_agreements (id) on delete restrict,
  cleaner_id    uuid not null references public.profiles (id) on delete restrict,
  signed_name   text not null check (length(trim(signed_name)) >= 2),
  accepted_at   timestamptz not null default now(),
  primary key (agreement_id, cleaner_id)
);

create function public.current_agreement_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.contractor_agreements order by version desc limit 1
$$;

create function public.needs_agreement(p_cleaner_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.current_agreement_id() is not null
     and not exists (select 1 from public.agreement_acceptances
                      where agreement_id = public.current_agreement_id() and cleaner_id = p_cleaner_id)
$$;

create function public.publish_agreement(p_title text, p_body text) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_version integer;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if length(trim(coalesce(p_body, ''))) < 20 then
    raise exception 'agreement text is too short';
  end if;
  select coalesce(max(version), 0) + 1 into v_version from public.contractor_agreements;
  insert into public.contractor_agreements (version, title, body, published_by)
  values (v_version, trim(p_title), p_body, auth.uid());
  return v_version;
end $$;

create function public.accept_agreement(p_agreement_id uuid, p_signed_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.my_role() is distinct from 'cleaner' then
    raise exception 'only cleaners sign the contractor agreement';
  end if;
  if p_agreement_id is distinct from public.current_agreement_id() then
    raise exception 'that is not the current agreement; reload and read the latest version';
  end if;
  insert into public.agreement_acceptances (agreement_id, cleaner_id, signed_name)
  values (p_agreement_id, auth.uid(), trim(p_signed_name))
  on conflict (agreement_id, cleaner_id) do nothing;
end $$;

-- Phase 2's check_in plus the agreement gate (first check after the role check).
create or replace function public.check_in(
  p_job_id      uuid,
  p_lat         double precision,
  p_lng         double precision,
  p_accuracy_m  double precision,
  p_note        text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_job    public.jobs;
  v_open   public.time_entries;
  v_geo    record;
  v_note   text := nullif(trim(p_note), '');
  v_id     uuid;
begin
  if public.my_role() is distinct from 'cleaner' or not public.is_assigned(p_job_id) then
    raise exception 'not assigned to this job';
  end if;

  if public.needs_agreement(auth.uid()) then
    return jsonb_build_object('ok', false, 'reason', 'agreement_required');
  end if;

  select * into v_job from public.jobs where id = p_job_id;
  if v_job.status in ('completed', 'cancelled') then
    return jsonb_build_object('ok', false, 'reason', 'job_closed', 'status', v_job.status);
  end if;

  select * into v_open from public.time_entries where cleaner_id = auth.uid() and check_out_at is null;
  if v_open.id is not null then
    return jsonb_build_object('ok', false,
      'reason', case when v_open.job_id = p_job_id then 'already_checked_in' else 'checked_in_elsewhere' end,
      'job_id', v_open.job_id);
  end if;

  select * into v_geo from public.geofence_check(v_job.property_id, p_lat, p_lng, p_accuracy_m);
  if p_lat is null and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'no_location');
  end if;
  if v_geo.within = false and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'outside_geofence',
      'distance_m', round(v_geo.distance_m),
      'geofence_m', (select geofence_m from public.properties where id = v_job.property_id));
  end if;

  insert into public.time_entries (job_id, cleaner_id, check_in_lat, check_in_lng, check_in_accuracy_m,
                                   check_in_distance_m, check_in_within, check_in_note)
  values (p_job_id, auth.uid(), p_lat, p_lng, p_accuracy_m, v_geo.distance_m, v_geo.within, v_note)
  returning id into v_id;

  update public.jobs set status = 'in_progress', started_at = coalesce(started_at, now())
   where id = p_job_id and status = 'scheduled';

  return jsonb_build_object('ok', true, 'entry_id', v_id,
    'distance_m', round(v_geo.distance_m), 'within', v_geo.within);
end $$;

-- ───────────────────────── Contractor pay ─────────────────────────

create type public.pay_status as enum ('issued', 'paid');

create table public.pay_statements (
  id                 uuid primary key default gen_random_uuid(),
  number             text not null unique,
  cleaner_id         uuid not null references public.profiles (id) on delete restrict,
  period_start       date not null,
  period_end         date not null,
  -- rate is snapshotted so later rate changes never rewrite issued pay
  hourly_rate_cents  integer not null,
  total_minutes      integer not null,
  total_cents        bigint not null,
  status             public.pay_status not null default 'issued',
  notes              text,
  issued_at          timestamptz not null default now(),
  paid_at            timestamptz,
  paid_method        public.payment_method,
  paid_reference     text,
  check (period_end >= period_start)
);
create index on public.pay_statements (cleaner_id);

alter table public.time_entries
  add column pay_statement_id uuid references public.pay_statements (id) on delete set null;
create index on public.time_entries (pay_statement_id);

-- Pay for minutes at an hourly rate, one rounding on the total (not per entry).
create function public.pay_for(p_minutes bigint, p_rate_cents integer) returns bigint
language sql immutable strict as $$
  select round(p_minutes::numeric * p_rate_cents / 60)::bigint
$$;

-- Entries a statement for [p_from, p_to] would cover: closed, not yet on a statement,
-- checked in on those Toronto-local dates. Shared by preview and create so they can't disagree.
create function public.payable_entries(p_cleaner_id uuid, p_from date, p_to date)
returns setof public.time_entries
language sql stable security definer set search_path = public as $$
  select * from public.time_entries
   where cleaner_id = p_cleaner_id
     and check_out_at is not null
     and pay_statement_id is null
     and (check_in_at at time zone 'America/Toronto')::date between p_from and p_to
$$;

create function public.preview_pay(p_cleaner_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_rate    integer;
  v_minutes bigint;
  v_count   integer;
  v_open    integer;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select hourly_rate_cents into v_rate from public.profiles where id = p_cleaner_id;
  select coalesce(sum(round(extract(epoch from (check_out_at - check_in_at)) / 60)), 0)::bigint, count(*)
    into v_minutes, v_count
    from public.payable_entries(p_cleaner_id, p_from, p_to);
  select count(*) into v_open from public.time_entries
   where cleaner_id = p_cleaner_id and check_out_at is null
     and (check_in_at at time zone 'America/Toronto')::date between p_from and p_to;
  return jsonb_build_object(
    'entries', v_count,
    'minutes', v_minutes,
    'hourly_rate_cents', v_rate,
    'total_cents', case when v_rate is null then null else public.pay_for(v_minutes, v_rate) end,
    'open_entries', v_open);
end $$;

create function public.create_pay_statement(p_cleaner_id uuid, p_from date, p_to date, p_notes text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_preview jsonb := public.preview_pay(p_cleaner_id, p_from, p_to);
  v_id      uuid;
begin
  if (v_preview ->> 'hourly_rate_cents') is null then
    raise exception 'set this cleaner''s hourly rate first';
  end if;
  if (v_preview ->> 'entries')::int = 0 then
    raise exception 'no unpaid, checked-out time in that period';
  end if;
  insert into public.pay_statements (number, cleaner_id, period_start, period_end, hourly_rate_cents,
                                     total_minutes, total_cents, notes)
  values (public.next_number('pay'), p_cleaner_id, p_from, p_to, (v_preview ->> 'hourly_rate_cents')::int,
          (v_preview ->> 'minutes')::int, (v_preview ->> 'total_cents')::bigint, nullif(trim(p_notes), ''))
  returning id into v_id;
  update public.time_entries set pay_statement_id = v_id
   where id in (select id from public.payable_entries(p_cleaner_id, p_from, p_to));
  return v_id;
end $$;

create function public.mark_pay_statement_paid(p_id uuid, p_method public.payment_method, p_reference text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if p_method = 'stripe' then raise exception 'contractor pay isn''t sent through Stripe'; end if;
  update public.pay_statements set status = 'paid', paid_at = now(), paid_method = p_method,
         paid_reference = nullif(trim(p_reference), '')
   where id = p_id and status = 'issued';
  if not found then raise exception 'statement not found or already paid'; end if;
end $$;

-- Unpaid statements can be withdrawn; their time entries become payable again.
create function public.delete_pay_statement(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  delete from public.pay_statements where id = p_id and status = 'issued';
  if not found then raise exception 'statement not found or already paid'; end if;
end $$;

-- Time on a pay statement is frozen; the only allowed change is attaching/detaching the statement.
create function public.guard_paid_time_entry() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.pay_statement_id is not null
     and (new.check_in_at is distinct from old.check_in_at or new.check_out_at is distinct from old.check_out_at) then
    raise exception 'this time is on pay statement %; delete that statement before editing',
      (select number from public.pay_statements where id = old.pay_statement_id);
  end if;
  return new;
end $$;

create trigger time_entries_guard_paid
  before update on public.time_entries
  for each row execute function public.guard_paid_time_entry();

create or replace function public.guard_time_entry_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.pay_statement_id is not null then
    raise exception 'this time is on a pay statement; delete that statement first';
  end if;
  return old;
end $$;

create trigger time_entries_guard_delete
  before delete on public.time_entries
  for each row execute function public.guard_time_entry_delete();

-- Phase 2 stamped every owner update; attaching entries to a pay statement is not a time edit.
create or replace function public.stamp_time_entry_edit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_owner()
     and (new.check_in_at is distinct from old.check_in_at or new.check_out_at is distinct from old.check_out_at) then
    new.edited_by := auth.uid();
    new.edited_at := now();
  end if;
  return new;
end $$;

-- ───────────────────────── Row-level security ─────────────────────────

alter table public.quotes                 enable row level security;
alter table public.invoices               enable row level security;
alter table public.line_items             enable row level security;
alter table public.payments               enable row level security;
alter table public.contractor_agreements  enable row level security;
alter table public.agreement_acceptances  enable row level security;
alter table public.pay_statements         enable row level security;

-- Read-only policies; writes go through the functions above.
create policy owner_read on public.quotes     for select to authenticated using (public.is_owner());
create policy owner_read on public.invoices   for select to authenticated using (public.is_owner());
create policy owner_read on public.line_items for select to authenticated using (public.is_owner());
create policy owner_read on public.payments   for select to authenticated using (public.is_owner());

-- Clients see their own documents once sent (never drafts).
create policy client_read on public.quotes
  for select to authenticated
  using (public.my_role() = 'client' and client_id = public.my_client_id() and status <> 'draft');
create policy client_read on public.invoices
  for select to authenticated
  using (public.my_role() = 'client' and client_id = public.my_client_id() and status <> 'draft');
create policy client_read on public.line_items
  for select to authenticated
  using (public.my_role() = 'client' and (
    exists (select 1 from public.quotes q where q.id = line_items.quote_id
             and q.client_id = public.my_client_id() and q.status <> 'draft')
    or exists (select 1 from public.invoices i where i.id = line_items.invoice_id
                and i.client_id = public.my_client_id() and i.status <> 'draft')));
create policy client_read on public.payments
  for select to authenticated
  using (public.my_role() = 'client' and exists (
    select 1 from public.invoices i where i.id = payments.invoice_id and i.client_id = public.my_client_id()));

create policy members_read on public.contractor_agreements
  for select to authenticated using (public.my_role() in ('owner', 'cleaner'));
create policy owner_read on public.agreement_acceptances
  for select to authenticated using (public.is_owner());
create policy cleaner_read on public.agreement_acceptances
  for select to authenticated using (public.my_role() = 'cleaner' and cleaner_id = auth.uid());

create policy owner_read on public.pay_statements
  for select to authenticated using (public.is_owner());
create policy cleaner_read on public.pay_statements
  for select to authenticated using (public.my_role() = 'cleaner' and cleaner_id = auth.uid());

-- ───────────────────────── Function privileges ─────────────────────────

revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
revoke execute on function public.handle_new_user()          from authenticated;
revoke execute on function public.guard_profile_role()       from authenticated;
revoke execute on function public.stamp_time_entry_edit()    from authenticated;
revoke execute on function public.guard_paid_time_entry()    from authenticated;
revoke execute on function public.guard_time_entry_delete()  from authenticated;
-- internals that skip the owner check: callable only from inside other functions
revoke execute on function public.next_number(text)                   from authenticated;
revoke execute on function public.recalc_totals(uuid, uuid)           from authenticated;
revoke execute on function public.refresh_invoice_payment_status(uuid) from authenticated;
revoke execute on function public.payable_entries(uuid, date, date)   from authenticated;
-- Stripe webhook only (service role)
revoke execute on function public.record_stripe_payment(uuid, bigint, text, text) from authenticated;
grant  execute on function public.record_stripe_payment(uuid, bigint, text, text) to service_role;
