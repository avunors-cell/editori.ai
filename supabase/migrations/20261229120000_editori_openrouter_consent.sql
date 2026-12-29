alter table editori_runtime.accounts
  add column if not exists openrouter_consent bigint;
