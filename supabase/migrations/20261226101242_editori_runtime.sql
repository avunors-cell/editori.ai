-- Operational catalogue for the existing single-coordinator renderer.
-- Retain IDs and JSON byte-for-byte when importing an existing catalogue.
create schema editori_runtime;
revoke all on schema editori_runtime from public, anon, authenticated, service_role;

create table editori_runtime.accounts (
  id text primary key,
  name text not null unique,
  auth_user_id uuid unique references auth.users(id) on delete restrict,
  draft text
);
create table editori_runtime.sessions (
  token text primary key,
  owner text not null references editori_runtime.accounts(id) on delete cascade,
  expires bigint not null,
  auth_session uuid not null
);
create index sessions_owner on editori_runtime.sessions(owner);
create index sessions_expiry on editori_runtime.sessions(expires);

create table editori_runtime.records (
  id text primary key,
  kind text not null check (kind in ('upload', 'export')),
  body text not null check (jsonb_typeof(body::jsonb) = 'object')
);
create index record_owner on editori_runtime.records(kind, (body::jsonb ->> 'owner'));
create index queue_state on editori_runtime.records(kind, (body::jsonb ->> 'state'));

create table editori_runtime.usage_ledger (
  job text primary key,
  owner text not null references editori_runtime.accounts(id) on delete restrict,
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  format text not null check (format in ('mp4','png')),
  settled integer not null check (settled in (0, 1))
);
create index monthly_usage on editori_runtime.usage_ledger(owner, period);

create function editori_runtime.account_export() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  payload jsonb := new.body::jsonb;
begin
  if tg_op = 'INSERT' and new.kind = 'export' and payload ->> 'owner' is not null then
    insert into editori_runtime.usage_ledger(job, owner, period, format, settled)
      values (new.id, payload ->> 'owner', to_char(now() at time zone 'UTC', 'YYYY-MM'),
        payload -> 'draft' ->> 'format', 0);
  elsif new.kind = 'export' and payload ->> 'state' = 'ready' then
    update editori_runtime.usage_ledger set settled = 1 where job = new.id;
  elsif new.kind = 'export' and payload ->> 'state' in ('failed','cancelled') then
    delete from editori_runtime.usage_ledger where job = new.id and settled = 0;
  end if;
  return new;
end;
$$;
revoke all on function editori_runtime.account_export() from public, anon, authenticated, service_role;
create trigger account_export after insert or update on editori_runtime.records
  for each row execute function editori_runtime.account_export();

alter table editori_runtime.accounts enable row level security;
alter table editori_runtime.sessions enable row level security;
alter table editori_runtime.records enable row level security;
alter table editori_runtime.usage_ledger enable row level security;
revoke all on all tables in schema editori_runtime from public, anon, authenticated, service_role;
