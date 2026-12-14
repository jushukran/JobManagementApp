-- Transactional email (owner: new booking/change request; requester: request answered; client: quote sent,
-- invoice sent, job reminder the day before).
--
--  * email_log is an outbox: triggers on booking_requests / quotes / invoices (and the hourly
--    enqueue_job_reminders) add one row per message, snapshotting what the email shows. unique (org_id,
--    dedupe_key) makes every event send at most once, whichever RPC or retry caused it.
--  * The send-email Edge Function claims rows (claim_emails), sends through Resend with the row id as the
--    Idempotency-Key, and records the outcome (finish_email). Both are service-role only. pg_cron + pg_net call
--    the function every minute while email_due() (schedule SQL is project-specific; see the function header).
--  * Sender: the org's name as the From name, business_settings.email (else an owner's email) as Reply-To.
--  * Owners read their org's log; nobody writes it through the API.

create table public.email_log (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  kind         text not null check (kind in ('request_new', 'request_answered', 'quote_sent', 'invoice_sent',
                                              'job_reminder')),
  ref_id       uuid,
  dedupe_key   text not null,
  to_email     text not null,
  payload      jsonb not null,
  status       text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  attempts     integer not null default 0,
  last_error   text,
  provider_id  text,
  created_at   timestamptz not null default now(),
  claimed_at   timestamptz,
  sent_at      timestamptz,
  unique (org_id, dedupe_key)
);
create index email_log_org_idx on public.email_log (org_id, created_at desc);
create index email_log_due_idx on public.email_log (created_at) where status <> 'sent';

alter table public.email_log enable row level security;
create policy org_scope on public.email_log as restrictive for all to authenticated
  using (org_id = (select public.current_org())) with check (org_id = (select public.current_org()));
create policy owner_read on public.email_log for select to authenticated using (public.is_owner());
create policy definer_all on public.email_log for all to cleanops_definer using (true) with check (true);
revoke all on public.email_log from anon, authenticated;
grant select on public.email_log to authenticated;

-- ───────────────────────── Enqueue (postgres-owned, not API-callable) ─────────────────────────

create function public.email_sender(p_org uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'org_name', o.name,
    'org_slug', o.slug,
    'reply_to', coalesce(nullif(trim(s.email), ''),
                         (select p.email from public.org_members m join public.profiles p on p.id = m.user_id
                           where m.org_id = o.id and m.role = 'owner' and m.deactivated_at is null
                           order by m.created_at limit 1)))
    from public.organizations o
    left join public.business_settings s on s.org_id = o.id
   where o.id = p_org
$$;

create function public.enqueue_email(p_org uuid, p_kind text, p_ref uuid, p_key text, p_to text, p_payload jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_to is null or position('@' in p_to) = 0 then return; end if;
  insert into public.email_log (org_id, kind, ref_id, dedupe_key, to_email, payload)
  values (p_org, p_kind, p_ref, p_key, lower(trim(p_to)), public.email_sender(p_org) || p_payload)
  on conflict (org_id, dedupe_key) do nothing;
end $$;

create function public.email_on_request() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_owner record;
  v_name  text;
  v_addr  text;
begin
  select coalesce(nullif(trim(new.contact_name), ''), c.name, p.full_name, p.email) into v_name
    from public.profiles p left join public.clients c on c.id = new.client_id
   where p.id = new.requester_id;
  select coalesce(pr.address, new.address) into v_addr
    from (select 1) x left join public.properties pr on pr.id = new.property_id;

  if tg_op = 'INSERT' then
    for v_owner in
      select m.user_id, p.email from public.org_members m join public.profiles p on p.id = m.user_id
       where m.org_id = new.org_id and m.role = 'owner' and m.deactivated_at is null
    loop
      perform public.enqueue_email(new.org_id, 'request_new', new.id,
        'request_new:' || new.id || ':' || v_owner.user_id, v_owner.email,
        jsonb_build_object('request_kind', new.kind, 'from_name', v_name, 'service', new.service,
          'frequency', new.frequency, 'preferred_date', new.preferred_date, 'time_window', new.time_window,
          'alternate_date', new.alternate_date, 'address', v_addr, 'message', new.message,
          'path', '/owner/requests/' || new.id));
    end loop;
  elsif old.status = 'new' and new.status in ('quoted', 'scheduled', 'declined') then
    perform public.enqueue_email(new.org_id, 'request_answered', new.id, 'request_answered:' || new.id,
      (select email from public.profiles where id = new.requester_id),
      jsonb_build_object('request_kind', new.kind, 'to_name', v_name, 'outcome', new.status,
        'response', new.owner_response, 'preferred_date', new.preferred_date, 'address', v_addr,
        'path', '/'));
  end if;
  return null;
end $$;

create trigger booking_requests_email
  after insert or update of status on public.booking_requests
  for each row execute function public.email_on_request();

-- Lines of a quote or invoice, in order, for the email body.
create function public.email_lines(p_quote uuid, p_invoice uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('description', description, 'quantity', quantity,
                                               'unit_price_cents', unit_price_cents, 'amount_cents', amount_cents)
                            order by position), '[]'::jsonb)
    from public.line_items
   where (p_quote is not null and quote_id = p_quote) or (p_invoice is not null and invoice_id = p_invoice)
$$;

create function public.email_on_quote_sent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'draft' and new.status = 'sent' then
    perform public.enqueue_email(new.org_id, 'quote_sent', new.id, 'quote_sent:' || new.id, c.email,
      jsonb_build_object('to_name', c.name, 'number', new.number, 'issue_date', new.issue_date,
        'valid_until', new.valid_until, 'notes', new.notes, 'subtotal_cents', new.subtotal_cents,
        'tax_cents', new.tax_cents, 'total_cents', new.total_cents,
        'lines', public.email_lines(new.id, null), 'path', '/quote/' || new.id))
      from public.clients c where c.id = new.client_id;
  end if;
  return null;
end $$;

create trigger quotes_email after update of status on public.quotes
  for each row execute function public.email_on_quote_sent();

create function public.email_on_invoice_sent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'draft' and new.status = 'sent' then
    perform public.enqueue_email(new.org_id, 'invoice_sent', new.id, 'invoice_sent:' || new.id, c.email,
      jsonb_build_object('to_name', c.name, 'number', new.number, 'issue_date', new.issue_date,
        'due_date', new.due_date, 'notes', new.notes, 'subtotal_cents', new.subtotal_cents,
        'tax_cents', new.tax_cents, 'total_cents', new.total_cents, 'paid_cents', new.paid_cents,
        'hst_number', s.hst_number,
        -- same rule as card_payments_ready(), for this invoice's org
        'pay_online', coalesce(s.online_payments_enabled, false)
                      and (o.stripe_charges_enabled or (o.id = public.default_org_id() and o.stripe_account_id is null)),
        'lines', public.email_lines(null, new.id), 'path', '/invoice/' || new.id))
      from public.clients c
      join public.organizations o on o.id = new.org_id
      left join public.business_settings s on s.org_id = new.org_id
     where c.id = new.client_id;
  end if;
  return null;
end $$;

create trigger invoices_email after update of status on public.invoices
  for each row execute function public.email_on_invoice_sent();

-- Hourly: from 09:00 the day before (org time), one reminder per job per date (a rescheduled job gets another).
create function public.enqueue_job_reminders(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_before bigint;
  v_after  bigint;
begin
  select count(*) into v_before from public.email_log where kind = 'job_reminder';
  perform public.enqueue_email(j.org_id, 'job_reminder', j.id,
      'job_reminder:' || j.id || ':' || (j.scheduled_start at time zone o.timezone)::date, c.email,
      jsonb_build_object('to_name', c.name, 'title', j.title, 'address', p.address,
        'starts', to_char(j.scheduled_start at time zone o.timezone, 'FMDay, FMMonth FMDD "at" FMHH12:MI AM'),
        'path', '/job/' || j.id))
    from public.jobs j
    join public.organizations o on o.id = j.org_id
    join public.properties p on p.id = j.property_id
    join public.clients c on c.id = p.client_id
   where j.status = 'scheduled'
     and extract(hour from p_now at time zone o.timezone) >= 9
     and (j.scheduled_start at time zone o.timezone)::date = (p_now at time zone o.timezone)::date + 1
     and j.scheduled_start > p_now;
  select count(*) into v_after from public.email_log where kind = 'job_reminder';
  return v_after - v_before;
end $$;

-- ───────────────────────── Sender side (service role) ─────────────────────────

-- Due: queued, or a failed/abandoned attempt (3 tries, 10 minutes apart), and less than 2 days old.
create function public.email_due() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.email_log
     where created_at > now() - interval '2 days'
       and (status = 'queued'
            or (status in ('sending', 'failed') and attempts < 3 and claimed_at < now() - interval '10 minutes')))
$$;

create function public.claim_emails(p_max integer default 20) returns setof public.email_log
language plpgsql security definer set search_path = public as $$
begin
  return query
  update public.email_log e set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
   where e.id in (
     select id from public.email_log
      where created_at > now() - interval '2 days'
        and (status = 'queued'
             or (status in ('sending', 'failed') and attempts < 3 and claimed_at < now() - interval '10 minutes'))
      order by created_at
      limit greatest(1, least(p_max, 100))
      for update skip locked)
  returning e.*;
end $$;

create function public.finish_email(p_id uuid, p_ok boolean, p_provider_id text default null,
                                    p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.email_log set
    status = case when p_ok then 'sent' else 'failed' end,
    sent_at = case when p_ok then now() end,
    provider_id = coalesce(p_provider_id, provider_id),
    last_error = case when p_ok then null else left(p_error, 500) end
  where id = p_id and status = 'sending';
end $$;

revoke execute on function public.email_sender(uuid), public.enqueue_email(uuid, text, uuid, text, text, jsonb),
  public.email_on_request(), public.email_lines(uuid, uuid), public.email_on_quote_sent(),
  public.email_on_invoice_sent(), public.enqueue_job_reminders(timestamptz), public.email_due(), public.claim_emails(integer),
  public.finish_email(uuid, boolean, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_emails(integer), public.finish_email(uuid, boolean, text, text), public.email_due()
  to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('enqueue-job-reminders', '7 * * * *', 'select public.enqueue_job_reminders()');
  end if;
end $$;
