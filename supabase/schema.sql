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
  status text not null default 'new',
  created_at timestamptz not null default now()
);

alter table subscribers enable row level security;
alter table inquiries enable row level security;

-- Newer Supabase projects don't grant table access automatically.
grant select, insert, update, delete on subscribers, inquiries to service_role;
