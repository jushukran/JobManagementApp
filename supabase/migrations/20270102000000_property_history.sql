-- Previous visits: what a cleaner learns about a property before packing.
--
--  * properties.onsite_supplies: a short free-text list of what is already there ("vacuum in hall closet").
--    Structured field, not mined from notes: notes are per visit and go stale. Written only through
--    set_property_supplies (owner, or a cleaner with any job at the property); readable like the property.
--  * property_history(p_property_id, p_limit): the last completed visits with who, when, notes, problem reports,
--    unticked checklist items, photo count and labour minutes. Average time skips visits with an auto-closed
--    (estimated) entry; open entries never count. Owner-added entries count as time but their note is the
--    owner's reason, so it is left out. Photos are a count only: the storage policy follows job access, so a
--    cleaner could not open photos of visits they were not on.
--  * Access: owner, or a cleaner assigned to any job at the property. Both run as cleanops_definer, so a property
--    in another org is simply not found.

alter table public.properties
  add column onsite_supplies            text check (char_length(onsite_supplies) <= 500),
  add column onsite_supplies_updated_at timestamptz;

create function public.can_see_property_history(p_property_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.properties where id = p_property_id)
     and (public.is_owner()
          or (public.my_role() = 'cleaner' and exists (
                select 1 from public.jobs j join public.job_assignments a on a.job_id = j.id
                 where j.property_id = p_property_id and a.cleaner_id = auth.uid())))
$$;

create function public.set_property_supplies(p_property_id uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_see_property_history(p_property_id) then
    raise exception 'not your property';
  end if;
  if char_length(trim(p_text)) > 500 then raise exception 'keep the supplies list under 500 characters'; end if;
  update public.properties
     set onsite_supplies = nullif(trim(p_text), ''), onsite_supplies_updated_at = now()
   where id = p_property_id;
end $$;

create function public.property_history(p_property_id uuid, p_limit integer default 10) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_out jsonb;
begin
  if auth.uid() is null or not public.can_see_property_history(p_property_id) then
    raise exception 'not your property';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then raise exception 'choose 1 to 50 visits'; end if;

  with v as (
    select j.* from public.jobs j
     where j.property_id = p_property_id and j.status = 'completed'
     order by coalesce(j.completed_at, j.scheduled_end) desc
     limit p_limit
  ), t as (
    select v.id as job_id,
           coalesce(sum(round(extract(epoch from (e.check_out_at - e.check_in_at)) / 60))
                      filter (where e.check_out_at is not null), 0)::bigint as minutes,
           count(*) filter (where e.check_out_at is not null) as closed,
           bool_or(e.auto_closed_at is not null) as estimated
      from v left join public.time_entries e on e.job_id = v.id
     group by v.id
  )
  select jsonb_build_object(
    'property', (select jsonb_build_object('id', p.id, 'label', p.label, 'address', p.address,
                                           'onsite_supplies', p.onsite_supplies,
                                           'onsite_supplies_updated_at', p.onsite_supplies_updated_at,
                                           'client_vacuum', p.client_vacuum, 'client_mop', p.client_mop)
                   from public.properties p where p.id = p_property_id),
    'avg_minutes', (select round(avg(t.minutes))::bigint from t where t.closed > 0 and not coalesce(t.estimated, false)),
    'timed_visits', (select count(*) from t where t.closed > 0 and not coalesce(t.estimated, false)),
    'estimated_visits', (select count(*) from t where coalesce(t.estimated, false)),
    'visits', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'job_id', v.id, 'title', v.title, 'scheduled_start', v.scheduled_start, 'completed_at', v.completed_at,
               'minutes', case when t.closed > 0 then t.minutes end, 'estimated', coalesce(t.estimated, false),
               'job_notes', v.notes, 'client_note', v.client_note,
               'cleaners', (
                 select coalesce(jsonb_agg(distinct coalesce(pr.full_name, 'Former cleaner')), '[]'::jsonb)
                   from public.profiles pr
                  where pr.id in (select e.cleaner_id from public.time_entries e where e.job_id = v.id
                                  union select a.cleaner_id from public.job_assignments a where a.job_id = v.id)),
               'notes', (
                 select coalesce(jsonb_agg(jsonb_build_object('at', n.at, 'kind', n.kind, 'text', n.txt,
                                                              'by', coalesce(pr.full_name, 'Former cleaner'))
                                           order by n.at), '[]'::jsonb)
                   from (select e.cleaner_id, e.check_in_at as at, 'check_in' as kind, e.check_in_note as txt
                           from public.time_entries e
                          where e.job_id = v.id and e.added_at is null and nullif(trim(e.check_in_note), '') is not null
                         union all
                         select e.cleaner_id, e.check_out_at, 'check_out', e.check_out_note
                           from public.time_entries e
                          where e.job_id = v.id and nullif(trim(e.check_out_note), '') is not null) n
                   left join public.profiles pr on pr.id = n.cleaner_id),
               'issues', (
                 select coalesce(jsonb_agg(jsonb_build_object('kind', i.kind, 'note', i.note,
                                                              'resolved', i.resolved_at is not null)
                                           order by i.created_at), '[]'::jsonb)
                   from public.job_issues i where i.job_id = v.id),
               'checklist_total', (select count(*) from public.job_checklist_items c where c.job_id = v.id),
               'checklist_skipped', (
                 select coalesce(jsonb_agg(c.label order by c.position), '[]'::jsonb)
                   from public.job_checklist_items c where c.job_id = v.id and not c.done),
               'photo_count', (select count(*) from public.job_photos ph where ph.job_id = v.id))
               order by coalesce(v.completed_at, v.scheduled_end) desc), '[]'::jsonb)
        from v join t on t.job_id = v.id))
    into v_out;
  return v_out;
end $$;

alter function public.can_see_property_history(uuid) owner to cleanops_definer;
alter function public.set_property_supplies(uuid, text) owner to cleanops_definer;
alter function public.property_history(uuid, integer) owner to cleanops_definer;
revoke execute on function public.can_see_property_history(uuid), public.set_property_supplies(uuid, text),
  public.property_history(uuid, integer) from public, anon;
grant execute on function public.can_see_property_history(uuid), public.set_property_supplies(uuid, text),
  public.property_history(uuid, integer) to authenticated;

notify pgrst, 'reload schema';
