-- Multi-tenant phase 7 (docs/saas-plan.md §6): each business subscribes; a lapsed business becomes read-only.
--
--  * org_subscriptions: one row per org, made by trigger when the org is created (14-day trial, no card).
--    Org #1 is 'comped'. Stripe fields are written only by the service role (billing function / webhook).
--  * org_active(): comped or active, otherwise until 7 days after the later of trial end and paid period end.
--    A missing row counts as inactive (fail closed); the trigger means there always is one.
--  * Read-only when inactive, enforced by RESTRICTIVE policies on every tenant table for INSERT, UPDATE and
--    DELETE (ANDed onto every existing and future permissive policy, also inside cleanops_definer functions).
--    Exceptions: UPDATE on time_entries and jobs stays open so check_out always works (never strand a cleaner
--    on the clock). Reads are never blocked (never hold data hostage). Service-role and postgres-owned code
--    (webhooks, purges, signup, create_organization) bypasses RLS and keeps working.

create table public.org_subscriptions (
  org_id                  uuid primary key references public.organizations (id) on delete cascade,
  status                  text not null default 'trialing' check (status in
                            ('comped', 'trialing', 'active', 'past_due', 'canceled', 'incomplete',
                             'incomplete_expired', 'unpaid', 'paused')),
  trial_ends_at           timestamptz,
  current_period_end      timestamptz,
  stripe_customer_id      text unique check (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  stripe_subscription_id  text unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  updated_at              timestamptz not null default now()
);

alter table public.org_subscriptions enable row level security;
create policy org_scope on public.org_subscriptions as restrictive for all to authenticated
  using (org_id = (select public.current_org())) with check (org_id = (select public.current_org()));
create policy member_read on public.org_subscriptions for select to authenticated using (true);
create policy definer_all on public.org_subscriptions for all to cleanops_definer using (true) with check (true);
grant select on public.org_subscriptions to authenticated;

insert into public.org_subscriptions (org_id, status, trial_ends_at)
select id, case when id = public.default_org_id() then 'comped' else 'trialing' end,
       case when id = public.default_org_id() then null else now() + interval '14 days' end
  from public.organizations;

create function public.org_subscription_trial() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.org_subscriptions (org_id, status, trial_ends_at)
  values (new.id, 'trialing', now() + interval '14 days')
  on conflict (org_id) do nothing;
  return null;
end $$;
create trigger org_subscription_trial after insert on public.organizations
  for each row execute function public.org_subscription_trial();

-- The caller's current org may write. Postgres-owned so the write policies can read the row for any role.
create function public.org_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select s.status in ('comped', 'active')
           or greatest(coalesce(s.trial_ends_at, '-infinity'), coalesce(s.current_period_end, '-infinity'))
              + interval '7 days' > now()
      from public.org_subscriptions s
     where s.org_id = public.current_org()), false)
$$;

do $$
declare
  t text;
begin
  for t in select c.table_name from information_schema.columns c
            join pg_class k on k.relname = c.table_name and k.relnamespace = 'public'::regnamespace and k.relkind = 'r'
           where c.table_schema = 'public' and c.column_name = 'org_id'
             and c.table_name not in ('org_members', 'org_subscriptions')
  loop
    execute format('create policy org_active_insert on public.%I as restrictive for insert to authenticated
                      with check ((select public.org_active()))', t);
    execute format('create policy org_active_delete on public.%I as restrictive for delete to authenticated
                      using ((select public.org_active()))', t);
    if t not in ('time_entries', 'jobs') then
      execute format('create policy org_active_update on public.%I as restrictive for update to authenticated
                        using ((select public.org_active()))', t);
    end if;
  end loop;
end $$;

-- ───────────────────────── Service-role writers (billing function, webhook) ─────────────────────────

create function public.set_billing_customer(p_org uuid, p_customer text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_current text;
begin
  update public.org_subscriptions set stripe_customer_id = p_customer, updated_at = now()
   where org_id = p_org and stripe_customer_id is null;
  select stripe_customer_id into v_current from public.org_subscriptions where org_id = p_org;
  if v_current is null then raise exception 'no subscription row for organization %', p_org; end if;
  return v_current;  -- a customer set earlier wins
end $$;

-- From customer.subscription.* events. A comped org stays comped (its status is ours, not Stripe's).
create function public.set_org_subscription(p_customer text, p_subscription text, p_status text,
                                            p_trial_end timestamptz, p_period_end timestamptz)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.org_subscriptions
     set stripe_subscription_id = p_subscription, status = p_status,
         trial_ends_at = coalesce(p_trial_end, trial_ends_at), current_period_end = p_period_end,
         updated_at = now()
   where stripe_customer_id = p_customer and status <> 'comped';
  return found;
end $$;

revoke execute on function public.org_subscription_trial() from public, anon, authenticated;
revoke execute on function public.org_active() from public, anon;
grant  execute on function public.org_active() to authenticated, cleanops_definer, service_role;
revoke execute on function public.set_billing_customer(uuid, text),
  public.set_org_subscription(text, text, text, timestamptz, timestamptz)
  from public, anon, authenticated, cleanops_definer;
grant  execute on function public.set_billing_customer(uuid, text),
  public.set_org_subscription(text, text, text, timestamptz, timestamptz) to service_role;
