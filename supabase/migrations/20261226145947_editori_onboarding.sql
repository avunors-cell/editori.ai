-- Save one optional answer per account. NULL means the question is unanswered.
alter table editori_runtime.accounts add column onboarding_use text
  check (onboarding_use in ('social', 'client', 'business', 'education', 'personal', 'other', 'skipped'));
