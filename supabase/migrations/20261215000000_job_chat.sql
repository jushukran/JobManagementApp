-- Job chat: short messages between a job's client and its assigned cleaners during a visit.
-- SELECT-only RLS; posting goes through send_job_message. Names come from job_chat(), which never
-- exposes a client's email or phone to cleaners (they still only get cleaner_clients()).

create table public.job_messages (
  id          uuid primary key default gen_random_uuid(),
  job_id      uuid not null references public.jobs (id) on delete cascade,
  sender_id   uuid references public.profiles (id) on delete set null,
  body        text not null check (char_length(body) between 1 and 500),
  created_at  timestamptz not null default now()
);
create index on public.job_messages (job_id, created_at);
create index on public.job_messages (created_at);

alter table public.job_messages enable row level security;
create policy participant_read on public.job_messages
  for select to authenticated
  using (public.can_view_job(job_id));

-- Open from the first check-in until 2 hours after the job completes; closed once cancelled.
create function public.job_chat_open(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.time_entries te where te.job_id = j.id)
     and j.status <> 'cancelled'
     and (j.status <> 'completed' or coalesce(j.completed_at, now()) > now() - interval '2 hours')
    from public.jobs j
   where j.id = p_job_id
$$;

create function public.send_job_message(p_job uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_body text := trim(coalesce(p_body, ''));
  v_id uuid;
begin
  if not public.can_view_job(p_job) then
    raise exception 'not your job';
  end if;
  if v_body = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty');
  end if;
  if char_length(v_body) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'too_long');
  end if;
  if not public.is_owner() and not coalesce(public.job_chat_open(p_job), false) then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  insert into public.job_messages (job_id, sender_id, body)
  values (p_job, auth.uid(), v_body)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Messages with display names only: the client's first name, a cleaner's name (or "Teammate"),
-- "Office" for the owner.
create function public.job_chat(p_job uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'open', coalesce(public.job_chat_open(p_job), false),
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id,
               'mine', coalesce(m.sender_id = auth.uid(), false),
               'from', case when pr.role = 'owner' then 'owner'
                            when pr.role = 'cleaner' then 'cleaner'
                            when pr.role = 'client' then 'client' end,
               'name', case when pr.role = 'owner' then 'Office'
                            when pr.role = 'client' then coalesce(
                              nullif(split_part(trim((select c.name from public.clients c where c.profile_id = pr.id)), ' ', 1), ''),
                              'Client')
                            else coalesce(nullif(trim(pr.full_name), ''), 'Teammate') end,
               'body', m.body,
               'created_at', m.created_at) order by m.created_at, m.id)
        from public.job_messages m
        left join public.profiles pr on pr.id = m.sender_id
       where m.job_id = p_job), '[]'::jsonb))
   where public.can_view_job(p_job)
$$;

-- Retention: messages older than 90 days. Service-role only; scheduled below when pg_cron exists.
create function public.purge_old_job_messages() returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  delete from public.job_messages where created_at < now() - interval '90 days';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('purge-old-job-messages', '17 3 * * *', 'select public.purge_old_job_messages()');
  end if;
end $$;

-- ───────────────────────── Grants ─────────────────────────

revoke execute on function public.job_chat_open(uuid), public.purge_old_job_messages() from public, anon, authenticated;
revoke execute on function public.send_job_message(uuid, text), public.job_chat(uuid) from public, anon;
grant  execute on function public.send_job_message(uuid, text), public.job_chat(uuid) to authenticated;
