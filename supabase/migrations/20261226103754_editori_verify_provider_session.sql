-- Supabase owns the auth schema. The renderer needs only a boolean check.
create function editori_runtime.provider_session_active(
  session_id uuid,
  subject_id uuid
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.sessions as provider
    where provider.id = session_id
      and provider.user_id = subject_id
      and (provider.not_after is null or provider.not_after > now())
  );
$$;
revoke all on function editori_runtime.provider_session_active(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function editori_runtime.provider_session_active(uuid, uuid)
  to editori_staging_runtime;
revoke select (id, user_id, not_after) on auth.sessions from editori_staging_runtime;
