import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  leaseMs,
  claim,
  leases,
  failAttempt,
  jobs,
  uploads,
  reap,
  concurrency,
  outstanding,
  schedule,
} from "./queue";
import { digest } from "./media";
import * as files from "./storage";
import { scale } from "./supervisor";
import { serialize } from "./catalogue";

export function startBroker() {
  const external = process.env.EDITORI_REMOTE_ONLY === "1";
  const port = Number(process.env.EDITORI_BROKER_PORT ?? 0);
  const token = process.env.EDITORI_WORKER_TOKEN;
  if ((port || external) && (!token || token.length < 32 || !port))
    throw Error(
      "Set a fixed broker port and a private worker token of at least 32 characters",
    );
  const secret = token || randomBytes(32).toString("hex");
  const expected = Buffer.from("Bearer " + secret);
  const api = new Hono();
  api.use("*", async (c, next) => {
    const auth = Buffer.from(c.req.header("Authorization") ?? "");
    if (
      c.req.header("Origin") ||
      auth.length !== expected.length ||
      !timingSafeEqual(auth, expected)
    )
      return c.body(null, 403);
    c.header("Cache-Control", "no-store");
    await next();
  });
  const current = (c: Context) => {
    const lease = leases.get(c.req.param("id")!);
    return lease &&
      lease.token === c.req.header("X-Lease") &&
      lease.expires > Date.now()
      ? lease
      : null;
  };
  api.get("/demand", async (c) =>
    c.json({
      limit: concurrency,
      outstanding: await outstanding(),
      running: leases.size,
      workers: [...leases.values()].map((l) => l.worker),
    }),
  );
  api.post("/claim", (c) =>
    serialize(async () => {
      const worker = c.req.header("X-Worker");
      if (!worker || !/^[a-zA-Z0-9_-]{1,90}$/.test(worker))
        return c.body(null, 400);
      const result = await claim(worker);
      if (!result) return c.body(null, 204);
      const assets = await Promise.all(
        [...new Set(result.job.draft.clips.map((x) => x.asset))].map(
          async (id) => ({ id, meta: (await uploads.get(id))?.meta }),
        ),
      );
      if (assets.some((a) => !a.meta)) {
        await failAttempt(result.job.id, result.token, true);
        return c.body(null, 204);
      }
      return c.json({ ...result, assets });
    }),
  );
  api.post("/:id/heartbeat", (c) =>
    serialize(async () => {
      const l = current(c);
      if (!l) return c.body(null, 409);
      const id = c.req.param("id");
      const pct = Number(c.req.header("X-Progress"));
      const j = (await jobs.get(id))!;
      if (Number.isInteger(pct) && pct > j.progress && pct < 100)
        await jobs.save({ ...j, progress: pct });
      l.expires = Date.now() + leaseMs;
      return c.body(null, 204);
    }),
  );
  api.post("/:id/fail", (c) =>
    serialize(async () => {
      const l = current(c);
      if (!l) return c.body(null, 409);
      await failAttempt(
        c.req.param("id"),
        l.token,
        c.req.header("X-Invalid-Media") === "1",
      );
      return c.body(null, 204);
    }),
  );
  api.get("/:id/source/:asset", async (c) => {
    const { id, asset } = c.req.param();
    if (
      !current(c) ||
      !(await jobs.get(id))?.draft.clips.some((k) => k.asset === asset)
    )
      return c.body(null, 409);
    const source = await uploads.get(asset);
    if (!source) return c.body(null, 404);
    const url = await files.signedRead(source, "source", false);
    if (url) return c.json({ url });
    c.header("Content-Type", "application/octet-stream");
    return c.body(
      Readable.toWeb(
        createReadStream(files.path(asset, "source")),
      ) as ReadableStream,
    );
  });
  api.put("/:id/result", async (c) => {
    const l = current(c),
      id = c.req.param("id");
    if (!l || l.publishing) return c.body(null, 409);
    const job = (await jobs.get(id))!;
    const sha256 = c.req.header("X-Checksum"),
      bytes = Number(c.req.header("Content-Length"));
    const body = c.req.raw.body;
    if (
      !body ||
      !sha256 ||
      !z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .safeParse(sha256).success ||
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      bytes > 2_000_000_000
    )
      return c.body(null, 400);
    if (!current(c) || l.publishing) return c.body(null, 409);
    l.publishing = true;
    const attempt = randomUUID(),
      leaf = "result-" + attempt + "." + job.draft.format;
    const temporary = files.path(id, attempt + ".partial");
    try {
      await files.folder(id);
      await pipeline(
        Readable.fromWeb(body as any),
        createWriteStream(temporary, { flags: "wx" }),
        { signal: c.req.raw.signal },
      );
      if (
        (await files.exists(temporary)) !== bytes ||
        (await digest(temporary)) !== sha256
      )
        throw Error("Output integrity mismatch");
      const candidate = await serialize(async () => {
        if (!current(c)) return false;
        // Record the candidate before uploading so restart recovery can remove an orphan.
        await jobs.save({ ...(await jobs.get(id))!, artifact: leaf });
        return true;
      });
      if (!candidate) return c.body(null, 409);
      await files.publish(
        job,
        leaf,
        temporary,
        job.draft.format === "mp4" ? "video/mp4" : "image/png",
        c.req.raw.signal,
      );
      // Publish only the pointer belonging to the still-current attempt.
      const committed = await serialize(async () => {
        if (!current(c)) return false;
        await jobs.save({
          ...job,
          artifact: leaf,
          workerHost: l.worker.split("_")[0],
          sha256,
          bytes,
          finished: Date.now(),
          state: "ready",
          progress: 100,
        });
        leases.delete(id);
        schedule();
        return true;
      });
      if (committed) return c.body(null, 204);
      await files.removePublished(job, leaf);
      return c.body(null, 409);
    } catch (e) {
      await serialize(() => failAttempt(id, l.token));
      console.error(
        "Result upload failed",
        e instanceof Error ? e.message : "unknown",
      );
      return c.body(null, 500);
    } finally {
      await files.remove(temporary);
    }
  });
  setInterval(
    () => void serialize(reap).catch(console.error),
    Math.min(1000, leaseMs / 3),
  ).unref();
  serve({ fetch: api.fetch, hostname: "127.0.0.1", port }, (address) => {
    if (!external) scale("http://127.0.0.1:" + address.port, secret);
  });
}
