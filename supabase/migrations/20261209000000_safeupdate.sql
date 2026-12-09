-- Supabase loads pg_safeupdate for API requests: an UPDATE or DELETE without a WHERE clause is
-- rejected, even inside security-definer functions. next_number updated the singleton settings row
-- without one, so sending invoices/quotes and creating pay statements failed on the live project.
-- Every UPDATE/DELETE must carry a WHERE (supabase/tests/05_safeupdate_test.sql enforces it).

create or replace function public.next_number(p_series text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  perform 1 from public.business_settings where id for update;
  case p_series
    when 'invoice' then update public.business_settings set next_invoice_no = next_invoice_no + 1 where id returning next_invoice_no - 1 into v_n;
    when 'quote'   then update public.business_settings set next_quote_no   = next_quote_no + 1   where id returning next_quote_no - 1   into v_n;
    when 'pay'     then update public.business_settings set next_pay_no     = next_pay_no + 1     where id returning next_pay_no - 1     into v_n;
    else raise exception 'unknown number series %', p_series;
  end case;
  return case p_series when 'invoice' then 'INV-' when 'quote' then 'Q-' else 'PAY-' end || lpad(v_n::text, 4, '0');
end $$;
