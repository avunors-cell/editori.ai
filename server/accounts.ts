import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { db } from "./queue";
import { draft, MAX_FRAMES, lengthOf } from "../shared/contracts";

export type Account = { id: string; name: string };
export type Env = { Variables: { account: Account } };
const positive = (key: string, fallback: number) =>
  z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .parse(process.env[key] ?? fallback);
export const limits = {
  bytes: positive("CUTROOM_STORAGE_BYTES", 500_000_000),
  mp4: positive("CUTROOM_VIDEO_LIMIT", 3),
  png: positive("CUTROOM_FRAME_LIMIT", 30),
  active: positive("CUTROOM_ACTIVE_LIMIT", 1),
  uploads: positive("CUTROOM_UPLOAD_LIMIT", 2),
};
db.exec(`
CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,salt TEXT NOT NULL,verifier BLOB NOT NULL,draft TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES accounts(id),expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS record_owner ON records(kind,json_extract(body,'$.owner'));
CREATE TABLE IF NOT EXISTS usage_ledger(job TEXT PRIMARY KEY,owner TEXT NOT NULL,period TEXT NOT NULL,format TEXT NOT NULL,settled INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS monthly_usage ON usage_ledger(owner,period);
CREATE TRIGGER IF NOT EXISTS reserve_export AFTER INSERT ON records
 WHEN NEW.kind='export' AND json_extract(NEW.body,'$.owner') IS NOT NULL BEGIN
 INSERT INTO usage_ledger VALUES(NEW.id,json_extract(NEW.body,'$.owner'),strftime('%Y-%m','now'),json_extract(NEW.body,'$.draft.format'),0);
END;
CREATE TRIGGER IF NOT EXISTS settle_export AFTER UPDATE ON records WHEN NEW.kind='export' BEGIN
 UPDATE usage_ledger SET settled=1 WHERE job=NEW.id AND json_extract(NEW.body,'$.state')='ready';
 DELETE FROM usage_ledger WHERE job=NEW.id AND settled=0 AND json_extract(NEW.body,'$.state') IN ('failed','cancelled');
END;
`);
const count = db.prepare(
  "SELECT format,count(*) AS n,sum(settled) AS used FROM usage_ledger WHERE owner=? AND period=? GROUP BY format",
);
const space = db.prepare(
  "SELECT coalesce(sum(json_extract(body,'$.bytes')),0) AS bytes FROM records WHERE kind='upload' AND json_extract(body,'$.owner')=?",
);
export function usage(owner: string) {
  const period = new Date().toISOString().slice(0, 7);
  const totals = { mp4: 0, png: 0, held: 0 };
  for (const row of count.all(owner, period)) {
    totals[row.format as "mp4" | "png"] = Number(row.n);
    totals.held += Number(row.n) - Number(row.used);
  }
  return { ...totals, period, bytes: Number(space.get(owner)!.bytes), limits };
}
const reserve = new Map<string, { owner: string; bytes: number }>();
export function reserveUpload(
  owner: string,
  id: string,
  bytes: number,
  unfinished: number,
) {
  const pending = [...reserve.values()].filter((a) => a.owner === owner);
  if (unfinished + pending.length >= limits.uploads)
    throw new HTTPException(429, {
      message: "Finish or remove an incomplete upload first.",
    });
  if (
    usage(owner).bytes + bytes + pending.reduce((sum, p) => sum + p.bytes, 0) >
    limits.bytes
  )
    throw new HTTPException(413, {
      message:
        "Workspace storage limit reached. Remove unused media to free space.",
    });
  reserve.set(id, { owner, bytes });
  return () => reserve.delete(id);
}
export function checkExport(
  owner: string,
  id: string,
  format: "png" | "mp4",
  active: number,
) {
  const current = usage(owner);
  if (db.prepare("SELECT 1 FROM usage_ledger WHERE job=?").get(id))
    throw new HTTPException(409, {
      message: "Export was already completed and removed.",
    });
  if (active >= limits.active)
    throw new HTTPException(429, {
      message: "Wait for your current export to finish.",
    });
  if (current[format] >= limits[format])
    throw new HTTPException(429, {
      message:
        "Monthly " +
        (format === "mp4" ? "video" : "frame") +
        " export limit reached. Resets next month (UTC).",
    });
}
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 },
      (e, b) => (e ? reject(e) : resolve(b)),
    ),
  );
const credentials = z
  .object({
    name: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[a-z0-9][a-z0-9_-]{2,31}$/,
        "Use 3–32 letters, digits, underscores or hyphens.",
      ),
    password: z.string().min(12, "Use at least 12 characters.").max(256),
  })
  .strict();
const cookie = "cutroom_sid";
const sessionHash = (c: Context) => hash(getCookie(c, cookie) || "");
const sessionLifetime = 7 * 86400;
const recent: number[] = [];
let busy = 0;
function deny() {
  throw new HTTPException(401, { message: "Sign in to your workspace." });
}
export function installAccounts(
  api: Hono<Env>,
  { secure }: { secure: boolean },
) {
  for (const action of ["register", "login"] as const)
    api.post("/auth/" + action, async (c) => {
      const { name, password } = credentials.parse(await c.req.json());
      while (recent.length && recent[0] < Date.now() - 60000) recent.shift();
      if (recent.length >= 30 || busy >= 3)
        throw new HTTPException(429, {
          message: "Too many sign-in attempts. Try again shortly.",
        });
      recent.push(Date.now());
      busy++;
      try {
        const row = db.prepare("SELECT * FROM accounts WHERE name=?").get(name);
        const salt = String(row?.salt ?? randomBytes(24).toString("hex"));
        const verifier = await derive(password, salt);
        let id = String(row?.id);
        if (action === "register") {
          id = randomUUID();
          if (
            !db
              .prepare(
                "INSERT OR IGNORE INTO accounts(id,name,salt,verifier) VALUES(?,?,?,?)",
              )
              .run(id, name, salt, verifier).changes
          )
            throw new HTTPException(409, { message: "Username unavailable." });
        } else if (
          !row ||
          !timingSafeEqual(verifier, row.verifier as Uint8Array)
        )
          throw new HTTPException(401, {
            message: "Invalid username or password.",
          });
        const value = randomBytes(32).toString("hex");
        db.prepare("DELETE FROM sessions WHERE expires<=? OR token=?").run(
          Date.now(),
          sessionHash(c),
        );
        db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
          hash(value),
          id,
          Date.now() + sessionLifetime * 1000,
        );
        setCookie(c, cookie, value, {
          path: "/v1",
          httpOnly: true,
          sameSite: "Strict",
          secure,
          maxAge: sessionLifetime,
        });
        return c.json({ id, name });
      } finally {
        busy--;
      }
    });
  api.use("*", async (c, next) => {
    const user = db
      .prepare(
        "SELECT id,name FROM accounts JOIN sessions ON accounts.id=sessions.owner WHERE token=? AND expires>?",
      )
      .get(sessionHash(c), Date.now());
    if (!user) return deny();
    const expected = c.req.header("X-Workspace");
    if (expected && user.id !== expected) return deny();
    c.set("account", { id: String(user.id), name: String(user.name) });
    await next();
  });
  api.get("/auth/session", (c) => {
    const account = c.get("account");
    const saved = db
      .prepare("SELECT draft FROM accounts WHERE id=?")
      .get(account.id);
    return c.json({
      ...account,
      draft: saved?.draft ? JSON.parse(String(saved.draft)) : null,
    });
  });
  api.post("/auth/logout", (c) => {
    db.prepare("DELETE FROM sessions WHERE token=?").run(sessionHash(c));
    deleteCookie(c, cookie, { path: "/v1", secure });
    return c.body(null, 204);
  });
  api.post("/draft", async (c) => {
    const value = draft
      .extend({ clips: z.array(draft.shape.clips.element).max(20) })
      .parse(await c.req.json());
    if (lengthOf(value) > MAX_FRAMES)
      throw new HTTPException(422, { message: "Draft too long." });
    const owner = c.get("account").id;
    for (const clip of value.clips)
      if (
        !db
          .prepare(
            "SELECT 1 FROM records WHERE kind='upload' AND id=? AND json_extract(body,'$.owner')=?",
          )
          .get(clip.asset, owner)
      )
        throw new HTTPException(404, { message: "Media not found." });
    db.prepare("UPDATE accounts SET draft=? WHERE id=?").run(
      JSON.stringify(value),
      owner,
    );
    return c.body(null, 204);
  });
}
