-- Account-owned named projects for the operational catalogue.
create table if not exists editori_runtime.projects (
  id text primary key,
  owner text not null references editori_runtime.accounts(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  mode text not null check (mode in ('video', 'photo')),
  body text not null check (jsonb_typeof(body::jsonb) = 'object'),
  created bigint not null,
  updated bigint not null
);
create index if not exists project_owner on editori_runtime.projects(owner, updated desc);
alter table editori_runtime.accounts add column if not exists migrated_draft integer default 0;
alter table editori_runtime.accounts add column if not exists google_consent bigint;
alter table editori_runtime.projects enable row level security;
revoke all on editori_runtime.projects from public, anon, authenticated, service_role;
grant select, insert, update, delete on editori_runtime.projects to editori_staging_runtime;
create policy runtime_projects on editori_runtime.projects
  for all to editori_staging_runtime using (true) with check (true);
