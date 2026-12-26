-- Editori server-owned data. Leave this schema out of the Data API settings.
create schema editori;
revoke all on schema editori from public, anon, authenticated;

create table editori.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now()
);

create table editori.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references editori.workspaces(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 240),
  kind text not null check (kind in ('video', 'photo')),
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table editori.project_revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  revision integer not null check (revision > 0),
  composition jsonb not null check (jsonb_typeof(composition) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, project_id) references editori.projects(workspace_id, id),
  unique (workspace_id, project_id, revision),
  unique (workspace_id, id)
);

create table editori.assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references editori.workspaces(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 240),
  kind text not null check (kind in ('video', 'image', 'audio')),
  state text not null default 'uploading'
    check (state in ('uploading', 'queued', 'processing', 'ready', 'failed')),
  original_key text not null unique check (btrim(original_key) <> ''),
  preview_key text,
  byte_size bigint not null check (byte_size > 0),
  sha256 text check (sha256 ~ '^[a-f0-9]{64}$'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  check (state <> 'ready' or sha256 is not null)
);

create table editori.transcripts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  asset_id uuid not null,
  language text not null check (char_length(btrim(language)) between 1 and 32),
  model text not null check (btrim(model) <> ''),
  words jsonb not null check (jsonb_typeof(words) = 'array'),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, asset_id) references editori.assets(workspace_id, id)
);
create index transcripts_asset_idx on editori.transcripts (workspace_id, asset_id);

create table editori.render_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  revision_id uuid not null,
  request_key uuid not null,
  format text not null check (format in ('mp4', 'png')),
  state text not null default 'queued'
    check (state in ('queued', 'rendering', 'ready', 'failed', 'cancelled')),
  manifest jsonb not null check (jsonb_typeof(manifest) = 'object'),
  attempts integer not null default 0 check (attempts >= 0),
  progress integer not null default 0 check (progress between 0 and 100),
  output_key text unique,
  output_bytes bigint check (output_bytes > 0),
  output_sha256 text check (output_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (workspace_id, revision_id) references editori.project_revisions(workspace_id, id),
  unique (workspace_id, request_key),
  unique (workspace_id, id),
  check (finished_at is null or finished_at >= created_at),
  check (state <> 'ready' or (
    nullif(btrim(output_key), '') is not null and output_bytes is not null
      and output_sha256 is not null and finished_at is not null and progress = 100
  ))
);
create index render_jobs_revision_idx on editori.render_jobs (workspace_id, revision_id);
create index render_jobs_queue_idx on editori.render_jobs (created_at, id) where state = 'queued';

create table editori.usage_ledger (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references editori.workspaces(id) on delete restrict,
  render_job_id uuid,
  request_key uuid not null,
  meter text not null check (meter in ('video_exports', 'photo_exports', 'transcription_ms')),
  units bigint not null check (units > 0),
  state text not null default 'reserved' check (state in ('reserved', 'settled', 'released')),
  period_start date not null check (extract(day from period_start) = 1),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, render_job_id) references editori.render_jobs(workspace_id, id),
  unique (workspace_id, request_key, meter),
  unique (workspace_id, render_job_id),
  check ((meter = 'transcription_ms') = (render_job_id is null))
);
create index usage_workspace_period_idx on editori.usage_ledger (workspace_id, period_start, meter);

-- Trusted application code will authorize each operation. No direct client policies.
alter table editori.workspaces enable row level security;
alter table editori.projects enable row level security;
alter table editori.project_revisions enable row level security;
alter table editori.assets enable row level security;
alter table editori.transcripts enable row level security;
alter table editori.render_jobs enable row level security;
alter table editori.usage_ledger enable row level security;
revoke all on all tables in schema editori from public, anon, authenticated;
