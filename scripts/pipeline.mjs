import "../server/environment.ts";
import { testSession } from "./test-session.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir, cpus, release, totalmem } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:net";

const bench = process.argv.includes("--benchmark");
const concurrent = process.argv.includes("--concurrent");
const live = process.argv.includes("--r2-live");
const localR2 = process.argv.includes("--r2-local");
const useR2 = live || localR2;
const storage = live ? "r2-live" : localR2 ? "r2-local" : "disk";
if (
  live &&
  (!["ACCOUNT_ID", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY", "BUCKET"].every(
    (k) => process.env["R2_" + k],
  ) ||
    localR2 ||
    process.env.EDITORI_R2_SIMULATOR)
)
  throw Error("Live tests require all four R2 settings and no simulator.");
let simulator;
const webPort = live ? process.env.PORT || "3000" : "3001";
let slots = 1;
const root = mkdtempSync(join(tmpdir(), "editori-suite-"));
const file = (x) => join(root, x);
const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
process.env.EDITORI_PORT = String(socket.address().port);
socket.unref();
const { api, upload, request } = await import("../app/client.ts");
const signIn = testSession(api);
const { PART } = await import("../shared/contracts.ts");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const ff = (...args) =>
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-v", "error", "-nostdin", "-xerror", ...args],
    { windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 ** 2 },
  );
const probe = (f) =>
  JSON.parse(
    execFileSync(
      process.env.FFPROBE_PATH || "ffprobe",
      ["-v", "error", "-show_streams", "-show_format", "-of", "json", f],
      { windowsHide: true },
    ),
  ).streams;
const now = () => performance.now();
const elapsed = (t) => Math.round(now() - t);
const rows = [],
  sources = [];
let server;
async function start() {
  const env = { ...process.env, EDITORI_DATA: root, PORT: webPort };
  env.EDITORI_CONCURRENCY = String(slots);
  env.EDITORI_QUEUE_LIMIT = "4";
  env.EDITORI_VIDEO_LIMIT = "100";
  env.EDITORI_ACTIVE_LIMIT = "6";
  env.EDITORI_FRAME_LIMIT = "100";
  delete env.EDITORI_WORKER_TOKEN;
  delete env.EDITORI_BROKER_PORT;
  delete env.EDITORI_REMOTE_ONLY;
  env.EDITORI_NODE_LIMIT = String(slots);
  if (!live) {
    for (const k of Object.keys(env))
      if (k.startsWith("R2_") || k === "EDITORI_R2_SIMULATOR") delete env[k];
  }
  if (localR2) {
    if (!simulator) {
      const { Miniflare, convertV4MiniflareOptions } =
        await import("miniflare");
      const config = await convertV4MiniflareOptions({
        host: "127.0.0.1",
        port: 0,
        cf: false,
        modules: true,
        compatibilityDate: "2026-12-01",
        script:
          "export default {fetch(){return new Response(null,{status:404})}}",
        r2Buckets: {
          MEDIA: {
            id: "editori-test",
            s3Credentials: {
              accessKeyId: "local-key",
              secretAccessKey: "local-secret",
            },
          },
        },
      });
      simulator = new Miniflare({ ...config, logRequests: false });
    }
    Object.assign(env, {
      R2_ACCOUNT_ID: "local",
      R2_ACCESS_KEY_ID: "local-key",
      R2_SECRET_ACCESS_KEY: "local-secret",
      R2_BUCKET: "editori-test",
      EDITORI_R2_SIMULATOR:
        (await simulator.ready).origin + "/cdn-cgi/local/r2/s3",
    });
  }
  // Keep the API port reserved while the local storage simulator binds its own sockets.
  if (socket.listening) {
    const released = once(socket, "close");
    socket.close();
    await released;
  }
  server = spawn(process.execPath, ["--import", "tsx", "server/main.ts"], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((ok, fail) => {
    const timer = setTimeout(
      () => fail(Error("Server startup timed out")),
      20000,
    );
    server.stdout.on("data", (chunk) => {
      if (chunk.toString().includes(api.slice(0, -3))) {
        clearTimeout(timer);
        ok();
      }
    });
    server.once("exit", () => {
      clearTimeout(timer);
      fail(Error("Test server exited"));
    });
  });
  await signIn();
  const library = await request("/library");
  assert.equal(library.storage, useR2 ? "r2" : "disk");
  assert.equal(library.concurrency, slots);
  const origin = "http://127.0.0.1:" + webPort;
  const preflight = await fetch(api + "/uploads", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,x-editori",
    },
  });
  assert.equal(preflight.status, 204);
  assert.match(
    preflight.headers.get("access-control-allow-headers"),
    /x-editori/i,
  );
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  const other = await fetch(api + "/library", {
    headers: {
      Origin: "http://127.0.0.1:" + (webPort === "3000" ? "3001" : "3000"),
    },
  });
  assert.equal(other.status, 403);
}
async function stop() {
  if (server && server.exitCode === null && !server.signalCode) {
    const done = once(server, "exit");
    server.kill();
    await done;
  }
}
async function poll(group, id, terminal = ["ready", "failed", "cancelled"]) {
  const t = now();
  do {
    const obj = (await request("/library"))[group].find((x) => x.id === id);
    assert(obj, "Missing " + group + " item");
    if (terminal.includes(obj.state)) return obj;
    await sleep(50);
  } while (elapsed(t) < 300000);
  throw Error("Timeout for " + id);
}
async function ingest(name, expectFailure = false, existing = []) {
  const bytes = readFileSync(file(name));
  const t = now();
  const id = await upload(
    new File([bytes], name),
    existing,
    new AbortController().signal,
    () => {},
  );
  const uploadMs = elapsed(t);
  const a = await poll("assets", id);
  if (expectFailure) {
    assert.equal(a.state, "failed");
    return a;
  }
  assert.equal(a.state, "ready", name + ": " + a.error);
  const prepareMs = elapsed(t) - uploadMs;
  assert.equal(a.meta.sha256, hash(bytes));
  const prefix = api + "/assets/" + id;
  const thumb = await fetch(prefix + "/thumbnail");
  assert.equal(thumb.status, 200);
  assert.equal((await thumb.arrayBuffer()).byteLength > 100, true);
  const preview = prefix + "/preview";
  const range = await fetch(preview, { headers: { Range: "bytes=0-31" } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 32);
  const head = await fetch(preview, { method: "HEAD" });
  assert.equal(head.status, 200);
  const res = await fetch(preview);
  const data = Buffer.from(await res.arrayBuffer());
  assert.equal(data.length, Number(head.headers.get("content-length")));
  writeFileSync(file("proxy"), data);
  ff("-i", file("proxy"), "-f", "null", "-");
  const entry = {
    name,
    bytes: a.bytes,
    uploadMs,
    prepareMs,
    proxyBytes: data.length,
  };
  sources.push(entry);
  console.log("ready", JSON.stringify(entry));
  return a;
}
function clip(a, frames, start = 0, fit = "contain", mute = false) {
  return { asset: a.id, frames, start, fit, mute };
}
function edit(clips, size = 720, ratio = "16:9", format = "mp4") {
  return { clips, size, ratio, format };
}
const submit = (edit, id = randomUUID()) => request("/exports", { id, edit });
async function checkRender(label, edit, audio = false, inspect) {
  const t = now(),
    job = await submit(edit);
  const j = await poll("jobs", job.id);
  const renderMs = elapsed(t);
  assert.equal(j.state, "ready", label + ": " + j.error);
  const down = now();
  const resp = await fetch(api + "/exports/" + j.id + "/download");
  assert.equal(resp.status, 200);
  assert.match(
    resp.headers.get("content-disposition"),
    /attachment; filename="editori-/,
  );
  if (useR2)
    assert(new URL(resp.url).pathname.includes("/editori/" + j.id + "/"));
  const buffer = Buffer.from(await resp.arrayBuffer()),
    downloadMs = elapsed(down);
  assert.equal(j.bytes, buffer.length);
  assert.equal(j.sha256, hash(buffer));
  const output = file("out." + edit.format);
  writeFileSync(output, buffer);
  const tracks = probe(output),
    v = tracks.find((s) => s.codec_type === "video"),
    a = tracks.find((s) => s.codec_type === "audio");
  const frames = edit.clips.reduce((total, c) => total + c.frames, 0);
  assert.equal(
    v.width,
    edit.ratio === "16:9" ? (edit.size * 16) / 9 : edit.size,
  );
  assert.equal(
    v.height,
    edit.ratio === "9:16" ? (edit.size * 16) / 9 : edit.size,
  );
  assert.equal(Boolean(a), audio);
  assert.equal(v.codec_name, edit.format === "png" ? "png" : "h264");
  if (edit.format === "mp4") {
    assert.equal(v.avg_frame_rate, "30/1");
    assert.equal(
      +v.nb_frames,
      frames,
      label + " actual frames " + v.nb_frames + " expected " + frames,
    );
    if (a) {
      assert.equal(a.codec_name, "aac");
      assert.equal(+a.sample_rate, 48000);
      assert(Math.abs(+a.duration - frames / 30) <= 1 / 30);
    }
  }
  ff("-i", output, "-f", "null", "-");
  inspect?.(output);
  const row = {
    label,
    frames,
    renderMs,
    downloadMs,
    bytes: j.bytes,
    fps: +((frames * 1000) / renderMs).toFixed(2),
  };
  console.log("passed", JSON.stringify(row));
  rows.push(row);
  unlinkSync(output);
  await request("/exports/" + j.id, undefined, "DELETE");
}
async function verifyCuts(photo) {
  ff(
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=640x360:r=24:d=2",
    "-f",
    "lavfi",
    "-i",
    "sine=f=750:r=48000:d=2",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    file("tone.mov"),
  );
  const blue = await ingest("tone.mov");
  const captioned = {
    ...clip(blue, 24, 15),
    captions: [{ start: 21, end: 30, text: "A visible caption" }],
  };
  await checkRender(
    "Timed captions after a cut",
    edit([clip(photo, 6), captioned], 720),
    true,
    (output) => {
      const samples = ff(
        "-i",
        output,
        "-vf",
        "crop=960:220:160:480,scale=320:74",
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
        "-",
      );
      const bright = (n) =>
        samples.subarray(n * 320 * 74, (n + 1) * 320 * 74).some((v) => v > 180);
      for (const n of [11, 12, 20, 21])
        assert.equal(
          bright(n),
          n >= 12 && n < 21,
          "Caption boundary at frame " + n,
        );
    },
  );
  await checkRender(
    "Captioned frame",
    edit(
      [
        {
          ...captioned,
          start: 21,
          frames: 1,
          captions: [{ start: 21, end: 22, text: "Frame" }],
        },
      ],
      720,
      "1:1",
      "png",
    ),
    false,
    (output) => {
      const pixels = ff(
        "-i",
        output,
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
        "-",
      );
      assert(
        pixels.some((v) => v > 180),
        "Missing PNG caption",
      );
    },
  );
  await checkRender(
    "Clip order and audio alignment",
    edit([
      clip(blue, 15, 45),
      clip(photo, 15),
      clip(blue, 15, 3, "contain", true),
    ]),
    true,
    (output) => {
      const rgb = ff(
        "-i",
        output,
        "-vf",
        "scale=1:1:flags=area",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "-",
      );
      const samples = ff(
        "-i",
        output,
        "-ac",
        "1",
        "-ar",
        "48000",
        "-f",
        "s16le",
        "-",
      );
      for (const [frame, channel, audible] of [
        [7, 2, true],
        [22, 0, false],
        [37, 2, false],
      ]) {
        assert(
          rgb[frame * 3 + channel] > 200 &&
            rgb[frame * 3 + (channel === 2 ? 0 : 2)] < 50,
          "Wrong colour on frame " + frame,
        );
        let peak = 0;
        for (let i = frame * 1600; i < (frame + 1) * 1600; i++)
          peak = Math.max(peak, Math.abs(samples.readInt16LE(2 * i)));
        assert(
          audible ? peak > 500 : peak < 30,
          "Unexpected sound level at frame " + frame + ": " + peak,
        );
      }
    },
  );
}
async function postStatus(path, json, expected) {
  const response = await fetch(api + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-editori": "1" },
    body: JSON.stringify(json),
  });
  assert.equal(response.status, expected, await response.text());
}
async function resume() {
  const name = "parts.mp4";
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1280x720:rate=30:duration=6",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "8",
    "-threads",
    "3",
    file(name),
  );
  const data = readFileSync(file(name));
  assert(data.length > PART);
  const sums = [];
  for (let i = 0; i < data.length; i += PART)
    sums.push(hash(data.subarray(i, i + PART)));
  const meta = {
    id: randomUUID(),
    bytes: data.length,
    name,
    fingerprint: hash(sums.join("")),
  };
  const path = "/uploads/" + meta.id;
  await request("/uploads", meta);
  const put = (digest) =>
    fetch(api + path + "/parts/1", {
      method: "PUT",
      headers: { "x-part-digest": digest },
      body: data.subarray(0, PART),
    });
  assert.equal((await put("0".repeat(64))).status, 422);
  assert.equal((await put(sums[0])).status, 204);
  await postStatus(path + "/complete", {}, 409);
  await stop();
  await start();
  const restored = await request("/uploads", meta);
  assert.equal(restored.parts.length, 1);
  assert.equal(restored.parts[0].etag, sums[0]);
  // An old part can still have the right length after damage on disk.
  const stale = Buffer.from(data.subarray(0, PART));
  stale[1024] ^= 1;
  writeFileSync(join(root, meta.id, "part-1"), stale);
  const tail = data.subarray(PART);
  assert(tail.length < PART);
  const finalPart = await fetch(api + path + "/parts/2", {
    method: "PUT",
    headers: { "x-part-digest": hash(tail) },
    body: tail,
  });
  assert.equal(finalPart.status, 204);
  await postStatus(path + "/complete", {}, 422);
  const a = await ingest(name, false, (await request("/library")).assets);
  assert.equal(a.id, meta.id);
  await request(path + "/complete", {});
  console.log(
    "passed corrupt part rejection, partial completion, restart, resume, repeated completion",
  );
  return a;
}

async function coverage(photo, video) {
  const parts = await resume();
  const payload = edit([clip(parts, 120)]);
  const id = randomUUID();
  await submit(payload, id);
  assert.equal((await submit(payload, id)).id, id);
  await postStatus("/exports", { id, edit: edit([clip(parts, 1)]) }, 409);
  const second = await submit(edit([clip(photo, 30)]));
  await request("/exports/" + second.id + "/cancel", {});
  await request("/exports/" + id + "/cancel", {});
  for (const j of [id, second.id])
    assert.equal((await poll("jobs", j)).state, "cancelled");
  await request("/exports/" + second.id, undefined, "DELETE");
  assert(!(await request("/library")).jobs.some((j) => j.id === second.id));
  // Wait for FFmpeg to create the file, not just for the queue to claim the job.
  const interrupted = await submit(edit([clip(parts, 150, 0, "cover")], 1080));
  await poll("jobs", interrupted.id, ["rendering"]);
  const dir = file(interrupted.id);
  const jobFiles = () => (existsSync(dir) ? readdirSync(dir) : []);
  const started = now();
  while (true) {
    const current = await request("/exports/" + interrupted.id);
    assert.equal(current.state, "rendering");
    if (current.progress > 0) break;
    assert(elapsed(started) < 20000, "FFmpeg never reported progress");
    await sleep(25);
  }
  await stop();
  await start();
  const result = await poll("jobs", interrupted.id);
  assert.equal(result.state, "ready");
  assert.equal(
    (await request("/library")).jobs.filter((j) => j.id === result.id).length,
    1,
  );
  const downloaded = await fetch(api + "/exports/" + result.id + "/download");
  assert.equal(downloaded.status, 200);
  const bytes = Buffer.from(await downloaded.arrayBuffer());
  assert.equal(hash(bytes), result.sha256);
  writeFileSync(file("recovered.mp4"), bytes);
  assert.equal(Number(probe(file("recovered.mp4"))[0].nb_frames), 150);
  ff("-i", file("recovered.mp4"), "-f", "null", "-");
  assert.deepEqual(jobFiles(), [result.artifact], "Abandoned render output");
  console.log("passed restart during render, single verified output");
  await postStatus(
    "/exports",
    { id: randomUUID(), edit: edit([clip(parts, 10, parts.meta.frames - 1)]) },
    422,
  );
  await postStatus(
    "/exports",
    { id: randomUUID(), edit: edit([clip(photo, 1800), clip(photo, 1)]) },
    422,
  );
  writeFileSync(file("bad.mp4"), "invalid media");
  await ingest("bad.mp4", true);
  console.log(
    "passed idempotency, cancel queued and running, invalid duration, corrupt input",
  );
  for (const ext of ["png", "webp"]) {
    const name = "still." + ext;
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=green:s=360x640",
      "-frames:v",
      "1",
      file(name),
    );
    const image = await ingest(name);
    await checkRender(ext + " portrait", edit([clip(image, 15)], 720, "9:16"));
  }
  await checkRender(
    "Muted crop",
    edit([clip(video, 48, 10, "cover", true)], 1080, "9:16"),
  );
  await checkRender(
    "One frame edits",
    edit([clip(parts, 1), clip(photo, 1), clip(parts, 1, 2)], 720, "1:1"),
  );
  for (const rate of [24, 60]) {
    const name = "angle" + rate + ".mov";
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=blue:s=640x360:d=2:r=" + rate,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      file(name),
    );
    const a = await ingest(name);
    await checkRender(
      "Last frame " + rate,
      edit([clip(a, 1, 59)], 720, "1:1", "png"),
    );
  }
}
async function benchmark() {
  const info = {
    cpu: cpus()[0].model.trim(),
    logical: cpus().length,
    ram: totalmem(),
    system: release(),
    node: process.version,
    ffmpeg: ff("-version").toString().split("\n")[0].trim(),
    started: new Date().toISOString(),
  };
  console.log("machine", info);
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1920x1080:rate=30:duration=60",
    "-f",
    "lavfi",
    "-i",
    "sine=f=880:d=60:r=48000",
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
    file("source.mp4"),
  );
  const movie = await ingest("source.mp4");
  assert.equal(movie.meta.frames, 1800);
  const save = () =>
    writeFileSync(
      "benchmark-results.json",
      JSON.stringify({ info, sources, rows }, null, 2) + "\n",
    );
  save();
  for (let i = 0; i < 3; i++) {
    for (const size of [720, 1080]) {
      await checkRender(size + "p", edit([clip(movie, 1800)], size), true);
      save();
    }
  }
}
async function checkR2() {
  const name = "multipart.mp4";
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1280x720:rate=30:duration=6",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "8",
    "-threads",
    "3",
    file(name),
  );
  const bytes = readFileSync(file(name)),
    id = randomUUID();
  assert(bytes.length > PART && bytes.length < 2 * PART);
  const first = bytes.subarray(0, PART),
    sha256 = hash(first);
  const meta = {
    id,
    name,
    bytes: bytes.length,
    fingerprint: hash(sha256 + hash(bytes.subarray(PART))),
  };
  await request("/uploads", meta);
  const route = "/uploads/" + id + "/parts/1";
  const { url } = await request(route, {});
  const origin = "http://127.0.0.1:" + webPort;
  assert(new URL(url).searchParams.has("X-Amz-Signature"));
  const preflight = await fetch(url, {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "PUT" },
  });
  assert(preflight.ok, "R2 PUT preflight failed: " + preflight.status);
  const corsOrigin = preflight.headers.get("access-control-allow-origin");
  assert(corsOrigin === origin || (localR2 && corsOrigin === "*"));
  const put = await fetch(url, {
    method: "PUT",
    body: first,
    headers: { Origin: origin },
  });
  assert.equal(put.status, 200);
  const etag = put.headers.get("etag");
  assert(etag);
  if (live)
    assert.match(
      put.headers.get("access-control-expose-headers") || "",
      /etag/i,
    );
  await request(route + "/ack", { etag, sha256 });
  await postStatus("/uploads/" + id + "/complete", {}, 409);
  await stop();
  await start();
  const { parts } = await request("/uploads", meta);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].sha256, sha256);
  const asset = await ingest(name, false, (await request("/library")).assets);
  assert.equal(asset.id, id);
  const preview = await fetch(api + "/assets/" + id + "/preview", {
    redirect: "manual",
  });
  assert.equal(preview.status, 302);
  assert(
    new URL(preview.headers.get("location")).searchParams.has(
      "X-Amz-Signature",
    ),
  );
  const results = await Promise.allSettled([
    checkRender("shared R2 source A", edit([clip(asset, 75)], 1080)),
    checkRender("shared R2 source B", edit([clip(asset, 30, 60)], 720)),
  ]);
  for (const r of results) if (r.status === "rejected") throw r.reason;
  assert(!existsSync(join(root, id, "source")));
  const cancelJob = await submit(edit([clip(asset, 150)], 1080));
  const survivor = await submit(edit([clip(asset, 45)], 720));
  await poll("jobs", cancelJob.id, ["rendering"]);
  await poll("jobs", survivor.id, ["rendering"]);
  await request("/exports/" + cancelJob.id + "/cancel", {});
  assert.equal((await poll("jobs", cancelJob.id)).state, "cancelled");
  const finished = await poll("jobs", survivor.id);
  assert.equal(finished.state, "ready");
  const data = await fetch(api + "/exports/" + survivor.id + "/download");
  assert.equal(hash(Buffer.from(await data.arrayBuffer())), finished.sha256);
  for (const j of [cancelJob, survivor])
    await request("/exports/" + j.id, undefined, "DELETE");
  console.log(
    "passed cancellation of one parallel render without interrupting the other",
  );
  await request("/assets/" + id, undefined, "DELETE");
  const abandoned = randomUUID();
  await request("/uploads", { ...meta, id: abandoned });
  await request("/assets/" + abandoned, undefined, "DELETE");
  if (simulator)
    assert.equal(
      (await (await simulator.getR2Bucket("MEDIA")).list()).objects.length,
      0,
    );
  console.log(
    "Passed multipart resume, signed reads, simultaneous exports, deletion and abort",
    storage,
  );
}
async function capacity() {
  const minute = process.argv.includes("--minute");
  const seconds = minute ? 60 : Number(process.env.BENCH_SECONDS || 12);
  assert(Number.isInteger(seconds) && seconds >= 2 && seconds <= 60);
  const frames = seconds * 30;
  const info = {
    cpu: cpus()[0].model,
    logical: cpus().length,
    ram: totalmem(),
    system: release(),
    node: process.version,
    started: new Date().toISOString(),
    seconds,
    storage,
  };
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1920x1080:rate=30:duration=" + (seconds + 1),
    "-f",
    "lavfi",
    "-i",
    "sine=f=880:r=48000:d=" + (seconds + 1),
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
    file("motion.mp4"),
  );
  const source = await ingest("motion.mp4");
  const reference = new Map();
  for (const [workers, clients] of minute
    ? [[4, 4]]
    : [
        [1, 1],
        [2, 2],
        [4, 4],
        [2, 6],
      ]) {
    if (slots !== workers) {
      await stop();
      slots = workers;
      await start();
    }
    const batch = Array.from({ length: clients }, (_, i) => ({
      id: randomUUID(),
      edit: edit([clip(source, frames, i)], 1080),
    }));
    const startTime = now();
    const accepted = (
      await Promise.all(
        batch.map(async (payload) => {
          const response = await fetch(api + "/exports", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Editori": "1" },
            body: JSON.stringify(payload),
          });
          const body = await response.json();
          if (response.status === 429) return null;
          assert.equal(response.status, 202, body.error);
          return body.id;
        }),
      )
    ).filter(Boolean);
    assert.equal(accepted.length, Math.min(4, clients));
    let peak = 0;
    const timings = new Map(),
      outputs = new Map();
    while (outputs.size < accepted.length) {
      const jobs = (await request("/library")).jobs.filter((j) =>
        accepted.includes(j.id),
      );
      assert.equal(jobs.length, accepted.length);
      peak = Math.max(peak, jobs.filter((j) => j.state === "rendering").length);
      const ms = elapsed(startTime);
      for (const j of jobs) {
        assert(["rendering", "queued", "ready"].includes(j.state), j.error);
        if (j.state !== "queued" && !timings.has(j.id))
          timings.set(j.id, { startedMs: ms });
        if (j.state === "ready" && !outputs.has(j.id)) {
          outputs.set(j.id, j);
          timings.get(j.id).readyMs = ms;
        }
      }
      assert(ms < 600000, "Batch timed out");
      if (outputs.size < accepted.length) await sleep(80);
    }
    assert.equal(peak, workers);
    const times = [...timings.values()].sort((a, b) => a.readyMs - b.readyMs);
    const batchMs = times.at(-1).readyMs;
    for (const job of outputs.values()) {
      const res = await fetch(api + "/exports/" + job.id + "/download");
      assert.equal(res.status, 200);
      const data = Buffer.from(await res.arrayBuffer());
      assert.equal(hash(data), job.sha256);
      const offset = job.draft.clips[0].start;
      if (reference.has(offset))
        assert.equal(reference.get(offset), job.sha256);
      reference.set(offset, job.sha256);
      const out = file("validated.mp4");
      writeFileSync(out, data);
      const tracks = probe(out);
      assert(
        tracks.some(
          (t) =>
            t.codec_name === "h264" &&
            t.width === 1920 &&
            t.height === 1080 &&
            Number(t.nb_frames) === frames,
        ),
      );
      assert(
        tracks.some(
          (t) =>
            t.codec_name === "aac" &&
            Math.abs(Number(t.duration) - seconds) <= 1 / 30,
        ),
      );
      ff("-i", out, "-f", "null", "-");
      unlinkSync(out);
      await request("/exports/" + job.id, undefined, "DELETE");
    }
    const row = {
      workers,
      clients,
      peak,
      verified: outputs.size,
      rejected: clients - outputs.size,
      batchMs,
      times,
      outputSecondsPerSecond: +(
        (outputs.size * seconds * 1000) /
        batchMs
      ).toFixed(3),
    };
    console.log("verified batch", JSON.stringify(row));
    rows.push(row);
    writeFileSync(
      "concurrent-" +
        (useR2 ? storage + "-" : "") +
        (minute ? "minute-" : "") +
        "results.json",
      JSON.stringify({ info, sources, rows }, null, 2) + "\n",
    );
  }
  await request("/assets/" + source.id, undefined, "DELETE");
}
try {
  if (useR2 && !concurrent) slots = 2;
  await start();
  if (concurrent) await capacity();
  else if (useR2) await checkR2();
  else if (bench) await benchmark();
  else {
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=red:s=640x360",
      "-frames:v",
      "1",
      file("red.jpg"),
    );
    const photo = await ingest("red.jpg");
    await checkRender("Still MP4", edit([clip(photo, 30)]));
    ff(
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1280x720:rate=30:duration=3",
      "-f",
      "lavfi",
      "-i",
      "sine=f=440:d=3",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      file("video.mp4"),
    );
    const video = await ingest("video.mp4");
    await checkRender(
      "Mixed",
      edit([clip(video, 30, 30), clip(photo, 15), clip(video, 15, 15)]),
      true,
    );
    await checkRender("Frame", edit([clip(video, 1, 89)], 720, "1:1", "png"));
    await coverage(photo, video);
    await verifyCuts(photo);
  }
} finally {
  if (live && server?.exitCode === null) {
    // This service uses a brand new temporary catalogue, never the editor library.
    try {
      const { jobs, assets } = await request("/library");
      for (const job of jobs) {
        await request("/exports/" + job.id + "/cancel", {});
        await request("/exports/" + job.id, undefined, "DELETE");
      }
      for (const asset of assets)
        await request("/assets/" + asset.id, undefined, "DELETE");
    } catch {
      console.warn(
        "Could not remove all test objects. Check your test bucket.",
      );
    }
  }
  await stop();
  await simulator?.dispose();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
