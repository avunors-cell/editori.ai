import "./environment";
import { createWriteStream, createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CapacityError,
  render,
  digest,
  MediaError,
  type Source,
} from "./media";
import type { Job, Metadata } from "../shared/contracts";
import { canClaim } from "./memory";

const {
  EDITORI_BROKER_URL: url,
  EDITORI_WORKER_TOKEN: token,
  EDITORI_WORKER_ID: worker,
} = process.env;
const idleMs = Number(process.env.EDITORI_IDLE_MS ?? 4000);
let retire = false;
process.on("message", (m) => {
  if (m === "drain") retire = true;
});
const shutdown = new AbortController();
process.on("disconnect", () => shutdown.abort());
process.on("SIGTERM", () => shutdown.abort());
function call(
  path: string,
  method: string,
  signal: AbortSignal,
  headers: Record<string, string> = {},
  body?: BodyInit,
) {
  return fetch(url + path, {
    method,
    redirect: "error",
    signal,
    headers: {
      Authorization: "Bearer " + token,
      "X-Worker": worker!,
      ...headers,
    },
    body,
    ...(body ? { duplex: "half" } : {}),
  } as RequestInit);
}
type Task = {
  job: Job;
  token: string;
  assets: { id: string; meta: Metadata }[];
  leaseMs: number;
};
async function run({ job, token: lease, assets, leaseMs }: Task) {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    shutdown.signal,
    controller.signal,
    AbortSignal.timeout(900000),
  ]);
  const prefix = "/" + job.id + "/",
    headers = { "X-Lease": lease };
  let progress = 0,
    beating = false;
  const beat = async () => {
    if (beating) return;
    beating = true;
    try {
      const r = await call(
        prefix + "heartbeat",
        "POST",
        AbortSignal.timeout(Math.min(leaseMs / 2, 5000)),
        { ...headers, "X-Progress": String(progress) },
      );
      if (!r.ok) controller.abort();
    } catch {
      controller.abort();
    } finally {
      beating = false;
    }
  };
  const timer = setInterval(beat, Math.min(750, Math.floor(leaseMs / 3)));
  let scratch;
  try {
    scratch = await mkdtemp(join(tmpdir(), "editori-render-"));
    const sources = new Map<string, Source>();
    for (const { id, meta } of assets) {
      let r = await call(prefix + "source/" + id, "GET", signal, headers);
      if (r.ok && r.headers.get("content-type")?.includes("application/json")) {
        const signed = await r.json();
        r = await fetch(signed.url, { signal, redirect: "error" });
      }
      if (!r.ok || !r.body) throw Error("Source unavailable");
      const file = join(scratch, "source-" + sources.size);
      await pipeline(Readable.fromWeb(r.body as any), createWriteStream(file), {
        signal,
      });
      if ((await digest(file)) !== meta.sha256)
        throw Error("Source checksum mismatch");
      sources.set(id, { meta, file });
    }
    const output = join(scratch, "out." + job.draft.format);
    const result = await render(
      job,
      job.draft.clips.map((c) => sources.get(c.asset)!),
      output,
      signal,
      (p) => {
        const first = progress === 0 && p > 0;
        progress = Math.min(99, Math.max(1, Math.floor(p * 100)));
        if (first) void beat();
      },
    );
    const resp = await call(
      prefix + "result",
      "PUT",
      signal,
      {
        ...headers,
        "Content-Length": String(result.bytes),
        "X-Checksum": result.sha256,
      },
      createReadStream(output) as unknown as BodyInit,
    );
    if (!resp.ok) throw Error("Result rejected: " + resp.status);
  } catch (e) {
    if (!shutdown.signal.aborted) {
      if (
        e instanceof CapacityError ||
        ["ENOMEM", "ENOSPC"].includes((e as NodeJS.ErrnoException)?.code ?? "")
      ) {
        retire = true;
        if (process.connected) process.send?.("pressure");
      }
      await call(prefix + "fail", "POST", AbortSignal.timeout(3000), {
        ...headers,
        "X-Invalid-Media": e instanceof MediaError ? "1" : "0",
      }).catch(() => {});
      if (!signal.aborted)
        console.error(
          "Render attempt failed",
          job.id,
          e instanceof Error ? e.message : "unknown",
        );
    }
  } finally {
    clearInterval(timer);
    if (scratch)
      await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
let last = Date.now();
while (!retire && !shutdown.signal.aborted && Date.now() - last < idleMs) {
  try {
    if (!canClaim()) {
      await sleep(250);
      continue;
    }
    const res = await call(
      "/claim",
      "POST",
      AbortSignal.any([shutdown.signal, AbortSignal.timeout(4000)]),
    );
    if (res.status === 204) {
      await sleep(150);
      continue;
    }
    if (!res.ok) break;
    await run(await res.json());
    last = Date.now();
  } catch (e) {
    if (!shutdown.signal.aborted)
      console.error("Worker disconnected", e instanceof Error ? e.message : "");
    break;
  }
}
if (process.connected) process.disconnect();
