-- Phase 1: users & roles, clients & properties, jobs, recurring schedules, checklists.
-- Single-tenant: one Supabase project per business.

create extension if not exists pgcrypto;

-- ───────────────────────── Roles & profiles ─────────────────────────

create type public.user_role as enum ('owner', 'cleaner', 'client', 'pending');

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  full_name   text,
  phone       text,
  role        public.user_role not null default 'pending',
  hourly_rate numeric(8, 2),
  created_at  timestamptz not null default now()
);

-- security definer so RLS policies can read the caller's role without recursing into profiles' own RLS.
create function public.my_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'owner' from public.profiles where id = auth.uid()), false)
$$;

-- ───────────────────────── Clients & properties ─────────────────────────

create table public.clients (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  email       text,
  phone       text,
  notes       text,
  profile_id  uuid unique references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index clients_email_key on public.clients (lower(email)) where email is not null;

create table public.properties (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients (id) on delete cascade,
  label         text not null default 'Home',
  address       text not null,
  latitude      double precision,
  longitude     double precision,
  geofence_m    integer not null default 150 check (geofence_m between 25 and 2000),
  access_notes  text,
  created_at    timestamptz not null default now()
);
create index on public.properties (client_id);

-- ───────────────────────── Checklist templates ─────────────────────────

create table public.checklist_templates (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

create table public.checklist_template_items (
  id           uuid primary key default gen_random_uuid(),
  template_id  uuid not null references public.checklist_templates (id) on delete cascade,
  position     integer not null,
  label        text not null,
  unique (template_id, position)
);

-- ───────────────────────── Recurring schedules ─────────────────────────

create type public.recurrence_freq as enum ('weekly', 'biweekly', 'monthly');

create table public.recurrences (
  id                     uuid primary key default gen_random_uuid(),
  property_id            uuid not null references public.properties (id) on delete cascade,
  title                  text not null,
  freq                   public.recurrence_freq not null,
  -- 0 = Sunday … 6 = Saturday (Postgres extract(dow)); used by weekly/biweekly
  weekday                smallint check (weekday between 0 and 6),
  -- capped at 28 so every month has the day
  day_of_month           smallint check (day_of_month between 1 and 28),
  start_date             date not null,
  end_date               date,
  start_time             time not null,
  duration_min           integer not null default 120 check (duration_min > 0),
  checklist_template_id  uuid references public.checklist_templates (id) on delete set null,
  default_cleaner_id     uuid references public.profiles (id) on delete set null,
  active                 boolean not null default true,
  created_at             timestamptz not null default now(),
  check (
    (freq in ('weekly', 'biweekly') and weekday is not null)
    or (freq = 'monthly' and day_of_month is not null)
  )
);

-- ───────────────────────── Jobs ─────────────────────────

create type public.job_status as enum ('scheduled', 'in_progress', 'completed', 'cancelled');

create table public.jobs (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties (id) on delete cascade,
  title            text not null,
  scheduled_start  timestamptz not null,
  scheduled_end    timestamptz not null,
  status           public.job_status not null default 'scheduled',
  notes            text,
  recurrence_id    uuid references public.recurrences (id) on delete set null,
  occurrence_date  date,
  started_at       timestamptz,
  completed_at     timestamptz,
  created_at       timestamptz not null default now(),
  check (scheduled_end > scheduled_start)
);
create index on public.jobs (scheduled_start);
create index on public.jobs (property_id);
-- one generated job per recurrence per day, so regeneration is idempotent
create unique index jobs_recurrence_occurrence_key on public.jobs (recurrence_id, occurrence_date)
  where recurrence_id is not null;

create table public.job_assignments (
  job_id      uuid not null references public.jobs (id) on delete cascade,
  cleaner_id  uuid not null references public.profiles (id) on delete cascade,
  primary key (job_id, cleaner_id)
);
create index on public.job_assignments (cleaner_id);

create table public.job_checklist_items (
  id        uuid primary key default gen_random_uuid(),
  job_id    uuid not null references public.jobs (id) on delete cascade,
  position  integer not null,
  label     text not null,
  done      boolean not null default false,
  done_by   uuid references public.profiles (id) on delete set null,
  done_at   timestamptz
);
create index on public.job_checklist_items (job_id);

-- ───────────────────────── Visibility helpers ─────────────────────────

create function public.is_assigned(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.job_assignments
    where job_id = p_job_id and cleaner_id = auth.uid()
  )
$$;

create function public.my_client_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.clients where profile_id = auth.uid()
$$;

create function public.cleaner_can_see_property(p_property_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.jobs j
    join public.job_assignments a on a.job_id = j.id
    where j.property_id = p_property_id and a.cleaner_id = auth.uid()
  )
$$;

-- ───────────────────────── Signup → profile ─────────────────────────

-- Roles are never self-selected. A signup whose email matches a client record becomes that
-- client; the very first signup becomes the owner; everyone else waits as 'pending' until
-- the owner assigns a role.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_client_id uuid;
  v_role public.user_role := 'pending';
begin
  select id into v_client_id from public.clients
   where lower(email) = lower(new.email) and profile_id is null
   limit 1;

  if v_client_id is not null then
    v_role := 'client';
  elsif not exists (select 1 from public.profiles where role = 'owner') then
    v_role := 'owner';
  end if;

  insert into public.profiles (id, email, full_name, role)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', v_role);

  if v_client_id is not null then
    update public.clients set profile_id = new.id where id = v_client_id;
  end if;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.guard_profile_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and not public.is_owner() then
    raise exception 'only the owner can change roles';
  end if;
  if new.id = auth.uid() and old.role = 'owner' and new.role <> 'owner' then
    raise exception 'the owner cannot demote themselves';
  end if;
  return new;
end $$;

create trigger profiles_guard_role
  before update on public.profiles
  for each row execute function public.guard_profile_role();

-- ───────────────────────── Cleaner actions (RPC) ─────────────────────────
-- Cleaners get no direct UPDATE on jobs/checklists; these functions limit them to the
-- fields they are allowed to touch on jobs they are assigned to.

create function public.set_job_status(p_job_id uuid, p_status public.job_status)
returns public.jobs
language plpgsql security definer set search_path = public as $$
declare
  v_job public.jobs;
begin
  if not (public.is_owner() or public.is_assigned(p_job_id)) then
    raise exception 'not assigned to this job';
  end if;
  if p_status = 'cancelled' and not public.is_owner() then
    raise exception 'only the owner can cancel jobs';
  end if;

  update public.jobs set
    status       = p_status,
    started_at   = case when p_status = 'in_progress' then coalesce(started_at, now()) else started_at end,
    completed_at = case when p_status = 'completed' then now() else null end
  where id = p_job_id
  returning * into v_job;

  if v_job.id is null then
    raise exception 'job not found';
  end if;
  return v_job;
end $$;

create function public.set_checklist_item(p_item_id uuid, p_done boolean)
returns public.job_checklist_items
language plpgsql security definer set search_path = public as $$
declare
  v_item public.job_checklist_items;
begin
  select * into v_item from public.job_checklist_items where id = p_item_id;
  if v_item.id is null then
    raise exception 'checklist item not found';
  end if;
  if not (public.is_owner() or public.is_assigned(v_item.job_id)) then
    raise exception 'not assigned to this job';
  end if;

  update public.job_checklist_items set
    done    = p_done,
    done_by = case when p_done then auth.uid() else null end,
    done_at = case when p_done then now() else null end
  where id = p_item_id
  returning * into v_item;
  return v_item;
end $$;

-- ───────────────────────── Owner actions (RPC) ─────────────────────────

create function public.apply_checklist_template(p_job_id uuid, p_template_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_offset integer;
  v_count integer;
begin
  if not public.is_owner() then
    raise exception 'owner only';
  end if;
  select coalesce(max(position), 0) into v_offset from public.job_checklist_items where job_id = p_job_id;
  insert into public.job_checklist_items (job_id, position, label)
  select p_job_id, v_offset + position, label
    from public.checklist_template_items where template_id = p_template_id;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- One-off job with its cleaners and checklist, created atomically.
create function public.create_job(
  p_property_id  uuid,
  p_title        text,
  p_start        timestamptz,
  p_end          timestamptz,
  p_notes        text default null,
  p_cleaner_ids  uuid[] default '{}',
  p_template_id  uuid default null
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

  insert into public.jobs (property_id, title, scheduled_start, scheduled_end, notes)
  values (p_property_id, p_title, p_start, p_end, nullif(trim(p_notes), ''))
  returning id into v_job_id;

  insert into public.job_assignments (job_id, cleaner_id)
  select v_job_id, c from unnest(p_cleaner_ids) c;

  if p_template_id is not null then
    perform public.apply_checklist_template(v_job_id, p_template_id);
  end if;
  return v_job_id;
end $$;

-- Materialises jobs for every active recurrence from today through p_until (inclusive).
-- Safe to re-run: existing occurrences are skipped via jobs_recurrence_occurrence_key.
create function public.generate_recurring_jobs(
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
    insert into public.jobs (property_id, title, scheduled_start, scheduled_end, recurrence_id, occurrence_date)
    select property_id,
           title,
           (occ + start_time) at time zone p_timezone,
           (occ + start_time) at time zone p_timezone + make_interval(mins => duration_min),
           id,
           occ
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

-- ───────────────────────── Row-level security ─────────────────────────

alter table public.profiles                 enable row level security;
alter table public.clients                  enable row level security;
alter table public.properties               enable row level security;
alter table public.checklist_templates      enable row level security;
alter table public.checklist_template_items enable row level security;
alter table public.recurrences              enable row level security;
alter table public.jobs                     enable row level security;
alter table public.job_assignments          enable row level security;
alter table public.job_checklist_items      enable row level security;

-- Owner: full access everywhere.
create policy owner_all on public.profiles                 for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.clients                  for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.properties               for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.checklist_templates      for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.checklist_template_items for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.recurrences              for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.jobs                     for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.job_assignments          for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.job_checklist_items      for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- Everyone: read and edit their own profile (role changes blocked by trigger).
create policy self_read   on public.profiles for select to authenticated using (id = auth.uid());
create policy self_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Cleaners: read jobs they are assigned to, and what those jobs need.
create policy cleaner_read on public.jobs
  for select to authenticated using (public.my_role() = 'cleaner' and public.is_assigned(id));
create policy cleaner_read on public.job_assignments
  for select to authenticated using (public.my_role() = 'cleaner' and cleaner_id = auth.uid());
create policy cleaner_read on public.job_checklist_items
  for select to authenticated using (public.my_role() = 'cleaner' and public.is_assigned(job_id));
create policy cleaner_read on public.properties
  for select to authenticated using (public.my_role() = 'cleaner' and public.cleaner_can_see_property(id));
create policy cleaner_read on public.clients
  for select to authenticated using (
    public.my_role() = 'cleaner'
    and exists (select 1 from public.properties p where p.client_id = clients.id
                and public.cleaner_can_see_property(p.id))
  );

-- Clients: read their own record, properties, jobs and checklists.
create policy client_read on public.clients
  for select to authenticated using (public.my_role() = 'client' and profile_id = auth.uid());
create policy client_read on public.properties
  for select to authenticated using (public.my_role() = 'client' and client_id = public.my_client_id());
create policy client_read on public.jobs
  for select to authenticated using (
    public.my_role() = 'client'
    and exists (select 1 from public.properties p where p.id = jobs.property_id
                and p.client_id = public.my_client_id())
  );
create policy client_read on public.job_checklist_items
  for select to authenticated using (
    public.my_role() = 'client'
    and exists (select 1 from public.jobs j join public.properties p on p.id = j.property_id
                where j.id = job_checklist_items.job_id and p.client_id = public.my_client_id())
  );

-- Postgres grants EXECUTE to PUBLIC by default and Supabase also grants it to anon, so both
-- must be revoked; only signed-in users may call these, and trigger functions not at all.
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
revoke execute on function public.handle_new_user()    from authenticated;
revoke execute on function public.guard_profile_role() from authenticated;
