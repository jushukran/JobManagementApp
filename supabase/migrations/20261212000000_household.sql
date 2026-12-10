-- Household: pets and children at a property, asked when booking, shown to the cleaner, plus each cleaner's
-- comfort with dogs and cats (owner-set) so assigning can warn.
--  * Same household fields on properties and booking_requests (null = not asked yet). When a property is
--    created from a request (property_id set), answers the property doesn't have yet are copied over.
--  * Clients write household answers only through RPCs (their own property / their own open request).
--  * guard_profile_role becomes an allowlist: non-owners may change only full_name and phone, so new profile
--    columns (like the pet preferences) are never self-editable by accident.

create type public.pet_presence as enum ('contained', 'loose', 'outside', 'away');
create type public.children_presence as enum ('no', 'sometimes', 'yes');

alter table public.properties
  add column dogs            smallint check (dogs between 0 and 20),
  add column cats            smallint check (cats between 0 and 20),
  add column other_pets      text,
  add column pets_during     public.pet_presence,
  add column pets_notes      text,
  add column children_home   public.children_presence,
  add column children_notes  text;

alter table public.booking_requests
  add column dogs            smallint check (dogs between 0 and 20),
  add column cats            smallint check (cats between 0 and 20),
  add column other_pets      text,
  add column pets_during     public.pet_presence,
  add column pets_notes      text,
  add column children_home   public.children_presence,
  add column children_notes  text;

alter table public.profiles
  add column ok_with_dogs boolean not null default true,
  add column ok_with_cats boolean not null default true;

-- ───────────────────────── Profile self-edits: allowlist ─────────────────────────

create or replace function public.guard_profile_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and not public.is_owner() then
    raise exception 'only the owner can change roles';
  end if;
  if new.id = auth.uid() and old.role = 'owner' and new.role <> 'owner' then
    raise exception 'the owner cannot demote themselves';
  end if;
  -- delete_my_account sets cleanops.self_delete for its own transaction only; clients can't set GUCs.
  if not public.is_owner() and coalesce(current_setting('cleanops.self_delete', true), '') <> 'on'
     and (to_jsonb(new) - 'full_name' - 'phone') is distinct from (to_jsonb(old) - 'full_name' - 'phone') then
    raise exception 'only the owner can change that';
  end if;
  return new;
end $$;

-- ───────────────────────── Client answers ─────────────────────────

create function public.set_property_household(
  p_property_id     uuid,
  p_dogs            smallint,
  p_cats            smallint,
  p_other_pets      text,
  p_pets_during     public.pet_presence,
  p_pets_notes      text,
  p_children_home   public.children_presence,
  p_children_notes  text
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_owner()
          or (public.my_role() = 'client'
              and exists (select 1 from public.properties
                           where id = p_property_id and client_id = public.my_client_id()))) then
    raise exception 'not your property';
  end if;
  update public.properties set
    dogs = p_dogs, cats = p_cats, other_pets = nullif(trim(p_other_pets), ''),
    pets_during = p_pets_during, pets_notes = nullif(trim(p_pets_notes), ''),
    children_home = p_children_home, children_notes = nullif(trim(p_children_notes), '')
  where id = p_property_id;
end $$;

create function public.set_request_household(
  p_request_id      uuid,
  p_dogs            smallint,
  p_cats            smallint,
  p_other_pets      text,
  p_pets_during     public.pet_presence,
  p_pets_notes      text,
  p_children_home   public.children_presence,
  p_children_notes  text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_req public.booking_requests;
begin
  select * into v_req from public.booking_requests where id = p_request_id;
  if v_req.id is null or not (public.is_owner() or v_req.requester_id = auth.uid()) then
    raise exception 'not your request';
  end if;
  if v_req.status <> 'new' and not public.is_owner() then
    raise exception 'this request has already been answered';
  end if;
  update public.booking_requests set
    dogs = p_dogs, cats = p_cats, other_pets = nullif(trim(p_other_pets), ''),
    pets_during = p_pets_during, pets_notes = nullif(trim(p_pets_notes), ''),
    children_home = p_children_home, children_notes = nullif(trim(p_children_notes), '')
  where id = p_request_id;
end $$;

-- When a request gets its property, carry over answers the property doesn't have yet.
create function public.copy_request_household() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.properties p set
    dogs           = coalesce(p.dogs, new.dogs),
    cats           = coalesce(p.cats, new.cats),
    other_pets     = coalesce(p.other_pets, new.other_pets),
    pets_during    = coalesce(p.pets_during, new.pets_during),
    pets_notes     = coalesce(p.pets_notes, new.pets_notes),
    children_home  = coalesce(p.children_home, new.children_home),
    children_notes = coalesce(p.children_notes, new.children_notes)
  where p.id = new.property_id;
  return new;
end $$;

create trigger booking_requests_copy_household
  after update of property_id on public.booking_requests
  for each row
  when (old.property_id is null and new.property_id is not null)
  execute function public.copy_request_household();

revoke execute on function public.copy_request_household() from public, anon, authenticated;
revoke execute on function
  public.set_property_household(uuid, smallint, smallint, text, public.pet_presence, text, public.children_presence, text),
  public.set_request_household(uuid, smallint, smallint, text, public.pet_presence, text, public.children_presence, text)
  from public, anon;
grant execute on function
  public.set_property_household(uuid, smallint, smallint, text, public.pet_presence, text, public.children_presence, text),
  public.set_request_household(uuid, smallint, smallint, text, public.pet_presence, text, public.children_presence, text)
  to authenticated;
