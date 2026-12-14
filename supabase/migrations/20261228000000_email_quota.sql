-- Email quota: stay inside Resend's free plan (100 emails a day, 3,000 a month; the day resets at midnight UTC).
-- Caps leave a margin for manual tests: 90 a day, 2,900 a calendar month (UTC). An email counts once it is sent
-- or being sent. Over the cap, emails stay queued and go out when the quota frees up (still within 2 days).
-- After upgrading the Resend plan, raise the caps in a new migration.

create index email_log_sent_idx on public.email_log (sent_at) where status = 'sent';

create function public.email_quota_left() returns integer
language sql stable security definer set search_path = public as $$
  select greatest(0, least(
    90   - (select count(*) from public.email_log
             where (status = 'sent' and sent_at >= date_trunc('day', now(), 'UTC'))
                or (status = 'sending' and claimed_at >= date_trunc('day', now(), 'UTC'))),
    2900 - (select count(*) from public.email_log
             where (status = 'sent' and sent_at >= date_trunc('month', now(), 'UTC'))
                or (status = 'sending' and claimed_at >= date_trunc('month', now(), 'UTC')))))::integer
$$;

create or replace function public.email_due() returns boolean
language sql stable security definer set search_path = public as $$
  select public.email_quota_left() > 0 and exists (
    select 1 from public.email_log
     where created_at > now() - interval '2 days'
       and (status = 'queued'
            or (status in ('sending', 'failed') and attempts < 3 and claimed_at < now() - interval '10 minutes')))
$$;

create or replace function public.claim_emails(p_max integer default 20) returns setof public.email_log
language plpgsql security definer set search_path = public as $$
declare
  v_max integer;
begin
  -- one claimer at a time, so two runs can't both spend the last of the quota
  perform pg_advisory_xact_lock(hashtext('claim_emails'));
  v_max := least(greatest(p_max, 1), 100, public.email_quota_left());
  return query
  update public.email_log e set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
   where e.id in (
     select id from public.email_log
      where created_at > now() - interval '2 days'
        and (status = 'queued'
             or (status in ('sending', 'failed') and attempts < 3 and claimed_at < now() - interval '10 minutes'))
      order by created_at
      limit v_max
      for update skip locked)
  returning e.*;
end $$;

revoke execute on function public.email_quota_left() from public, anon, authenticated;
grant execute on function public.email_quota_left() to service_role;
