import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  root,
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

mkdirSync(root, { recursive: true });
export const db = new DatabaseSync(join(root, mode + ".sqlite"));
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL)",
);
export function records<T extends { id: string; created: number }>(
  kind: string,
) {
  function decode(row: any): T {
    return JSON.parse(row.body);
  }
  return {
    get(id: string): T | undefined {
      const row = db
        .prepare("SELECT body FROM records WHERE id=? AND kind=?")
        .get(id, kind);
      return row ? decode(row) : undefined;
    },
    owned(owner: string) {
      return db
        .prepare(
          "SELECT body FROM records WHERE kind=? AND json_extract(body,'$.owner')=? ORDER BY rowid DESC",
        )
        .all(kind, owner)
        .map(decode);
    },
    all() {
      return db
        .prepare("SELECT body FROM records WHERE kind=? ORDER BY rowid DESC")
        .all(kind)
        .map(decode);
    },
    save(obj: T) {
      db.prepare(
        "INSERT INTO records VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE kind=excluded.kind",
      ).run(obj.id, kind, JSON.stringify(obj));
    },
    delete(id: string) {
      db.prepare("DELETE FROM records WHERE id=? AND kind=?").run(id, kind);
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

export const concurrency = Number(process.env.CUTROOM_CONCURRENCY ?? 2);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64)
  throw Error("CUTROOM_CONCURRENCY must be an integer from 1 to 64");
export const maxExports = Number(process.env.CUTROOM_QUEUE_LIMIT ?? 1000);
if (!Number.isInteger(maxExports) || maxExports < 1 || maxExports > 10000)
  throw Error("CUTROOM_QUEUE_LIMIT must be between 1 and 10000");
db.exec(
  `CREATE INDEX IF NOT EXISTS queue_state ON records(kind,json_extract(body,'$.state'),json_extract(body,'$.created'))`,
);
const depth = db.prepare(
  "SELECT count(*) AS n FROM records WHERE kind='export' AND json_extract(body,'$.state') IN ('queued','rendering')",
);
export const outstanding = () => Number(depth.get()!.n);
const nextJob = db.prepare(
  "SELECT body FROM records WHERE kind='export' AND json_extract(body,'$.state')='queued' AND coalesce(json_extract(body,'$.availableAt'),0)<=? ORDER BY json_extract(body,'$.created'),rowid LIMIT 1",
);
export const leaseMs = Number(process.env.CUTROOM_LEASE_MS ?? 30000);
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
export function claim(worker: string) {
  if (active.size + leases.size >= concurrency) return;
  const row = nextJob.get(Date.now());
  if (!row) return;
  const job: Job = JSON.parse(String(row.body));
  const token = randomUUID();
  job.attempts = (job.attempts ?? 0) + 1;
  job.state = "rendering";
  job.started = Date.now();
  job.progress = 0;
  jobs.save(job);
  leases.set(job.id, {
    worker,
    token,
    expires: Date.now() + leaseMs,
    publishing: false,
  });
  return { job, token, leaseMs };
}
function retry(job: Job, permanent = false) {
  if (job.artifact) {
    void removePublished(job.id, job.artifact).catch((e) =>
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
  jobs.save(job);
}
export function failAttempt(id: string, token: string, permanent = false) {
  if (leases.get(id)?.token !== token) return;
  const job = jobs.get(id);
  if (job?.state === "rendering") retry(job, permanent);
  leases.delete(id);
  schedule();
}
export function reap() {
  for (const [id, l] of leases)
    if (l.expires <= Date.now()) failAttempt(id, l.token);
}
export function cancel(id: string) {
  const job = jobs.get(id);
  if (job && working(job)) {
    job.state = "cancelled";
    jobs.save(job);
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
  a.state = "processing";
  a.progress = 0;
  uploads.save(a);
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
        a.progress = p;
        uploads.save(a);
      }),
    );
    await publish(a.id, "thumbnail.jpg", thumb, "image/jpeg", signal);
    await publish(
      a.id,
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
    uploads.save(a);
    await clearScratch(a.id);
    if (mode === "r2") await remove(path(a.id, "source"));
  }
}
// Native imports share the global budget with distributed leases.
let pending: NodeJS.Timeout | undefined;
export function schedule() {
  if (active.size + leases.size >= concurrency) return;
  for (const a of uploads.all().reverse()) {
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
    const controller = new AbortController();
    active.set(a.id, controller);
    ingest(a, controller.signal)
      .catch((e) => console.error(message(e)))
      .finally(() => {
        release();
        active.delete(a.id);
        setImmediate(schedule);
      });
  }
}
export function recover() {
  for (const a of uploads.all())
    if (a.state === "processing")
      uploads.save({ ...a, state: "queued", progress: 0 });
  for (const j of jobs.all())
    if (j.state === "rendering") {
      void clearScratch(j.id).catch((e) => console.error(message(e)));
      retry(j);
    }
  schedule();
}
