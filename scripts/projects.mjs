import "../server/environment.ts";
import { createServer } from "node:net";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const root = mkdtempSync(join(tmpdir(), "editori-projects-"));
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
  EDITORI_TEST_RETOUCH: "1",
  EDITORI_VIDEO_LIMIT: "3",
  EDITORI_FRAME_LIMIT: "5",
  EDITORI_STORAGE_BYTES: "20000000",
};
for (const key of Object.keys(env))
  if (key.startsWith("R2_") || key === "EDITORI_R2_SIMULATOR") delete env[key];
const hash = (b) => createHash("sha256").update(b).digest("hex");
const server = spawn(
  process.execPath,
  ["--import", "tsx", "server/main.ts"],
  { env, stdio: ["ignore", "pipe", "pipe"] },
);
let boot = "";
server.stdout.on("data", (chunk) => {
  boot += chunk;
});
server.stderr.on("data", (chunk) => {
  boot += chunk;
});
for (let i = 0; i < 50; i++) {
  try {
    await fetch(base + "/auth/config");
    break;
  } catch {
    await sleep(100);
  }
}

async function http(user, path, body, status = 200, method = body ? "POST" : "GET") {
  const headers = { "X-Editori": "1" };
  if (user.cookie) headers.Cookie = user.cookie;
  if (body && !Buffer.isBuffer(body)) headers["Content-Type"] = "application/json";
  const r = await fetch(base + path, {
    headers,
    method,
    body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
  });
  if (r.status !== status)
    throw Error(path + " expected " + status + " got " + r.status + " " + (await r.text()).slice(0, 180));
  if (r.headers.get("set-cookie") && path.startsWith("/auth/"))
    user.cookie = r.headers.get("set-cookie").split(";")[0];
  if (r.status === 204) return;
  if (r.headers.get("content-type")?.includes("application/json")) return r.json();
  return Buffer.from(await r.arrayBuffer());
}

async function account(name) {
  const user = { name, password: randomUUID() };
  await http(user, "/auth/register", user);
  return user;
}

async function upload(user, file, name) {
  const data = readFileSync(file);
  const size = 8 * 1024 ** 2;
  const parts = [];
  for (let n = 0; n < data.length; n += size) parts.push(data.subarray(n, n + size));
  const meta = {
    name,
    id: randomUUID(),
    bytes: data.length,
    fingerprint: hash(parts.map(hash).join("")),
  };
  await http(user, "/uploads", meta);
  for (const [i, chunk] of parts.entries()) {
    const r = await fetch(base + "/uploads/" + meta.id + "/parts/" + (i + 1), {
      method: "PUT",
      headers: {
        Cookie: user.cookie,
        "X-Part-Digest": hash(chunk),
        "Content-Type": "application/octet-stream",
      },
      body: chunk,
    });
    assert.equal(r.status, 204);
  }
  await http(user, "/uploads/" + meta.id + "/complete", {}, 202);
  const started = Date.now();
  for (;;) {
    const asset = (await http(user, "/library")).assets.find((a) => a.id === meta.id);
    assert.notEqual(asset.state, "failed", asset.error);
    if (asset.state === "ready") return meta;
    assert(Date.now() - started < 120000);
    await sleep(200);
  }
}

try {
  const photoPath = join(root, "portrait.png");
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=orange:s=640x800",
    "-frames:v",
    "1",
    photoPath,
  ]);
  const videoPath = join(root, "clip.mp4");
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=640x360:d=1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    videoPath,
  ]);

  const a = await account("alpha");
  const b = await account("beta");
  assert.equal((await http(a, "/auth/session")).onboardingComplete, false);
  await http(a, "/auth/onboarding", { answer: "invalid" }, 422);
  await http(a, "/auth/onboarding", { answer: "social" }, 204);
  assert.equal((await http(a, "/auth/session")).onboardingComplete, true);
  assert.equal((await http(b, "/auth/session")).onboardingComplete, false);
  await http(b, "/auth/onboarding", { answer: "skipped" }, 204);
  assert.equal((await http(b, "/auth/session")).onboardingComplete, true);
  const photo = await upload(a, photoPath, "portrait.png");
  const video = await upload(a, videoPath, "clip.mp4");

  const edit = {
    format: "mp4",
    size: 720,
    ratio: "16:9",
    clips: [{ asset: video.id, start: 0, frames: 30, fit: "contain", mute: true }],
  };
  await http(a, "/draft", edit, 204);
  const migrated = (await http(a, "/projects")).projects;
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].name, "Untitled project");
  const opened = await http(a, "/projects/" + migrated[0].id);
  assert.equal(opened.edit.clips[0].asset, video.id);

  await http(b, "/projects/" + migrated[0].id, null, 404);
  await http(a, "/projects", {
    name: "Portrait",
    mode: "photo",
    prompt: "Remove the person in the background, then crop it square.",
    media: [photo.id],
    consent: true,
  }, 201);
  const listed = (await http(a, "/projects")).projects;
  assert.equal(listed.length, 2);
  const photoProject = listed.find((p) => p.mode === "photo");
  const videoProject = listed.find((p) => p.mode === "video" && p.name !== "Untitled project")
    ?? listed.find((p) => p.id !== migrated[0].id && p.mode === "video");

  const createdVideo = await http(a, "/projects", {
    name: "Interview",
    mode: "video",
    prompt: "Keep the first second.",
    media: [video.id],
  }, 201);
  assert.equal((await http(b, "/projects")).projects.length, 0);
  await http(b, "/projects/" + createdVideo.id, null, 404);
  await http(b, "/projects/" + photoProject.id + "/start", {}, 404);

  const first = await http(a, "/projects/" + photoProject.id);
  assert.equal(first.start.prompt.includes("crop"), true);
  await http(a, "/projects/" + photoProject.id + "/start", {});
  const again = await http(a, "/projects/" + photoProject.id + "/start", {});
  assert.equal(again.start.status === "ready" || again.start.status === "failed" || again.start.status === "running", true);
  const ready = await http(a, "/projects/" + photoProject.id);
  if (ready.start.status === "failed") throw Error(ready.start.error);
  assert.equal(ready.start.status, "ready");
  assert.equal(
    ready.chat.filter((message) => message.role === "user" && message.text === first.start.prompt).length,
    1,
  );
  assert.ok(ready.proposal);
  const stale = await http(b, "/projects/" + photoProject.id, null, 404);
  void stale;
  const applied = await http(a, "/projects/" + photoProject.id + "/apply", {
    requestId: ready.proposal.requestId,
  });
  assert.equal(applied.start.status, "applied");
  const undone = await http(a, "/projects/" + photoProject.id + "/undo", {});
  assert.equal(undone.edit.applied, null);
  const reapplied = await http(a, "/projects/" + photoProject.id + "/apply", {
    requestId: ready.proposal.requestId,
  }).catch(() => null);
  // After undo the proposal is cleared, so apply must fail until a new request.
  if (reapplied) throw Error("Undo should clear the previous proposal.");
  const preview = await http(a, "/projects/" + photoProject.id);
  const started = await http(a, "/ai/photo", {
    prompt: "Crop it square.",
    projectId: preview.id,
    revision: preview.revision,
    requestId: randomUUID(),
  });
  const appliedCrop = await http(a, "/projects/" + preview.id + "/apply", {
    requestId: started.proposal.requestId,
  });
  const exported = await http(a, "/projects/" + appliedCrop.id + "/export", {}, 201);
  const png = await http(a, "/exports/" + exported.id + "/download");
  assert.equal(png.subarray(1, 4).toString(), "PNG");

  const isolated = await http(a, "/projects/" + createdVideo.id);
  isolated.edit.ratio = "9:16";
  await http(a, "/projects/" + createdVideo.id, {
    edit: isolated.edit,
    media: isolated.media,
    chat: isolated.chat,
  });
  const reopened = await http(a, "/projects/" + createdVideo.id);
  assert.equal(reopened.edit.ratio, "9:16");
  const other = await http(a, "/projects/" + migrated[0].id);
  assert.equal(other.edit.ratio, "16:9");

  await http(a, "/auth/logout", {}, 204);
  await http(a, "/projects", null, 401);
  console.log("passed project migration, isolation, photo apply/undo/export and independent reopen");
} catch (error) {
  console.error(boot);
  throw error;
} finally {
  server.kill("SIGTERM");
}

const failRoot = mkdtempSync(join(tmpdir(), "editori-fail-"));
const failSocket = createServer();
failSocket.listen(0, "127.0.0.1");
await once(failSocket, "listening");
const failPort = failSocket.address().port;
failSocket.close();
const failBase = "http://127.0.0.1:" + failPort + "/v1";
const failEnv = { ...env, EDITORI_DATA: failRoot, EDITORI_PORT: String(failPort) };
delete failEnv.EDITORI_TEST_RETOUCH;
delete failEnv.GEMINI_API_KEY;
const failServer = spawn(
  process.execPath,
  ["--import", "tsx", "server/main.ts"],
  { env: failEnv, stdio: ["ignore", "pipe", "pipe"] },
);
for (let i = 0; i < 50; i++) {
  try {
    await fetch(failBase + "/auth/config");
    break;
  } catch {
    await sleep(100);
  }
}
async function failHttp(user, path, body, status = 200, method = body ? "POST" : "GET") {
  const headers = { "X-Editori": "1" };
  if (user.cookie) headers.Cookie = user.cookie;
  if (body) headers["Content-Type"] = "application/json";
  const r = await fetch(failBase + path, {
    headers,
    method,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status !== status)
    throw Error(path + " expected " + status + " got " + r.status + " " + (await r.text()).slice(0, 180));
  if (r.headers.get("set-cookie") && path.startsWith("/auth/"))
    user.cookie = r.headers.get("set-cookie").split(";")[0];
  if (r.status === 204) return;
  return r.json();
}
try {
  const photoPath = join(failRoot, "portrait.png");
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=orange:s=640x800", "-frames:v", "1", photoPath,
  ]);
  const user = { name: "failchat", password: randomUUID() };
  await failHttp(user, "/auth/register", user);
  const data = readFileSync(photoPath);
  const meta = {
    name: "portrait.png",
    id: randomUUID(),
    bytes: data.length,
    fingerprint: hash([hash(data)].join("")),
  };
  await failHttp(user, "/uploads", meta);
  const put = await fetch(failBase + "/uploads/" + meta.id + "/parts/1", {
    method: "PUT",
    headers: { Cookie: user.cookie, "X-Part-Digest": hash(data) },
    body: data,
  });
  assert.equal(put.status, 204);
  await failHttp(user, "/uploads/" + meta.id + "/complete", {}, 202);
  for (let i = 0; i < 100; i++) {
    const asset = (await failHttp(user, "/library")).assets.find((a) => a.id === meta.id);
    if (asset.state === "ready") break;
    await sleep(200);
  }
  const project = await failHttp(user, "/projects", {
    name: "Fail chat",
    mode: "photo",
    prompt: "Remove the person in the background.",
    media: [meta.id],
    consent: true,
  }, 201);
  await failHttp(user, "/projects/" + project.id + "/start", {}, 503);
  let failed = await failHttp(user, "/projects/" + project.id);
  const promptCount = () =>
    failed.chat.filter((message) => message.role === "user" && message.text === project.start.prompt).length;
  const failureCopies = () =>
    failed.chat.filter((message) => message.text === failed.start.error).length;
  assert.equal(failed.start.status, "failed");
  assert.equal(promptCount(), 1);
  assert.equal(failureCopies(), 0);
  await failHttp(user, "/projects/" + project.id + "/start", {});
  await failHttp(user, "/projects/" + project.id + "/retry", {});
  await failHttp(user, "/projects/" + project.id + "/start", {}, 503);
  await failHttp(user, "/projects/" + project.id + "/retry", {});
  await failHttp(user, "/projects/" + project.id + "/start", {}, 503);
  failed = await failHttp(user, "/projects/" + project.id);
  assert.equal(promptCount(), 1);
  assert.equal(failureCopies(), 0);
  assert.equal(failed.chat.length, 1);
  console.log("passed first-instruction failure stays single across reload and retry");
} finally {
  failServer.kill("SIGTERM");
  rmSync(root, { recursive: true, force: true });
  rmSync(failRoot, { recursive: true, force: true });
}
