create role editori_staging_runtime nologin;
grant usage on schema editori_runtime, editori, auth to editori_staging_runtime;
grant select, insert, update on editori_runtime.accounts to editori_staging_runtime;
grant select, insert, delete on editori_runtime.sessions to editori_staging_runtime;
grant select, insert, update, delete on editori_runtime.records, editori_runtime.usage_ledger
  to editori_staging_runtime;
grant select, insert on editori.workspaces to editori_staging_runtime;
grant select (id, user_id, not_after) on auth.sessions to editori_staging_runtime;

-- Only the trusted runtime database role can access the operational catalogue.
create policy runtime_accounts on editori_runtime.accounts
  for all to editori_staging_runtime using (true) with check (true);
create policy runtime_sessions on editori_runtime.sessions
  for all to editori_staging_runtime using (true) with check (true);
create policy runtime_records on editori_runtime.records
  for all to editori_staging_runtime using (true) with check (true);
create policy runtime_usage on editori_runtime.usage_ledger
  for all to editori_staging_runtime using (true) with check (true);
create policy runtime_read_workspaces on editori.workspaces
  for select to editori_staging_runtime using (true);
create policy runtime_create_workspaces on editori.workspaces
  for insert to editori_staging_runtime with check (true);
