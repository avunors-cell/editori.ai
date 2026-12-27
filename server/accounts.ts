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
import { clerkAccount, clerkEnabled } from "./clerk-accounts";
import { createClient } from "@supabase/supabase-js";
import {
  db,
  sqlite,
  managed,
  json,
  serialize,
  supabaseSettings,
} from "./catalogue";
import {
  draft,
  MAX_FRAMES,
  lengthOf,
  onboardingAnswer,
} from "../shared/contracts";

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
  bytes: positive("EDITORI_STORAGE_BYTES", 500_000_000),
  mp4: positive("EDITORI_VIDEO_LIMIT", 3),
  png: positive("EDITORI_FRAME_LIMIT", 30),
  active: positive("EDITORI_ACTIVE_LIMIT", 1),
  uploads: positive("EDITORI_UPLOAD_LIMIT", 2),
};
sqlite?.exec(`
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
export async function usage(owner: string) {
  const period = new Date().toISOString().slice(0, 7);
  const totals = { mp4: 0, png: 0, held: 0 };
  for (const row of await db.query(
    "SELECT format,count(*) AS n,sum(settled) AS used FROM usage_ledger WHERE owner=? AND period=? GROUP BY format",
    owner,
    period,
  )) {
    totals[row.format as "mp4" | "png"] = Number(row.n);
    totals.held += Number(row.n) - Number(row.used);
  }
  const space = await db.get(
    "SELECT coalesce(sum(" +
      json("bytes", true) +
      "),0) AS bytes FROM records WHERE kind='upload' AND " +
      json("owner") +
      "=?",
    owner,
  );
  return { ...totals, period, bytes: Number(space!.bytes), limits };
}
const reserve = new Map<string, { owner: string; bytes: number }>();
export async function reserveUpload(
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
    (await usage(owner)).bytes +
      bytes +
      pending.reduce((sum, p) => sum + p.bytes, 0) >
    limits.bytes
  )
    throw new HTTPException(413, {
      message:
        "Workspace storage limit reached. Remove unused media to free space.",
    });
  reserve.set(id, { owner, bytes });
  return () => reserve.delete(id);
}
export async function checkExport(
  owner: string,
  id: string,
  format: "png" | "mp4",
  active: number,
) {
  const current = await usage(owner);
  if (await db.get("SELECT 1 FROM usage_ledger WHERE job=?", id))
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
const cookie = "editori_sid";
const legacyCookie = "cutroom_sid";
const sessionValue = (c: Context) =>
  getCookie(c, cookie) ?? getCookie(c, legacyCookie);
const sessionHash = (c: Context) => hash(sessionValue(c) || "");
const sessionLifetime = 7 * 86400;
const recent: number[] = [];
let busy = 0;
function deny() {
  throw new HTTPException(401, { message: "Sign in to your workspace." });
}
const emailCredentials = z
  .object({
    name: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .email("Enter a valid email address."),
    password: z.string().min(12, "Use at least 12 characters.").max(72),
  })
  .strict();
function authClient() {
  return createClient(supabaseSettings!.url, supabaseSettings!.key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (url, init) =>
        fetch(url, { ...init, signal: AbortSignal.timeout(12000) }),
    },
  }).auth;
}
async function managedCredentials(
  action: "register" | "login",
  email: string,
  password: string,
) {
  const auth = authClient();
  if (action === "register") {
    const { error } = await auth.signUp({
      email,
      password,
      options: { emailRedirectTo: process.env.EDITORI_WEB_ORIGIN },
    });
    if (error && error.code !== "user_already_exists")
      throw new HTTPException(error.status === 429 ? 429 : 400, {
        message:
          "Could not send confirmation. Check the email address and try again.",
      });
    return null;
  }
  const { data, error } = await auth.signInWithPassword({ email, password });
  if (error?.status === 429)
    throw new HTTPException(429, {
      message: "Too many sign-in attempts. Try again shortly.",
    });
  if (error?.code === "email_not_confirmed")
    throw new HTTPException(401, {
      message: "Confirm your email before signing in.",
    });
  if (error || !data.session || !data.user?.email_confirmed_at)
    throw new HTTPException(401, { message: "Invalid email or password." });
  // Read only the session identifier returned by the trusted Auth token endpoint.
  // Each protected request also checks that the provider session remains valid.
  const subject = data.user.id;
  const claims = JSON.parse(
    Buffer.from(data.session.access_token.split(".")[1], "base64url").toString(
      "utf8",
    ),
  );
  const authSession = z.string().uuid().parse(claims.session_id);
  if (claims.sub !== subject) return deny();
  await db.run(
    "INSERT INTO editori.workspaces(id,owner_id,name) VALUES(?,?,?) ON CONFLICT(owner_id) DO NOTHING",
    subject,
    subject,
    "Personal workspace",
  );
  const workspace = await db.get(
    "SELECT id FROM editori.workspaces WHERE owner_id=?",
    subject,
  );
  const id = String(workspace!.id);
  await db.run(
    "INSERT INTO accounts(id,name,auth_user_id) VALUES(?,?,?) ON CONFLICT(auth_user_id) DO UPDATE SET name=excluded.name",
    id,
    email,
    subject,
  );
  return { id, name: email, authSession };
}
async function localCredentials(
  action: "register" | "login",
  name: string,
  password: string,
) {
  const row = await db.get("SELECT * FROM accounts WHERE name=?", name);
  const salt = String(row?.salt ?? randomBytes(24).toString("hex"));
  const verifier = await derive(password, salt);
  let id = String(row?.id);
  if (action === "register") {
    id = randomUUID();
    if (
      !(await db.run(
        "INSERT OR IGNORE INTO accounts(id,name,salt,verifier) VALUES(?,?,?,?)",
        id,
        name,
        salt,
        verifier,
      ))
    )
      throw new HTTPException(409, { message: "Username unavailable." });
  } else if (!row || !timingSafeEqual(verifier, row.verifier as Uint8Array))
    throw new HTTPException(401, { message: "Invalid username or password." });
  return { id, name, authSession: null };
}
export function installAccounts(
  api: Hono<Env>,
  { secure, origins }: { secure: boolean; origins: string[] },
) {
  api.get("/auth/config", (c) =>
    c.json({
      provider: clerkEnabled ? "clerk" : managed ? "supabase" : "local",
    }),
  );
  for (const action of ["register", "login"] as const)
    api.post("/auth/" + action, async (c) => {
      if (clerkEnabled)
        throw new HTTPException(404, { message: "Sign in with Clerk." });
      const { name, password } = (
        managed ? emailCredentials : credentials
      ).parse(await c.req.json());
      while (recent.length && recent[0] < Date.now() - 60000) recent.shift();
      if (recent.length >= 30 || busy >= 3)
        throw new HTTPException(429, {
          message: "Too many sign-in attempts. Try again shortly.",
        });
      recent.push(Date.now());
      busy++;
      try {
        const account = managed
          ? await managedCredentials(action, name, password)
          : await localCredentials(action, name, password);
        if (!account) return c.json({ confirmationRequired: true }, 202);
        const { id, authSession } = account;
        const value = randomBytes(32).toString("hex");
        const expires = Date.now() + sessionLifetime * 1000;
        await serialize(async () => {
          await db.run(
            "DELETE FROM sessions WHERE expires<=? OR token=?",
            Date.now(),
            sessionHash(c),
          );
          if (managed)
            await db.run(
              "INSERT INTO sessions(token,owner,expires,auth_session) VALUES(?,?,?,?)",
              hash(value),
              id,
              expires,
              authSession,
            );
          else
            await db.run(
              "INSERT INTO sessions VALUES(?,?,?)",
              hash(value),
              id,
              expires,
            );
        });
        setCookie(c, cookie, value, {
          path: "/v1",
          httpOnly: true,
          sameSite: "Strict",
          secure,
          maxAge: sessionLifetime,
        });
        if (getCookie(c, legacyCookie))
          deleteCookie(c, legacyCookie, { path: "/v1", secure });
        return c.json({ id, name });
      } finally {
        busy--;
      }
    });
  api.use("*", async (c, next) => {
    const value = sessionValue(c);
    if (!clerkEnabled && (!value || !/^[a-f0-9]{64}$/.test(value)))
      return deny();
    const user = clerkEnabled
      ? await clerkAccount(
          c.req.header("Authorization"),
          origins,
          c.req.method === "GET" && c.req.path === "/v1/auth/session",
        )
      : await db.get(
          "SELECT a.id,a.name FROM accounts a JOIN sessions s ON a.id=s.owner WHERE s.token=? AND s.expires>?" +
            (managed
              ? " AND editori_runtime.provider_session_active(s.auth_session,a.auth_user_id)"
              : ""),
          hash(value!),
          Date.now(),
        );
    if (!user) return deny();
    const expected = c.req.header("X-Workspace");
    if (expected && user.id !== expected) return deny();
    c.set("account", { id: String(user.id), name: String(user.name) });
    await next();
  });
  api.get("/auth/session", async (c) => {
    const account = c.get("account");
    const { migrateDraft, consentFor } = await import("./projects");
    await migrateDraft(account.id);
    const saved = await db.get(
      "SELECT draft, onboarding_use FROM accounts WHERE id=?",
      account.id,
    );
    return c.json({
      ...account,
      draft: saved?.draft ? JSON.parse(String(saved.draft)) : null,
      googleConsent: Boolean(await consentFor(account.id)),
      onboardingComplete: Boolean(saved?.onboarding_use),
    });
  });
  api.post("/auth/onboarding", async (c) => {
    const { answer } = z
      .strictObject({ answer: onboardingAnswer })
      .parse(await c.req.json());
    await db.run(
      "UPDATE accounts SET onboarding_use=? WHERE id=? AND onboarding_use IS NULL",
      answer,
      c.get("account").id,
    );
    return c.body(null, 204);
  });
  api.post("/auth/consent", async (c) => {
    const { recordConsent } = await import("./projects");
    await recordConsent(c.get("account").id);
    return c.json({ googleConsent: true });
  });
  api.post("/auth/logout", async (c) => {
    if (clerkEnabled)
      throw new HTTPException(404, { message: "Sign out with Clerk." });
    await db.run("DELETE FROM sessions WHERE token=?", sessionHash(c));
    deleteCookie(c, cookie, { path: "/v1", secure });
    if (getCookie(c, legacyCookie))
      deleteCookie(c, legacyCookie, { path: "/v1", secure });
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
        !(await db.get(
          "SELECT 1 FROM records WHERE kind='upload' AND id=? AND " +
            json("owner") +
            "=?",
          clip.asset,
          owner,
        ))
      )
        throw new HTTPException(404, { message: "Media not found." });
    await db.run(
      "UPDATE accounts SET draft=? WHERE id=?",
      JSON.stringify(value),
      owner,
    );
    const { listProjects, getProject, saveProject } =
      await import("./projects");
    const summaries = await listProjects(owner);
    const latest = summaries.find((project) => project.mode === "video");
    if (latest) {
      const project = await getProject(owner, latest.id);
      if (project) {
        project.edit = value;
        project.media = [
          ...new Set([
            ...project.media,
            ...value.clips.map((clip) => clip.asset),
          ]),
        ];
        await saveProject(project);
      }
    }
    return c.body(null, 204);
  });
}
