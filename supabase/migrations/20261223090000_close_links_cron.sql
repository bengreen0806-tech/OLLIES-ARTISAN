-- Calls the close-links function every minute so checkout pages opened before a pause or cutoff can't be paid later.
-- Before running, store the same value as the CRON_SECRET function secret in Vault (SQL Editor, do not commit it):
--   select vault.create_secret('<your CRON_SECRET>', 'cron_secret');
-- To stop the job: select cron.unschedule('close-unpaid-checkout-links');
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

select cron.schedule('close-unpaid-checkout-links', '* * * * *', $$
  select net.http_post(
    url := 'https://ypkavtswovnqmermrkzk.supabase.co/functions/v1/close-links',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);
