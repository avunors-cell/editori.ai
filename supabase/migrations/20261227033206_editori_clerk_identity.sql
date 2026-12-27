-- Preserve workspace IDs and their existing media, projects, and usage.
alter table editori_runtime.accounts add column clerk_user_id text unique;
