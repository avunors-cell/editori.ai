// Read pre-rename settings once at startup. Drop the old names so child
// processes cannot inherit a second copy of credentials or test overrides.
for (const name of Object.keys(process.env)) {
  if (!name.startsWith("CUTROOM_")) continue;
  const key = name.replace(/^CUTROOM_/, "EDITORI_");
  process.env[key] ??= process.env[name];
  delete process.env[name];
}
export {};
