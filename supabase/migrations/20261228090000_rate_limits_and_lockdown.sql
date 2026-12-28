-- Review, then run once in the Supabase SQL Editor. Safe to run again.

-- 1. Rate limiting for the public forms and checkout.
create table if not exists rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  hits int not null default 1
);

create or replace function hit_rate_limit(p_key text, p_max int, p_window_seconds int)
returns boolean
language plpgsql
as $$
declare
  total int;
begin
  delete from rate_limits where window_start < now() - interval '1 day';
  insert into rate_limits as r (key) values (p_key)
  on conflict (key) do update set
    hits = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.hits + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning r.hits into total;
  return total <= p_max;
end;
$$;

-- 2. Only the server (service role) may read or change any table.
alter table subscribers enable row level security;
alter table inquiries enable row level security;
alter table order_email_settings enable row level security;
alter table order_email_notifications enable row level security;
alter table rate_limits enable row level security;

revoke all on subscribers, inquiries, order_email_settings, order_email_notifications, rate_limits from anon, authenticated;
revoke all on function claim_order_email(text, text, jsonb) from public, anon, authenticated;
revoke all on function hit_rate_limit(text, int, int) from public, anon, authenticated;

grant select, insert, update, delete on rate_limits to service_role;
grant execute on function hit_rate_limit(text, int, int) to service_role;

-- 3. Check the result: every table should show rowsecurity = true, and there should be no policies
--    (a policy here would let the public in; remove any you did not add on purpose).
select tablename, rowsecurity, (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t.tablename) as policies
from pg_tables t where schemaname = 'public' order by tablename;
