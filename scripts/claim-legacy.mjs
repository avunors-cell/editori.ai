import { db } from "../server/queue.ts";
const name = process.argv[2]?.toLowerCase();
if (!name)
  throw Error("Specify the local username to receive pre-account media");
const user = db.prepare("SELECT id FROM accounts WHERE name=?").get(name);
if (!user) throw Error("Create this account in Cutroom first.");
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
