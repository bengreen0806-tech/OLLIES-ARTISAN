-- Run in Supabase: SQL Editor. RLS is on with no policies, so only the server (service role key) can access the data.
create table subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  created_at timestamptz not null default now()
);

create table inquiries (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('pizza_popup', 'special_event')),
  name text not null,
  email text not null,
  phone text,
  event_date date,
  event_time text,
  guests int,
  details text,
  submission_id uuid unique,
  owner_notified_at timestamptz,
  status text not null default 'new',
  created_at timestamptz not null default now()
);

create table if not exists order_email_settings (
  id boolean primary key default true check (id),
  enabled_after timestamptz not null default now()
);

insert into order_email_settings (id, enabled_after)
values (true, now())
on conflict (id) do nothing;

create table if not exists order_email_notifications (
  square_order_id text not null,
  recipient text not null check (recipient in ('owner', 'customer')),
  message jsonb not null,
  first_attempt_at timestamptz not null default now(),
  claim_id uuid,
  claimed_at timestamptz,
  sent_at timestamptz,
  primary key (square_order_id, recipient)
);

create or replace function claim_order_email(p_order_id text, p_recipient text, p_message jsonb)
returns table(status text, claim_id uuid, message jsonb)
language plpgsql
as $$
declare
  notification order_email_notifications%rowtype;
begin
  insert into order_email_notifications (square_order_id, recipient, message)
  values (p_order_id, p_recipient, p_message)
  on conflict (square_order_id, recipient) do nothing;

  select n.* into strict notification from order_email_notifications n
  where n.square_order_id = p_order_id and n.recipient = p_recipient
  for update;

  if notification.sent_at is not null then
    return query select 'sent'::text, null::uuid, null::jsonb;
  elsif notification.first_attempt_at <= now() - interval '23 hours' then
    return query select 'expired'::text, null::uuid, null::jsonb;
  elsif notification.claimed_at > now() - interval '90 seconds' then
    return query select 'busy'::text, null::uuid, null::jsonb;
  else
    update order_email_notifications n
    set claim_id = gen_random_uuid(), claimed_at = now()
    where n.square_order_id = p_order_id and n.recipient = p_recipient
    returning n.* into notification;
    return query select 'claimed'::text, notification.claim_id, notification.message;
  end if;
end;
$$;

revoke all on function claim_order_email(text, text, jsonb) from public;
grant execute on function claim_order_email(text, text, jsonb) to service_role;

alter table subscribers enable row level security;
alter table inquiries enable row level security;
alter table order_email_settings enable row level security;
alter table order_email_notifications enable row level security;

-- Newer Supabase projects don't grant table access automatically.
grant select, insert, update, delete on subscribers, inquiries to service_role;
grant select, insert, update, delete on order_email_settings, order_email_notifications to service_role;
