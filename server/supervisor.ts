import { fork, type ChildProcess } from "node:child_process";
import { hostname } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { budget, workerMiB, availableMiB } from "./memory";

export async function scale(url: string, token: string) {
  const max = Number(process.env.EDITORI_NODE_LIMIT ?? 4);
  if (!Number.isInteger(max) || max < 1 || max > 64)
    throw Error("Invalid EDITORI_NODE_LIMIT");
  const idle = Number(process.env.EDITORI_IDLE_MS ?? 4000);
  if (!Number.isInteger(idle) || idle < 1000 || idle > 300000)
    throw Error("EDITORI_IDLE_MS must be 1000 to 300000");
  const children = new Set<ChildProcess>();
  const host = createHash("sha256")
    .update(hostname())
    .digest("hex")
    .slice(0, 12);
  const node = host + "_" + randomUUID().slice(0, 20);
  const log = (event: string) => {
    if (process.env.EDITORI_POOL_LOG === "1")
      console.log(
        JSON.stringify({
          node,
          event,
          count: children.size,
          time: Date.now(),
          availableMiB: availableMiB(),
        }),
      );
  };
  let retry = 250;
  let resumeAt = 0;
  let waiting = false;
  function reduceLoad() {
    resumeAt = Date.now() + 5000;
    log("pressure");
    // Stop taking new work without interrupting healthy encodes.
    for (const child of children)
      if (child.connected) child.send("drain", () => {});
  }
  log("start");
  while (true) {
    try {
      const r = await fetch(url + "/demand", {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(4000),
        redirect: "error",
      });
      if (!r.ok) throw Error("Broker returned " + r.status);
      const d = await r.json();
      const local = d.workers.filter((name: string) =>
        name.startsWith(node),
      ).length;
      const desired = Math.min(
        Date.now() < resumeAt ? 0 : Date.now() < resumeAt + 30000 ? 1 : max,
        local + Math.max(0, Math.min(d.limit, d.outstanding) - d.running),
      );
      while (children.size < desired) {
        const release = budget.acquire(workerMiB);
        if (!release) {
          if (!waiting) log("memory-wait");
          waiting = true;
          break;
        }
        waiting = false;
        let child: ChildProcess;
        try {
          child = fork(new URL("./worker.ts", import.meta.url), [], {
            execArgv: ["--import", "tsx"],
            windowsHide: true,
            env: {
              ...process.env,
              EDITORI_BROKER_URL: url,
              EDITORI_WORKER_TOKEN: token,
              EDITORI_WORKER_ID: node + "_" + randomUUID(),
              R2_SECRET_ACCESS_KEY: undefined,
              R2_ACCESS_KEY_ID: undefined,
              GEMINI_API_KEY: undefined,
              OPENROUTER_API_KEY: undefined,
              CLERK_SECRET_KEY: undefined,
              EDITORI_DATABASE_URL: undefined,
              EDITORI_PROXY_TOKEN: undefined,
            },
          });
        } catch (error) {
          release();
          throw error;
        }
        children.add(child);
        child.on("message", (m) => {
          if (m === "pressure") reduceLoad();
        });
        log("spawn");
        child.on("error", (e) =>
          console.error("Worker unavailable", e.message),
        );
        child.once("close", () => {
          release();
          children.delete(child);
          log("exit");
        });
      }
      retry = 250;
    } catch (e) {
      if (retry === 250)
        console.error(
          "Worker pool cannot reach the broker",
          e instanceof Error ? e.message : "",
        );
      retry = Math.min(10000, retry * 2);
    }
    await sleep(retry);
  }
}
