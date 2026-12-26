import "../server/environment.ts";
import "../server/queue.ts";
import "../server/accounts.ts";
import { sqlite as db } from "../server/catalogue.ts";
if (!db)
  throw Error("Run this importer against the original local SQLite catalogue.");
const name = process.argv[2]?.toLowerCase();
if (!name)
  throw Error("Specify the local username to receive pre-account media");
const user = db.prepare("SELECT id FROM accounts WHERE name=?").get(name);
if (!user) throw Error("Create this account in Editori first.");
db.exec("BEGIN IMMEDIATE");
try {
  const result = db
    .prepare(
      "UPDATE records SET body=json_set(body,'$.owner',?) WHERE json_extract(body,'$.owner') IS NULL",
    )
    .run(user.id);
  db.exec("COMMIT");
  console.log(
    "Assigned",
    result.changes,
    "previously unowned records to",
    name,
  );
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}
