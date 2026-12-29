import "../server/environment.ts";
import { createServer } from "node:net";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { tmpdir, hostname, cpus } from "node:os";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { digest } from "../server/media.ts";
import { availableMiB } from "../server/memory.ts";
import assert from "node:assert/strict";
const cloud = process.argv.includes("--cloud"),
  minute = cloud || process.argv.includes("--minute");
if (
  cloud &&
  (!process.env.EDITORI_BROKER_PORT ||
    !(process.env.EDITORI_WORKER_TOKEN?.length >= 32))
)
  throw Error(
    "Set a dedicated benchmark broker port and private token in .env.benchmark.",
  );
const root = mkdtempSync(join(tmpdir(), "editori-users-"));
const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
socket.close();
const base = "http://127.0.0.1:" + port + "/v1";
const env = {
  ...process.env,
  EDITORI_DATA: root,
  EDITORI_PORT: String(port),
  EDITORI_CONCURRENCY: "4",
  EDITORI_NODE_LIMIT: "4",
  EDITORI_POOL_LOG: minute ? "1" : "0",
  EDITORI_ACTIVE_LIMIT: "1",
  EDITORI_VIDEO_LIMIT: minute ? "3" : "1",
  EDITORI_FRAME_LIMIT: "1",
  EDITORI_STORAGE_BYTES: minute ? "500000000" : "2000000",
  EDITORI_UPLOAD_LIMIT: "2",
  EDITORI_QUEUE_LIMIT: "1000",
  EDITORI_REMOTE_ONLY: cloud ? "1" : "0",
};
if (!cloud) {
  delete env.EDITORI_BROKER_PORT;
  delete env.EDITORI_WORKER_TOKEN;
}
for (const key of Object.keys(env))
  if (key.startsWith("R2_") || key === "EDITORI_R2_SIMULATOR") delete env[key];
const hash = (b) => createHash("sha256").update(b).digest("hex");
let suite;
const ff = (...args) =>
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-filter_threads",
      "2",
      "-threads",
      "2",
      ...args,
    ],
    { windowsHide: true },
  );
async function http(
  user,
  path,
  body,
  status = 200,
  method = body ? "POST" : "GET",
  extra = {},
) {
  const headers = {
    "X-Editori": "1",
    ...(user.cookie ? { Cookie: user.cookie } : {}),
    ...extra,
  };
  const binary = Buffer.isBuffer(body);
  if (body && !binary) headers["Content-Type"] = "application/json";
  const r = await fetch(base + path, {
    headers,
    method,
    body: binary ? body : body ? JSON.stringify(body) : undefined,
  });
  if (r.status !== status)
    throw Error(
      path +
        " expected " +
        status +
        " got " +
        r.status +
        " " +
        (await r.text()).slice(0, 140),
    );
  if (r.ok && path.startsWith("/auth/") && r.headers.has("set-cookie")) {
    const cookie = r.headers.get("set-cookie");
    if (path !== "/auth/logout") {
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /SameSite=Strict/i);
      user.cookie = cookie.split(";")[0];
    }
  }
  if (r.status === 204) return;
  if (r.headers.get("content-type")?.includes("application/json"))
    return r.json();
  return Buffer.from(await r.arrayBuffer());
}
async function account(i) {
  const u = { name: "tester" + i, password: randomUUID() };
  const { id } = await http(u, "/auth/register", u);
  return { ...u, id };
}
const editFor = (asset, start = 0) => ({
  format: "mp4",
  size: minute ? 1080 : 720,
  ratio: "16:9",
  clips: [
    { asset, start, frames: minute ? 1800 : 30, fit: "contain", mute: false },
  ],
});
async function submit(u, edit, status = 202, id = randomUUID()) {
  return http(u, "/exports", { id, edit }, status);
}
async function prepare(user, data) {
  const size = 8 * 1024 ** 2,
    parts = [],
    id = randomUUID();
  for (let n = 0; n < data.length; n += size)
    parts.push(data.subarray(n, n + size));
  const meta = {
    name: "test.mp4",
    id,
    bytes: data.length,
    fingerprint: hash(parts.map(hash).join("")),
  };
  await http(user, "/uploads", meta);
  for (const [i, chunk] of parts.entries())
    await http(
      user,
      "/uploads/" + id + "/parts/" + (i + 1),
      chunk,
      204,
      "PUT",
      { "X-Part-Digest": hash(chunk) },
    );
  await http(user, "/uploads/" + id + "/complete", {}, 202);
  const t = Date.now();
  for (;;) {
    const a = (await http(user, "/library")).assets.find((a) => a.id === id);
    assert.notEqual(a.state, "failed");
    if (a.state === "ready") return meta;
    assert(Date.now() - t < 300000);
    await sleep(300);
  }
}
async function wait(u, id) {
  const start = Date.now();
  while (Date.now() - start < 900000) {
    const j = await http(u, "/exports/" + id);
    if (j.state === "ready") return j;
    if (j.state === "failed") throw Error(j.error);
    await sleep(200);
  }
  throw Error("Timed out waiting for workers");
}
async function protect(a, b, data) {
  assert.match(a.cookie, /^editori_sid=/);
  const legacy = { cookie: a.cookie.replace("editori_sid=", "cutroom_sid=") };
  assert.equal((await http(legacy, "/auth/session")).id, a.id);
  await http({}, "/library", null, 401);
  await http({}, "/auth/login", { name: a.name, password: randomUUID() }, 401);
  await http(
    {},
    "/auth/register",
    { name: a.name.toUpperCase(), password: randomUUID() },
    409,
  );
  const meta = await prepare(a, data),
    id = meta.id;
  const bAsset = await prepare(b, data);
  assert.notEqual(bAsset.id, id);
  assert.deepEqual(
    (await http(b, "/library")).assets.map((x) => x.id),
    [bAsset.id],
  );
  await http(b, "/library", null, 401, "GET", { "X-Workspace": a.id });
  await http(b, "/uploads", meta, 404);
  await http(b, "/uploads", { ...meta, id: id.toUpperCase() }, 404);
  await http(b, "/uploads/" + id + "/parts/1", {}, 404);
  await http(b, "/uploads/" + id + "/complete", {}, 404);
  await http(b, "/assets/" + id, null, 404, "DELETE");
  for (const kind of ["thumbnail", "preview"])
    await http(b, "/assets/" + id + "/" + kind, null, 404);
  await http(a, "/uploads", { ...meta, id: randomUUID(), bytes: 2000000 }, 413);
  const edit = editFor(id);
  const prompt = { prompt: "Mute this clip", edit, selected: 0, frame: 0 };
  await http({}, "/ai/edit", prompt, 401);
  await http(b, "/ai/edit", prompt, 404);
  await http(a, "/ai/edit", { ...prompt, selected: 5 }, 422);
  await http(a, "/ai/edit", prompt, 503);
  await http(a, "/draft", edit, 204);
  await http(b, "/draft", edit, 404);
  assert.equal((await http(b, "/auth/session")).draft, null);
  await submit(b, edit, 404);
  const cancelled = await submit(a, edit);
  await http(b, "/exports/" + cancelled.id + "/cancel", {}, 404);
  await http(a, "/exports/" + cancelled.id + "/cancel", {});
  assert.equal((await http(a, "/library")).usage.mp4, 0);
  const attempts = await Promise.allSettled([submit(a, edit), submit(a, edit)]);
  const accepted = attempts.filter((r) => r.status === "fulfilled");
  assert.equal(accepted.length, 1);
  assert.match(
    attempts.find((r) => r.status === "rejected").reason.message,
    /got 429/,
  );
  const job = accepted[0].value;
  await submit(a, edit, 200, job.id);
  await wait(a, job.id);
  await http(b, "/exports/" + job.id, null, 404);
  await submit(b, job.draft, 404, job.id.toUpperCase());
  await http(b, "/exports/" + job.id + "/download", null, 404);
  await http(b, "/exports/" + job.id, null, 404, "DELETE");
  await http(a, "/exports/" + job.id, null, 204, "DELETE");
  await submit(a, edit, 429);
  assert.equal((await http(a, "/library")).usage.mp4, 1);
  assert.equal((await http(b, "/library")).usage.mp4, 0);
  const png = {
    ...edit,
    format: "png",
    clips: [{ ...edit.clips[0], frames: 1 }],
  };
  const image = await submit(a, png);
  await wait(a, image.id);
  await submit(a, png, 429);
  assert.equal((await http(a, "/library")).usage.png, 1);
  const bJob = await submit(b, editFor(bAsset.id));
  await wait(b, bJob.id);
  await http(a, "/exports/" + bJob.id + "/download", null, 404);
  await http(a, "/auth/logout", {}, 204);
  await http(a, "/library", null, 401);
  await http(a, "/auth/login", { name: a.name, password: a.password });
  assert.deepEqual((await http(a, "/auth/session")).draft, edit);
  const projects = (await http(a, "/projects")).projects;
  assert.equal(projects.length, 1);
  assert.equal(projects[0].mode, "video");
  await http(a, "/assets/" + id, null, 409, "DELETE");
  await http(a, "/projects/" + projects[0].id, null, 204, "DELETE");
  await http(a, "/assets/" + id, null, 204, "DELETE");
  assert.equal((await http(a, "/library")).usage.bytes, 0);
  console.log(
    "passed authentication, session revocation, workspace ownership, draft persistence, concurrent limits, cancellation, deletion and storage release",
  );
}
async function benchmark(users, data) {
  const inputs = [];
  for (const user of users) {
    inputs.push(await prepare(user, data));
    console.log("Ready", inputs.length, "available MiB", availableMiB());
  }
  const started = Date.now();
  const startAvailableMiB = availableMiB();
  const jobs = await Promise.all(
    users.map(async (u, i) => {
      const j = await submit(u, editFor(inputs[i].id, i));
      return wait(u, j.id);
    }),
  );
  const wallMs = Math.max(...jobs.map((j) => j.finished)) - started;
  const hosts = new Set(jobs.map((j) => j.workerHost));
  if (cloud)
    assert(
      hosts.size >= 2 && !hosts.has(hash(hostname()).slice(0, 12)),
      "Expected at least two different external worker hosts",
    );
  assert(!hosts.has(undefined));
  for (const [i, j] of jobs.entries()) {
    const path = join(root, "out" + i + ".mp4");
    const r = await fetch(base + "/exports/" + j.id + "/download", {
      headers: { Cookie: users[i].cookie, "X-Editori": "1" },
    });
    assert.equal(r.status, 200);
    await pipeline(r.body, createWriteStream(path));
    assert.equal(await digest(path), j.sha256);
    const tracks = JSON.parse(
      execFileSync(
        process.env.FFPROBE_PATH || "ffprobe",
        ["-v", "error", "-show_streams", "-of", "json", path],
        { windowsHide: true },
      ),
    ).streams;
    assert(
      tracks.some(
        (s) =>
          s.codec_name === "h264" &&
          +s.nb_frames === 1800 &&
          s.width === 1920 &&
          s.height === 1080,
      ),
    );
    assert(
      tracks.some(
        (s) => s.codec_name === "aac" && Math.abs(+s.duration - 60) < 1 / 30,
      ),
    );
    ff("-i", path, "-f", "null", "-");
    assert.equal((await http(users[i], "/library")).usage.mp4, 1);
  }
  const result = {
    started: new Date(started).toISOString(),
    execution: cloud ? "external workers" : "local",
    cpu: cloud ? undefined : cpus()[0].model.trim(),
    accounts: users.length,
    workerHostCount: hosts.size,
    sourceBytes: data.length,
    verified: jobs.length,
    coordinatorStartAvailableMiB: startAvailableMiB,
    peakConcurrentSuccessfulAttempts: Math.max(
      ...jobs.map(
        ({ started }) =>
          jobs.filter((j) => j.started <= started && started < j.finished)
            .length,
      ),
    ),
    retries: jobs.reduce((sum, j) => sum + j.attempts - 1, 0),
    wallMs,
    perMinute: (jobs.length * 60000) / wallMs,
    rows: jobs.map((j) => ({
      workerHost: j.workerHost,
      queueMs: j.started - j.created,
      renderMs: j.finished - j.started,
      readyMs: j.finished - started,
      bytes: j.bytes,
      attempts: j.attempts,
    })),
  };
  writeFileSync(
    cloud ? "minute-external.json" : "minute-workspaces.json",
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(result);
}
try {
  const f = join(root, "input.mp4");
  const duration = minute ? 61 : 2;
  console.log("Generating synthetic input for", minute ? 4 : 2, "accounts");
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=" +
      (minute ? "1920x1080" : "640x360") +
      ":rate=30:duration=" +
      duration,
    "-f",
    "lavfi",
    "-i",
    "sine=f=880:r=48000:d=" + duration,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-threads",
    "4",
    "-crf",
    "23",
    "-c:a",
    "aac",
    f,
  );
  delete env.GEMINI_API_KEY;
  delete env.OPENROUTER_API_KEY;
  suite = spawn(process.execPath, ["--import", "tsx", "server/main.ts"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  await Promise.race([
    once(suite.stdout, "data"),
    once(suite, "exit").then(() => {
      throw Error("service unavailable");
    }),
  ]);
  if (minute) suite.stdout.pipe(process.stdout, { end: false });
  const users = [];
  for (let i = 0; i < (minute ? 4 : 2); i++) users.push(await account(i));
  if (minute) await benchmark(users, readFileSync(f));
  else await protect(...users, readFileSync(f));
} finally {
  if (suite && suite.exitCode === null && !suite.signalCode) {
    const done = once(suite, "exit");
    suite.kill();
    await done;
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
