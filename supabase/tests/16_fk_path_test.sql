-- One FK path per relationship (20261220000000_single_fk_path): PostgREST embeds need exactly one FK between a
-- child column and its parent. Runs after 15 and reuses the earlier fixture; data changes are rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

create function pg_temp.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
declare
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    v_msg := sqlerrm;
  end;
  if v_msg is null then raise exception 'FAIL: % (no error raised)', p_what; end if;
  raise notice 'ok   % (%)', p_what, v_msg;
end $$;

set client_min_messages = notice;

-- ───────────────────────── Catalog ─────────────────────────

select pg_temp.check(not exists (
  with fk as (
    select c.oid, c.conrelid, c.confrelid,
           array(select k from unnest(c.conkey) k
                  where k <> (select attnum from pg_attribute where attrelid = c.conrelid and attname = 'org_id')) as cols
      from pg_constraint c
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace)
  select 1 from fk a join fk b on b.conrelid = a.conrelid and b.confrelid = a.confrelid and b.oid <> a.oid
                              and b.cols && a.cols),
  'no two FKs between the same tables share a column (one embed path)');

select pg_temp.check((select count(*) from pg_constraint
                       where contype = 'f' and connamespace = 'public'::regnamespace and cardinality(conkey) = 1
                         and confrelid not in ('public.profiles'::regclass, 'public.organizations'::regclass)
                         and conrelid not in ('public.profiles'::regclass, 'public.org_members'::regclass)) = 0,
  'no single-column FK left between tenant tables');

select pg_temp.check((select count(*) from pg_constraint
                       where contype = 'f' and connamespace = 'public'::regnamespace and cardinality(conkey) = 2
                         and confrelid not in ('public.org_members'::regclass)) = 30,
  '30 tenant FKs are (org_id, col) (29 + org_invites → clients)');

select pg_temp.check((select count(*) from pg_constraint
                       where contype = 'f' and connamespace = 'public'::regnamespace
                         and confrelid = 'public.org_members'::regclass) = 17,
  'profile FKs keep their 17 org_members twins');

select pg_temp.check((select confrelid = 'public.jobs'::regclass and cardinality(conkey) = 2
                        from pg_constraint where conname = 'booking_requests_job_id_fkey'),
  'hinted name booking_requests_job_id_fkey now names the (org_id, job_id) FK');

select pg_temp.check((select confdeltype = 'r' from pg_constraint where conname = 'time_entries_job_id_fkey'),
  'time_entries → jobs stays ON DELETE RESTRICT');
select pg_temp.check((select confdeltype = 'r' and cardinality(conkey) = 2 from pg_constraint where conname = 'jobs_property_id_fkey'),
  'jobs → properties is ON DELETE RESTRICT (20270101000000: deleting a property never takes its jobs)');
select pg_temp.check((select confdeltype = 'n'
                             and confdelsetcols = array[(select attnum from pg_attribute
                                                          where attrelid = 'public.jobs'::regclass
                                                            and attname = 'recurrence_id')]::int2[]
                        from pg_constraint where conname = 'jobs_recurrence_id_fkey'),
  'jobs → recurrences SET NULL clears recurrence_id only');

-- ───────────────────────── Behaviour (rolled back) ─────────────────────────

begin;

select pg_temp.check(exists (select 1 from public.jobs where recurrence_id is not null), 'fixture has a recurring job');
create temp table t_rec as
  select j.id as job_id, j.org_id, j.recurrence_id from public.jobs j where j.recurrence_id is not null limit 1;
delete from public.recurrences where id = (select recurrence_id from t_rec);
select pg_temp.check((select j.recurrence_id is null and j.org_id = t.org_id from public.jobs j, t_rec t where j.id = t.job_id),
  'deleting a recurrence nulls the job''s recurrence_id and keeps its org_id');

select pg_temp.expect_error(
  format('delete from public.jobs where id = %L', (select job_id from public.time_entries limit 1)),
  'deleting a job with recorded time still fails');

create temp table t_casc as
  select j.id from public.jobs j
   where exists (select 1 from public.job_assignments a where a.job_id = j.id)
     and not exists (select 1 from public.time_entries e where e.job_id = j.id)
     and not exists (select 1 from public.line_items l where l.job_id = j.id)
   limit 1;
select pg_temp.check((select count(*) from t_casc) = 1, 'fixture has an assigned job without time');
delete from public.jobs where id = (select id from t_casc);
select pg_temp.check(not exists (select 1 from public.job_assignments where job_id = (select id from t_casc)),
  'deleting a job still cascades to its assignments');

select pg_temp.expect_error(
  format('update public.job_assignments set job_id = %L where job_id = %L',
         (select id from public.jobs where org_id <> (select org_id from public.jobs where id = (select job_id from public.job_assignments limit 1)) limit 1),
         (select job_id from public.job_assignments limit 1)),
  'an assignment still can''t point at another org''s job');

rollback;
\echo 'ALL FK PATH CHECKS PASSED'
