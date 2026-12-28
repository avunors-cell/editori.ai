import { randomUUID } from "node:crypto";
import { db, sqlite, json, serialize } from "./catalogue";
import {
  mode,
  clearScratch,
  removePublished,
  fetchSource,
  path,
  publish,
  remove,
  folder,
  type Upload,
} from "./storage";
import { MediaError, prepare } from "./media";
import { budget, ingestMiB } from "./memory";
import type { Job } from "../shared/contracts";

sqlite?.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL)",
);
export function records<T extends { id: string; created: number }>(
  kind: string,
) {
  function decode(row: { body: string }): T {
    return JSON.parse(row.body);
  }
  const time = json("created", true);
  return {
    async get(id: string): Promise<T | undefined> {
      const row = await db.get(
        "SELECT body FROM records WHERE id=? AND kind=?",
        id,
        kind,
      );
      return row ? decode(row) : undefined;
    },
    async owned(owner: string) {
      return (
        await db.query(
          "SELECT body FROM records WHERE kind=? AND " +
            json("owner") +
            "=? ORDER BY " +
            time +
            " DESC,id DESC",
          kind,
          owner,
        )
      ).map(decode);
    },
    async all() {
      return (
        await db.query(
          "SELECT body FROM records WHERE kind=? ORDER BY " +
            time +
            " DESC,id DESC",
          kind,
        )
      ).map(decode);
    },
    async save(obj: T) {
      await db.run(
        "INSERT INTO records VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE records.kind=excluded.kind",
        obj.id,
        kind,
        JSON.stringify(obj),
      );
    },
    async delete(id: string) {
      await db.run("DELETE FROM records WHERE id=? AND kind=?", id, kind);
    },
  };
}
export const uploads = records<Upload>("upload"),
  jobs = records<Job>("export");
export const preview = (a: Upload) =>
  a.meta?.kind === "image" ? "preview.png" : "preview.mp4";
export const output = (j: Job) => j.artifact ?? "result." + j.draft.format;
export const working = (j: Job) =>
  j.state === "rendering" || j.state === "queued";

export const concurrency = Number(process.env.EDITORI_CONCURRENCY ?? 2);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64)
  throw Error("EDITORI_CONCURRENCY must be an integer from 1 to 64");
export const maxExports = Number(process.env.EDITORI_QUEUE_LIMIT ?? 1000);
if (!Number.isInteger(maxExports) || maxExports < 1 || maxExports > 10000)
  throw Error("EDITORI_QUEUE_LIMIT must be between 1 and 10000");
sqlite?.exec(
  "CREATE INDEX IF NOT EXISTS queue_state ON records(kind,json_extract(body,'$.state'),json_extract(body,'$.created'))",
);
export const outstanding = async () =>
  Number(
    (await db.get(
      "SELECT count(*) AS n FROM records WHERE kind='export' AND " +
        json("state") +
        " IN ('queued','rendering')",
    ))!.n,
  );
export const leaseMs = Number(process.env.EDITORI_LEASE_MS ?? 30000);
if (!Number.isInteger(leaseMs) || leaseMs < 2000 || leaseMs > 300000)
  throw Error("Invalid lease duration");
export type Lease = {
  token: string;
  worker: string;
  expires: number;
  publishing: boolean;
};
export const leases = new Map<string, Lease>();
const active = new Map<string, AbortController>();
export async function claim(worker: string) {
  if (active.size + leases.size >= concurrency) return;
  const row = await db.get(
    "SELECT body FROM records WHERE kind='export' AND " +
      json("state") +
      "='queued' AND coalesce(" +
      json("availableAt", true) +
      ",0)<=? ORDER BY " +
      json("created", true) +
      ",id LIMIT 1",
    Date.now(),
  );
  if (!row) return;
  const job: Job = JSON.parse(String(row.body));
  const token = randomUUID();
  job.attempts = (job.attempts ?? 0) + 1;
  job.state = "rendering";
  job.started = Date.now();
  job.progress = 0;
  await jobs.save(job);
  leases.set(job.id, {
    worker,
    token,
    expires: Date.now() + leaseMs,
    publishing: false,
  });
  return { job, token, leaseMs };
}
async function retry(job: Job, permanent = false) {
  if (job.artifact) {
    void removePublished(job, job.artifact).catch((e) =>
      console.error(message(e)),
    );
    delete job.artifact;
  }
  if (permanent || (job.attempts ?? 0) >= 3) {
    job.state = "failed";
    job.error = permanent
      ? "Invalid media. Check the source and retry."
      : "Rendering failed after three attempts.";
    job.finished = Date.now();
  } else {
    job.state = "queued";
    job.availableAt = Date.now() + 500 * 2 ** ((job.attempts ?? 1) - 1);
    job.progress = 0;
  }
  await jobs.save(job);
}
export async function failAttempt(
  id: string,
  token: string,
  permanent = false,
) {
  if (leases.get(id)?.token !== token) return;
  const job = await jobs.get(id);
  if (job?.state === "rendering") await retry(job, permanent);
  leases.delete(id);
  schedule();
}
export async function reap() {
  for (const [id, l] of leases)
    if (l.expires <= Date.now()) await failAttempt(id, l.token);
}
export async function cancel(id: string) {
  const job = await jobs.get(id);
  if (job && working(job)) {
    job.state = "cancelled";
    await jobs.save(job);
    leases.delete(id);
    schedule();
  }
}
function message(e: unknown) {
  if (e instanceof MediaError) return e.message;
  console.error(e instanceof Error ? e.message : "Processing failed");
  return "Media processing failed. Check available space and storage settings, then retry.";
}
function progress(write: (pct: number) => void) {
  let last = 0;
  return (value: number) => {
    const pct = Math.floor(value * 100);
    if (pct > last) {
      write(pct);
      last = pct;
    }
  };
}
async function ingest(a: Upload, signal: AbortSignal) {
  const image = !/\.(mp4|mov)$/i.test(a.name);
  const attempt = randomUUID();
  const thumb = path(a.id, attempt + ".jpg"),
    proxy = path(a.id, attempt + (image ? ".png" : ".mp4"));
  try {
    const source = await fetchSource(a, signal);
    a.meta = await prepare(
      source,
      image,
      proxy,
      thumb,
      signal,
      progress((p) => {
        const snapshot = { ...a, progress: p };
        void serialize(() => uploads.save(snapshot)).catch((e) =>
          console.error(message(e)),
        );
      }),
    );
    await publish(a, "thumbnail.jpg", thumb, "image/jpeg", signal);
    await publish(
      a,
      preview(a),
      proxy,
      image ? "image/png" : "video/mp4",
      signal,
    );
    a.state = "ready";
    a.progress = 100;
  } catch (e) {
    a.state = "failed";
    a.error = message(e);
  } finally {
    await serialize(() => uploads.save(a));
    await clearScratch(a.id);
    if (mode === "r2") await remove(path(a.id, "source"));
  }
}
// Native imports share the global budget with distributed leases.
let pending: NodeJS.Timeout | undefined;
export function schedule() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = undefined;
    void serialize(scheduleReady).catch((e) => console.error(message(e)));
  }, 0);
}
async function scheduleReady() {
  if (active.size + leases.size >= concurrency) return;
  for (const a of (await uploads.all()).reverse()) {
    if (active.size + leases.size >= concurrency) break;
    if (a.state !== "queued" || active.has(a.id)) continue;
    const release = budget.acquire(ingestMiB);
    if (!release) {
      pending ??= setTimeout(() => {
        pending = undefined;
        schedule();
      }, 1000);
      break;
    }
    a.state = "processing";
    a.progress = 0;
    try {
      await uploads.save(a);
    } catch (error) {
      release();
      throw error;
    }
    const controller = new AbortController();
    active.set(a.id, controller);
    void ingest(a, controller.signal)
      .catch((e) => console.error(message(e)))
      .finally(() => {
        release();
        active.delete(a.id);
        schedule();
      });
  }
}

export async function recover() {
  for (const a of await uploads.all())
    if (a.state === "processing")
      await uploads.save({ ...a, state: "queued", progress: 0 });
  for (const j of await jobs.all())
    if (j.state === "rendering") {
      if (j.photoExport) {
        await removePublished(j, output(j)).catch((e) =>
          console.error(message(e)),
        );
        await remove(path(j.id, "partial.png")).catch((e) => console.error(message(e)));
        await jobs.save({
          ...j,
          state: "failed",
          error: "Photo export was interrupted. Try again.",
          finished: Date.now(),
        });
        continue;
      }
      await clearScratch(j.id).catch((e) => console.error(message(e)));
      await retry(j);
    }
  schedule();
}
