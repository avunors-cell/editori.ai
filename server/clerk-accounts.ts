import { createClerkClient, verifyToken } from "@clerk/backend";
import { randomBytes, randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { db, managed, serialize, sqlite } from "./catalogue";
import type { Account } from "./accounts";

const hosted =
  managed ||
  Boolean(
    process.env.EDITORI_WEB_ORIGIN || process.env.EDITORI_PUBLIC_API_ORIGIN,
  );
export const clerkEnabled =
  hosted ||
  (process.env.NODE_ENV === "development" &&
    process.env.EDITORI_AUTH_PROVIDER === "clerk");
const secretKey = process.env.CLERK_SECRET_KEY?.trim();
const clerk =
  clerkEnabled && secretKey?.startsWith(hosted ? "sk_live_" : "sk_test_")
    ? createClerkClient({ secretKey })
    : null;

export async function prepareClerkAccounts() {
  if (!clerkEnabled) return;
  if (!clerk)
    throw Error(
      hosted
        ? "Set a Clerk production secret key on the media service."
        : "Set a Clerk development secret key in .env.media.",
    );
  if (!sqlite) {
    await db.run("SELECT clerk_user_id FROM accounts LIMIT 0");
    return;
  }
  const columns = sqlite.prepare("PRAGMA table_info(accounts)").all();
  if (!columns.some((column) => column.name === "clerk_user_id"))
    await db.run("ALTER TABLE accounts ADD COLUMN clerk_user_id TEXT");
  await db.run(
    "CREATE UNIQUE INDEX IF NOT EXISTS accounts_clerk_user ON accounts(clerk_user_id)",
  );
}

const byClerkId = (subject: string) =>
  db.get<Account>(
    "SELECT id,name FROM accounts WHERE clerk_user_id=?",
    subject,
  );

export async function clerkAccount(
  authorization: string | undefined,
  origins: string[],
  provision: boolean,
) {
  const token = /^Bearer ([!-~]{1,16384})$/i.exec(authorization ?? "")?.[1];
  if (!clerk || !token) return;
  let subject: string;
  try {
    const claims = await verifyToken(token, {
      secretKey,
      authorizedParties: origins,
    });
    if (
      typeof claims.sub !== "string" ||
      !claims.sub.startsWith("user_") ||
      typeof claims.sid !== "string" ||
      !claims.sid.startsWith("sess_") ||
      typeof claims.azp !== "string" ||
      !origins.includes(claims.azp) ||
      (claims.sts !== undefined && claims.sts !== "active")
    )
      return;
    subject = claims.sub;
  } catch {
    return;
  }

  const current = await byClerkId(subject);
  if (current || !provision) return current;

  const profile = await clerk.users.getUser(subject).catch(() => {
    throw new HTTPException(502, {
      message: "Could not load your Clerk account. Try again.",
    });
  });
  const primary = profile.emailAddresses.find(
    (email) => email.id === profile.primaryEmailAddressId,
  );
  if (!primary || primary.verification?.status !== "verified")
    throw new HTTPException(403, {
      message: "Verify your primary email in Clerk to open Editori.",
    });
  const name = primary.emailAddress.trim().toLowerCase();

  return serialize(async () => {
    const existing = await byClerkId(subject);
    if (existing) return existing;

    // Only a privileged Clerk import can set externalId. A matching email alone
    // cannot claim a legacy workspace, even if the email is currently verified.
    if (profile.externalId) {
      const linked = await db.run(
        "UPDATE accounts SET clerk_user_id=? WHERE id=? AND clerk_user_id IS NULL",
        subject,
        profile.externalId,
      );
      if (linked) return await byClerkId(subject);
      throw new HTTPException(409, {
        message:
          "This Clerk account could not be linked to the saved workspace. Contact Editori support.",
      });
    }

    const id = randomUUID();
    const inserted = managed
      ? await db.run(
          "INSERT INTO accounts(id,name,clerk_user_id) VALUES(?,?,?) ON CONFLICT(name) DO NOTHING",
          id,
          name,
          subject,
        )
      : await db.run(
          "INSERT INTO accounts(id,name,clerk_user_id,salt,verifier) VALUES(?,?,?,?,?) ON CONFLICT(name) DO NOTHING",
          id,
          name,
          subject,
          randomBytes(24).toString("hex"),
          randomBytes(64),
        );
    if (!inserted)
      throw new HTTPException(409, {
        message:
          "A workspace already uses this email. Contact Editori support to link it to Clerk.",
      });
    return { id, name };
  });
}
