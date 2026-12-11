-- One FK path per relationship (fixes phase 1).
--
-- 20261217000000_tenancy gave every single-column FK between tenant tables an (org_id, col) twin. PostgREST then
-- sees two relationships between e.g. jobs and properties and refuses every embed between them ("more than one
-- relationship was found"). Here each original is dropped and its twin takes over the original's NAME (so the app's
-- `!<table>_<col>_fkey` hints keep working) and its ON DELETE action. SET NULL names the column, so org_id is
-- never nulled. FKs to profiles keep their twin on org_members: different target table, no ambiguity.

do $$
declare
  r record;
  v_action text;
begin
  for r in
    select o.conrelid::regclass::text as child, o.conname as orig, t.conname as twin, a.attname as col,
           o.confrelid::regclass::text as parent, o.confdeltype
      from pg_constraint o
      join pg_constraint t on t.conrelid = o.conrelid and t.confrelid = o.confrelid and t.contype = 'f'
                          and cardinality(t.conkey) = 2 and t.conkey[2] = o.conkey[1]
      join pg_attribute a on a.attrelid = o.conrelid and a.attnum = o.conkey[1]
     where o.contype = 'f' and o.connamespace = 'public'::regnamespace and cardinality(o.conkey) = 1
  loop
    v_action := case r.confdeltype
                  when 'c' then 'cascade'
                  when 'n' then format('set null (%I)', r.col)
                  when 'r' then 'restrict'
                  when 'a' then 'no action'
                  else null end;
    if v_action is null then
      raise exception 'unexpected on-delete action % on %', r.confdeltype, r.orig;
    end if;
    execute format('alter table %s drop constraint %I, drop constraint %I', r.child, r.orig, r.twin);
    execute format('alter table %s add constraint %I foreign key (org_id, %I) references %s (org_id, id) on delete %s',
                   r.child, r.orig, r.col, r.parent, v_action);
  end loop;
end $$;
