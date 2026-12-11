-- Multi-tenant phase 6 (docs/saas-plan.md §5): card payments go to each business's own Stripe account.
--
-- Stripe Connect, Standard accounts, direct charges: the owner connects (or creates) a Stripe account from
-- Settings (stripe-connect Edge Function, Account Link onboarding); Checkout sessions are created on that
-- account and its payouts, refunds and disputes stay with the business. We store only the account id and
-- whether it can take charges; both are written by the service role (Edge Functions), never by the app.
--
-- Org #1 keeps charging on the platform account itself (it IS 5 Minutes Away's account), as before. Any other
-- business must connect an account first. record_stripe_payment now takes the event's account and refuses a
-- payment whose account doesn't belong to the invoice's business, so one business's Stripe account can never
-- mark another business's invoice paid.

alter table public.organizations
  add column stripe_account_id      text unique check (stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  add column stripe_charges_enabled boolean not null default false;

-- Card payments can start in the caller's business: a connected account that takes charges, or org #1 on the
-- platform account. Invoker: members already read their organization row.
create function public.card_payments_ready() returns boolean
language sql stable set search_path = public as $$
  select coalesce((select o.stripe_charges_enabled or (o.id = public.default_org_id() and o.stripe_account_id is null)
                     from public.organizations o where o.id = public.current_org()), false)
$$;

-- p_account: the connected account the event came from (Stripe's event.account), null for the platform account.
drop function public.record_stripe_payment(uuid, bigint, text, text);
create function public.record_stripe_payment(p_invoice_id uuid, p_amount_cents bigint, p_session_id text,
                                             p_payment_intent text, p_account text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_expected text;
  v_id uuid;
begin
  select i.org_id, o.stripe_account_id into v_org, v_expected
    from public.invoices i join public.organizations o on o.id = i.org_id
   where i.id = p_invoice_id;
  if v_org is null then
    raise exception 'invoice % not found', p_invoice_id;
  end if;
  if p_account is null then
    if v_org <> public.default_org_id() or v_expected is not null then
      raise exception 'invoice % belongs to a business that takes payments on its own Stripe account', p_invoice_id;
    end if;
  elsif v_expected is distinct from p_account then
    raise exception 'Stripe account % does not belong to the business of invoice %', p_account, p_invoice_id;
  end if;

  insert into public.payments (org_id, invoice_id, amount_cents, method, paid_on, reference,
                               stripe_session_id, stripe_payment_intent)
  values (v_org, p_invoice_id, p_amount_cents, 'stripe', (now() at time zone public.org_timezone(v_org))::date,
          'Stripe ' || coalesce(p_payment_intent, p_session_id), p_session_id, p_payment_intent)
  on conflict (stripe_session_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate');
  end if;
  perform public.refresh_invoice_payment_status(p_invoice_id);
  return jsonb_build_object('recorded', true, 'payment_id', v_id);
end $$;

-- Service-role writers for the Edge Functions (the app never sets these).
create function public.set_stripe_account(p_org uuid, p_account text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_current text;
begin
  update public.organizations set stripe_account_id = p_account
   where id = p_org and stripe_account_id is null;
  select stripe_account_id into v_current from public.organizations where id = p_org;
  if v_current is null then raise exception 'organization % not found', p_org; end if;
  return v_current;  -- an account set earlier wins; the caller uses this one
end $$;

create function public.set_stripe_charges_enabled(p_account text, p_enabled boolean) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.organizations set stripe_charges_enabled = p_enabled where stripe_account_id = p_account;
  return found;
end $$;

revoke execute on function public.record_stripe_payment(uuid, bigint, text, text, text),
  public.set_stripe_account(uuid, text), public.set_stripe_charges_enabled(text, boolean)
  from public, anon, authenticated, cleanops_definer;
grant  execute on function public.record_stripe_payment(uuid, bigint, text, text, text),
  public.set_stripe_account(uuid, text), public.set_stripe_charges_enabled(text, boolean) to service_role;
revoke execute on function public.card_payments_ready() from public, anon;
grant  execute on function public.card_payments_ready() to authenticated, cleanops_definer;
