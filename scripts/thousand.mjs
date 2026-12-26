import "../server/environment.ts";
import { testSession } from "./test-session.mjs";
import { createServer } from "node:net";
import { once } from "node:events";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { cpus, tmpdir, totalmem } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const faults = process.argv.includes("--faults");
const smoke = process.argv.includes("--smoke");
const count = faults ? 4 : smoke ? 12 : 1000;
const root = mkdtempSync(join(tmpdir(), "editori-load-"));
const ports = await Promise.all(
  [0, 1].map(async () => {
    const s = createServer();
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return s;
  }),
);
const [port, broker] = ports.map((s) => s.address().port);
for (const p of ports) p.close();
const secret = randomBytes(32).toString("hex");
const brokerURL = "http://127.0.0.1:" + broker;
const env = {
  ...process.env,
  EDITORI_PORT: String(port),
  EDITORI_DATA: root,
  EDITORI_BROKER_PORT: String(broker),
  EDITORI_BROKER_URL: brokerURL,
  EDITORI_WORKER_TOKEN: secret,
  EDITORI_REMOTE_ONLY: "1",
  EDITORI_CONCURRENCY: "4",
  EDITORI_NODE_LIMIT: "2",
  EDITORI_QUEUE_LIMIT: String(count),
  EDITORI_ACTIVE_LIMIT: String(count),
  EDITORI_VIDEO_LIMIT: "1200",
  EDITORI_POOL_LOG: "1",
  EDITORI_IDLE_MS: "2500",
  EDITORI_LEASE_MS: "30000",
};
if (faults) env.EDITORI_LEASE_MS = "2200";
for (const key of Object.keys(env))
  if (key.startsWith("R2_") || key === "EDITORI_R2_SIMULATOR") delete env[key];
process.env.EDITORI_PORT = String(port);
const { api, request, upload } = await import("../app/client.ts");
const children = [],
  events = [];
function launch(entry) {
  const p = spawn(process.execPath, ["--import", "tsx", entry], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  children.push(p);
  return p;
}
const benchFile = "distributed-results.json";
const summary = (values) => {
  const v = [...values].sort((a, b) => a - b);
  const q = (p) => v[Math.ceil(p * v.length) - 1];
  return { min: v[0], p50: q(0.5), p95: q(0.95), p99: q(0.99), max: v.at(-1) };
};
const ff = (...args) =>
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-nostdin", "-v", "error", "-xerror", ...args],
    { windowsHide: true },
  );
async function pool() {
  const p = launch("server/pool.ts");
  let pending = "";
  p.stdout.on("data", (data) => {
    const lines = (pending + data.toString()).split("\n");
    pending = lines.pop();
    for (const line of lines)
      if (line.startsWith("{")) events.push(JSON.parse(line));
  });
}
const demand = async () =>
  (
    await fetch(brokerURL + "/demand", {
      headers: { Authorization: "Bearer " + secret },
    })
  ).json();
try {
  const server = launch("server/main.ts");
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw Error("media server exited");
    }),
    sleep(20000, undefined, { ref: false }).then(() => {
      throw Error("timeout");
    }),
  ]);
  assert.equal((await fetch(brokerURL + "/demand")).status, 403);
  await testSession(api)();
  assert.equal((await request("/library")).storage, "disk");
  const src = join(root, "source.mp4");
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1280x720:rate=30:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=f=440:r=48000:d=2",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-c:a",
    "aac",
    src,
  );
  const source = await upload(
    new File([readFileSync(src)], "motion.mp4"),
    [],
    new AbortController().signal,
    () => {},
  );
  for (;;) {
    const asset = (await request("/library")).assets[0];
    if (asset.state === "ready") break;
    assert.notEqual(asset.state, "failed");
    await sleep(100);
  }
  if (faults) {
    const { testFailures } = await import("./failure-tests.mjs");
    await testFailures({ source, request, api, brokerURL, secret });
    env.EDITORI_TEST_MARKER = join(root, "inject-once");
    env.NODE_OPTIONS =
      "--import=" + new URL("./pressure-fixture.mjs", import.meta.url).href;
    env.EDITORI_NODE_LIMIT = "1";
    await pool();
    const id = randomUUID();
    await request("/exports", {
      id,
      edit: {
        ratio: "16:9",
        size: 720,
        format: "mp4",
        clips: [
          { asset: source, start: 0, frames: 30, fit: "contain", mute: false },
        ],
      },
    });
    const deadline = Date.now() + 45000;
    while (!events.some((e) => e.event === "memory-wait")) {
      assert(Date.now() < deadline, "expected memory backpressure");
      await sleep(100);
    }
    const pending = await request("/exports/" + id);
    assert.equal(pending.state, "queued");
    assert.equal(pending.attempts ?? 0, 0);
    assert(!events.some((e) => e.event === "spawn"));
    writeFileSync(env.EDITORI_TEST_MARKER + ".released", "resume");
    console.log("passed low memory admission without a worker or lease");
    while (true) {
      const j = await request("/exports/" + id);
      assert(
        Date.now() < deadline && j.state !== "failed",
        "pressure retry failed",
      );
      if (j.state === "ready") {
        assert.equal(j.attempts, 2);
        const pause = events.find((e) => e.event === "pressure");
        assert(
          pause && j.started >= pause.time + 4900,
          "worker pool did not back off",
        );
        console.log(
          "passed simulated encoder memory failure, pool backoff and successful retry",
        );
        break;
      }
      await sleep(150);
    }
  } else {
    await pool();
    await pool();
    const waitFor = async (fn) => {
      const t = Date.now();
      while (!fn()) {
        assert(Date.now() - t < 30000, "Pool startup or shutdown timed out");
        await sleep(100);
      }
    };
    await waitFor(() => events.filter((e) => e.event === "start").length === 2);
    const started = Date.now();
    const submissions = Array.from({ length: count }, (_, i) => ({
      id: randomUUID(),
      edit: {
        ratio: "16:9",
        size: 720,
        format: "mp4",
        clips: [
          {
            asset: source,
            start: i % 31,
            frames: 30,
            fit: "contain",
            mute: false,
          },
        ],
      },
    }));
    // One logical client per request, released together. Record client latency including local socket scheduling.
    const acknowledgements = await Promise.all(
      submissions.map(async (item) => {
        const t = Date.now();
        const job = await request("/exports", item);
        assert.equal(job.id, item.id);
        return Date.now() - t;
      }),
    );
    const admissionMs = summary(acknowledgements);
    console.log("accepted", count, admissionMs);
    const ids = new Set(submissions.map((s) => s.id));
    const seen = new Set();
    let peak = 0,
      peakQueued = 0,
      last = -1,
      jobs;
    const timeline = [];
    for (;;) {
      assert(Date.now() - started < 3600000, "Queue timeout");
      const state = await demand();
      for (const w of state.workers) seen.add(w);
      peak = Math.max(peak, state.running);
      peakQueued = Math.max(peakQueued, state.outstanding - state.running);
      const done = count - state.outstanding;
      if (last !== Math.floor(done / 50) || !state.outstanding) {
        const sample = {
          elapsedMs: Date.now() - started,
          done,
          running: state.running,
          waiting: state.outstanding - state.running,
        };
        timeline.push(sample);
        console.log(JSON.stringify(sample));
        last = Math.floor(done / 50);
      }
      if (!state.outstanding) break;
      await sleep(400);
    }
    jobs = (await request("/library")).jobs;
    assert.equal(jobs.length, count);
    assert.equal(new Set(jobs.map((j) => j.id)).size, count);
    const ready = jobs.filter((j) => j.state === "ready");
    const finished = Math.max(...jobs.map((j) => j.finished));
    let verified = 0;
    for (const j of ready) {
      assert(ids.has(j.id));
      const r = await fetch(api + "/exports/" + j.id + "/download");
      assert.equal(r.status, 200);
      const buf = Buffer.from(await r.arrayBuffer());
      assert.equal(buf.length, j.bytes);
      assert.equal(createHash("sha256").update(buf).digest("hex"), j.sha256);
      if (verified % 100 === 0 || verified === ready.length - 1) {
        const file = join(root, "sample.mp4");
        writeFileSync(file, buf);
        ff("-i", file, "-f", "null", "-");
      }
      verified++;
    }
    const ends = () =>
      events.filter((e) => e.event === "spawn").length ===
      events.filter((e) => e.event === "exit").length;
    await waitFor(ends);
    const result = {
      started: new Date(started).toISOString(),
      cpu: cpus()[0].model.trim(),
      logical: cpus().length,
      ram: totalmem(),
      node: process.version,
      storage: "disk",
      hosts: 1,
      supervisors: 2,
      maxWorkers: 4,
      video: "1 second H.264 720p30 + AAC",
      submitted: count,
      accepted: acknowledgements.length,
      verified,
      failed: count - verified,
      attempts: jobs.reduce((n, j) => n + j.attempts, 0),
      peak,
      peakQueued,
      distinctWorkersObserved: seen.size,
      activePoolsObserved: new Set(
        [...seen].map((s) => s.split("_").slice(0, -1).join("_")),
      ).size,
      admissionMs,
      waitMs: summary(ready.map((j) => j.started - j.created)),
      renderMs: summary(ready.map((j) => j.finished - j.started)),
      endToEndMs: summary(ready.map((j) => j.finished - started)),
      drainMs: finished - started,
      exportsPerMinute: (verified * 60000) / (finished - started),
      timeline,
      events,
    };
    console.log(
      JSON.stringify({
        ...result,
        events: events.length,
        timeline: timeline.length,
      }),
    );
    assert.equal(result.verified, count);
    assert.equal(result.peak, 4);
    assert.equal(result.activePoolsObserved, 2);
    if (!smoke)
      writeFileSync(benchFile, JSON.stringify(result, null, 2) + "\n");
  }
} finally {
  for (const p of children.reverse())
    if (p.exitCode === null && !p.signalCode) {
      const closed = once(p, "exit");
      p.kill();
      await closed;
    }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
