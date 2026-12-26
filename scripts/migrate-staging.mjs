import "../server/environment.ts";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import pg from "pg";

const source = process.argv[2];
const url = process.env.EDITORI_DATABASE_URL;
if (!source || !url)
  throw Error("Provide a SQLite backup path and EDITORI_DATABASE_URL.");
const db = new DatabaseSync(source, { readOnly: true });
const pgClient = new pg.Client({
  connectionString: url,
  ssl: {
    rejectUnauthorized: true,
    ca: process.env.EDITORI_DATABASE_CA_FILE
      ? readFileSync(process.env.EDITORI_DATABASE_CA_FILE)
      : undefined,
  },
});
const accounts = db.prepare("SELECT id,name,draft FROM accounts").all();
const records = db
  .prepare("SELECT id,kind,body FROM records ORDER BY rowid")
  .all();
const ledger = db
  .prepare("SELECT job,owner,period,format,settled FROM usage_ledger")
  .all();
try {
  assert.equal(
    db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
  await pgClient.connect();
  await pgClient.query("BEGIN");
  await pgClient.query("SET LOCAL search_path TO editori_runtime, pg_catalog");
  const lease = await pgClient.query(
    "SELECT pg_try_advisory_xact_lock(1912331042,1) AS acquired",
  );
  if (!lease.rows[0].acquired)
    throw Error("Stop the coordinator before importing.");
  const baseline = await pgClient.query(
    "SELECT (SELECT count(*) FROM accounts) + (SELECT count(*) FROM records) + (SELECT count(*) FROM usage_ledger) AS n",
  );
  if (Number(baseline.rows[0].n))
    throw Error("The target catalogue is not empty.");
  for (const a of accounts)
    await pgClient.query(
      "INSERT INTO accounts(id,name,draft) VALUES($1,$2,$3)",
      [a.id, a.name, a.draft],
    );
  for (const r of records)
    await pgClient.query("INSERT INTO records(id,kind,body) VALUES($1,$2,$3)", [
      r.id,
      r.kind,
      r.body,
    ]);
  // Restore the historical ledger after the insert trigger reserves jobs.
  await pgClient.query("DELETE FROM usage_ledger");
  for (const r of ledger)
    await pgClient.query("INSERT INTO usage_ledger VALUES($1,$2,$3,$4,$5)", [
      r.job,
      r.owner,
      r.period,
      r.format,
      r.settled,
    ]);
  const counts = await pgClient.query(
    "SELECT (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM records) AS records," +
      " (SELECT count(*) FROM usage_ledger) AS ledger",
  );
  assert.deepEqual(Object.values(counts.rows[0]).map(Number), [
    accounts.length,
    records.length,
    ledger.length,
  ]);
  await pgClient.query("COMMIT");
  console.log({
    accounts: accounts.length,
    mediaAndJobs: records.length,
    usageEntries: ledger.length,
  });
} catch (error) {
  await pgClient.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  db.close();
  await pgClient.end();
}
