import "./environment";
import { createReadStream } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  intent,
  draft,
  MAX_FRAMES,
  lengthOf,
  PART,
  partLength,
  type Job,
  type Draft,
  isPhotoEdit,
} from "../shared/contracts";
import * as files from "./storage";
import {
  uploads,
  jobs,
  schedule,
  recover,
  cancel,
  working,
  output,
  preview,
  concurrency,
  maxExports,
  outstanding,
} from "./queue";
import {
  installAccounts,
  usage,
  checkExport,
  reserveUpload,
  type Env,
} from "./accounts";
import { startBroker } from "./broker";
import { serialize } from "./catalogue";
import { editRequest, proposeEdit } from "./ai-edit";
import { aiStatus } from "./ai-provider";
import {
  createInput,
  createProject,
  deleteProject,
  listProjects,
  requireProject,
  saveInput,
  updateProject,
  assetInUse,
  appendChat,
  recordConsent,
  requireMediaConsent,
  requestedConsentProvider,
  saveProject,
} from "./projects";
import {
  applyPhoto,
  imageEditStatus,
  photoRequest,
  proposePhoto,
  photoRevisionSource,
  renderPhoto,
  undoPhoto,
} from "./photo-edit";
import { beginStart, refreshStart, retryStart } from "./start-edit";
import { prepareClerkAccounts } from "./clerk-accounts";
import { budget, workerMiB } from "./memory";

const port = Number(process.env.EDITORI_PORT ?? 4319);
const api = new Hono<Env>().basePath("/v1");
const photoExports = new Map<string, AbortController>();
function fail(
  status: 400 | 403 | 404 | 409 | 416 | 422 | 429,
  message: string,
): never {
  throw new HTTPException(status, { message });
}
function httpsOrigin(key: string) {
  const value = process.env[key];
  if (!value) return;
  const url = new URL(value);
  if (url.protocol !== "https:" || value !== url.origin)
    throw Error(key + " must be an HTTPS origin without a path");
  return url;
}

// Hosted staging keeps the media service on loopback behind a trusted proxy.
const publicApi = httpsOrigin("EDITORI_PUBLIC_API_ORIGIN");
const webOrigin = httpsOrigin("EDITORI_WEB_ORIGIN");
if (Boolean(publicApi) !== Boolean(webOrigin))
  throw Error("Set both EDITORI_PUBLIC_API_ORIGIN and EDITORI_WEB_ORIGIN.");
if (publicApi && files.mode !== "r2")
  throw Error("Hosted staging requires private R2 storage.");
const proxyToken = process.env.EDITORI_PROXY_TOKEN;
if (proxyToken && (!publicApi || proxyToken.length < 32))
  throw Error(
    "Configure hosted origins and a proxy token of at least 32 characters.",
  );
const expectedProxy = proxyToken ? Buffer.from(proxyToken) : undefined;
const webPort = Number(process.env.PORT ?? 3000);
const allowed = webOrigin
  ? [webOrigin.origin]
  : ["http://127.0.0.1:" + webPort, "http://localhost:" + webPort];
const allowedHosts = publicApi
  ? [publicApi.host]
  : ["127.0.0.1:" + port, "localhost:" + port];
api.use("*", async (c, next) => {
  if (expectedProxy) {
    const presented = Buffer.from(
      c.req.header("X-Editori-Proxy") ?? c.req.header("X-Cutroom-Proxy") ?? "",
    );
    if (
      presented.length !== expectedProxy.length ||
      !timingSafeEqual(presented, expectedProxy)
    )
      fail(403, "Media proxy authorization required.");
  }
  const origin = c.req.header("Origin");
  const host = c.req.header("host");
  if (
    !host ||
    !allowedHosts.includes(host) ||
    (origin && !allowed.includes(origin))
  )
    fail(403, "Invalid editor host or origin.");
  if (publicApi && ["POST", "PUT", "DELETE"].includes(c.req.method) && !origin)
    fail(403, "Invalid origin.");
  if (c.req.header("Sec-Fetch-Site") === "cross-site" && !origin)
    fail(403, "Invalid origin");
  if (
    c.req.method === "POST" &&
    ((c.req.header("x-editori") ?? c.req.header("x-cutroom")) !== "1" ||
      Number(c.req.header("Content-Length") || 0) > 262144)
  )
    fail(400, "Invalid command.");
  c.header("Cache-Control", "private, no-store");
  c.header("X-Content-Type-Options", "nosniff");
  await next();
});
api.use(
  "*",
  cors({
    origin: allowed,
    credentials: true,
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD"],
    allowHeaders: [
      "Content-Type",
      "X-Part-Digest",
      "X-Editori",
      "X-Cutroom",
      "X-Workspace",
      "Range",
    ],
    exposeHeaders: ["Content-Range", "Content-Length", "Accept-Ranges"],
  }),
);
api.onError((e, c) => {
  if (e instanceof HTTPException)
    return c.json(
      { error: e.message || "Unable to process request." },
      e.status,
    );
  if (e instanceof z.ZodError)
    return c.json({ error: e.issues[0].message }, 422);
  if (e instanceof SyntaxError)
    return c.json({ error: "Invalid request." }, 400);
  console.error(e.message);
  return c.json(
    {
      error: "Storage operation failed. Check the media service and try again.",
    },
    500,
  );
});
await prepareClerkAccounts();
aiStatus();
installAccounts(api, { secure: Boolean(publicApi), origins: allowed });
const owner = (c: Context<Env>) => c.get("account").id;
async function asset(c: Context<Env>, id: string) {
  const row = await uploads.get(id);
  return row?.owner === owner(c) ? row : fail(404, "Media not found.");
}
async function job(c: Context<Env>, id: string) {
  const row = await jobs.get(id);
  return row?.owner === owner(c) ? row : fail(404, "Export not found.");
}
const locks = new Set<string>();
async function exclusive<T>(id: string, run: () => Promise<T>) {
  if (locks.has(id)) fail(409, "Upload is already being updated.");
  locks.add(id);
  try {
    return await run();
  } finally {
    locks.delete(id);
  }
}
// This read-only proposal must not block unrelated saves and exports during inference.
api.post("/ai/edit", bodyLimit({ maxSize: 65536 }), async (c) => {
  const request = editRequest.parse(await c.req.json());
  const id = owner(c);
  if (request.analyze || request.captions) await requireMediaConsent(id);
  const assets = await uploads.owned(id);
  return c.json(
    await proposeEdit(
      id,
      request,
      assets,
      AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(85_000)]),
    ),
  );
});
api.post("/ai/photo", bodyLimit({ maxSize: 65536 }), async (c) => {
  const request = photoRequest.parse(await c.req.json());
  return c.json(
    await proposePhoto(
      owner(c),
      request,
      AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(85_000)]),
    ),
  );
});
api.post("/projects/:id/start", async (c) =>
  c.json(
    await beginStart(
      owner(c),
      c.req.param("id"),
      AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(85_000)]),
    ),
  ),
);
api.post("/projects/:id/video", bodyLimit({ maxSize: 65536 }), async (c) => {
  const body = z
    .object({
      prompt: z.string().trim().max(600),
      selected: z.int().min(0).max(19),
      frame: z.int().nonnegative(),
      analyze: z.boolean().default(false),
      captions: z.boolean().default(false),
      requestId: z.string().uuid(),
    })
    .parse(await c.req.json());
  const user = owner(c);
  const project = await requireProject(user, c.req.param("id"));
  if (project.mode !== "video")
    fail(422, "Open a video project to edit the timeline.");
  if (body.analyze || body.captions) await requireMediaConsent(user);
  const assets = await uploads.owned(user);
  const proposal = await proposeEdit(
    user,
    {
      prompt: body.prompt,
      analyze: body.analyze,
      captions: body.captions,
      edit: project.edit as Draft,
      selected: body.selected,
      frame: body.frame,
    },
    assets,
    AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(85_000)]),
  );
  return serialize(async () => {
    const next = await requireProject(user, project.id);
    if (
      next.revision !== project.revision ||
      next.proposal?.requestId !== project.proposal?.requestId
    )
      fail(409, "This timeline changed. Request another preview.");
    next.proposal = {
      kind: "video",
      projectId: next.id,
      revision: next.revision,
      requestId: body.requestId,
      edit: proposal.edit,
      order: proposal.order,
      reason: proposal.reason,
    };
    appendChat(next, {
      id: randomUUID(),
      role: "user",
      text: body.prompt || "Generate captions",
      created: Date.now(),
      status: "ready",
      requestId: body.requestId,
    });
    appendChat(next, {
      id: randomUUID(),
      role: "assistant",
      text:
        proposal.reason || "Review the proposed timeline before applying it.",
      created: Date.now(),
      status: "ready",
      requestId: body.requestId,
    });
    return c.json(await saveProject(next));
  });
});
api.post("/projects/:id/export", async (c) => {
  const user = owner(c);
  const id = randomUUID();
  const controller = new AbortController();
  const signal = AbortSignal.any([
    c.req.raw.signal,
    controller.signal,
    AbortSignal.timeout(85_000),
  ]);
  const { project, item, release } = await serialize(async () => {
    const project = await requireProject(user, c.req.param("id"));
    const photo = project.edit;
    if (project.mode !== "photo" || !isPhotoEdit(photo))
      fail(422, "Use the video exporter for timelines.");
    await photoRevisionSource(project, photo.versions[0].id);
    if (photoExports.size >= 2 || (await outstanding()) >= maxExports)
      fail(429, "The render queue is full. Wait for a job to finish.");
    await checkExport(
      user,
      id,
      "png",
      (await jobs.owned(user)).filter(working).length,
    );
    const now = Date.now();
    const item: Job = {
      objectPrefix: files.objectPrefix,
      owner: user,
      id,
      created: now,
      started: now,
      draft: {
        ratio: photo.ratio,
        size: photo.size,
        format: "png",
        clips: [
          {
            asset: photo.original,
            start: 0,
            frames: 1,
            fit: photo.fit,
            mute: true,
          },
        ],
      },
      state: "rendering",
      progress: 0,
      photoExport: true,
    };
    const release = budget.acquire(workerMiB);
    if (!release) fail(429, "The render server is busy. Try again shortly.");
    try {
      await jobs.save(item);
    } catch (error) {
      release();
      throw error;
    }
    photoExports.set(id, controller);
    return { project, item, release };
  });

  const destination = files.path(id, "partial.png");
  const leaf = output(item);
  let publishing = false;
  try {
    await files.folder(id);
    const rendered = await renderPhoto(project, destination, signal);
    publishing = true;
    await files.publish(item, leaf, destination, "image/png", signal);
    const ready = await serialize(async () => {
      signal.throwIfAborted();
      const ready: Job = {
        ...item,
        ...rendered,
        state: "ready",
        progress: 100,
        finished: Date.now(),
      };
      await jobs.save(ready);
      return ready;
    });
    return c.json(ready, 201);
  } catch (error) {
    if (publishing)
      await files.removePublished(item, leaf).catch(console.error);
    await files.remove(destination).catch(console.error);
    await serialize(async () => {
      const cancelled = controller.signal.aborted;
      await jobs.save({
        ...item,
        state: cancelled ? "cancelled" : "failed",
        error: cancelled ? undefined : "Photo export failed. Try again.",
        finished: Date.now(),
      });
    });
    if (controller.signal.aborted) fail(409, "Photo export cancelled.");
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(500, {
      message: "Photo export failed. Try again.",
      cause: error,
    });
  } finally {
    photoExports.delete(id);
    release();
    schedule();
  }
});
api.use("*", (c, next) =>
  ["POST", "DELETE"].includes(c.req.method) ? serialize(next) : next(),
);
api.get("/library", async (c) => {
  const ai = aiStatus();
  return c.json({
    storage: files.mode,
    ai,
    gemini: ai.available,
    imageEdit: imageEditStatus(),
    concurrency,
    maxExports,
    workspace: c.get("account"),
    usage: await usage(owner(c)),
    assets: (await uploads.owned(owner(c))).map(
      ({ remoteId, remoteParts, ...a }) => a,
    ),
    jobs: await jobs.owned(owner(c)),
  });
});
api.get("/projects", async (c) => c.json({ projects: await listProjects(owner(c)) }));
api.post("/projects", async (c) => {
  const input = createInput.parse(await c.req.json());
  return c.json(await createProject(owner(c), input), 201);
});
api.get("/projects/:id", (c) =>
  serialize(async () =>
    c.json(
      await refreshStart(await requireProject(owner(c), c.req.param("id"))),
    ),
  ),
);
api.post("/projects/:id", async (c) => {
  const input = saveInput.parse(await c.req.json());
  return c.json(await updateProject(owner(c), c.req.param("id"), input));
});
api.delete("/projects/:id", async (c) => {
  await deleteProject(owner(c), c.req.param("id"));
  return c.body(null, 204);
});
api.post("/projects/:id/retry", async (c) =>
  c.json(await retryStart(owner(c), c.req.param("id"))),
);
api.post("/projects/:id/consent", async (c) => {
  const project = await requireProject(owner(c), c.req.param("id"));
  const provider = await requestedConsentProvider(c.req.raw);
  await recordConsent(project.owner, provider);
  return c.json(await refreshStart(project));
});
api.post("/projects/:id/apply", async (c) => {
  const { requestId } = z
    .object({ requestId: z.string().uuid() })
    .parse(await c.req.json());
  const project = await requireProject(owner(c), c.req.param("id"));
  if (project.mode === "photo")
    return c.json(await applyPhoto(owner(c), project.id, requestId));
  if (!project.proposal || project.proposal.kind !== "video")
    fail(409, "No video proposal to apply.");
  if (project.proposal.requestId !== requestId)
    fail(409, "That proposal belongs to another request.");
  if (project.proposal.revision !== project.revision)
    fail(409, "This timeline changed. Request another preview.");
  project.undo = { edit: project.edit, revision: project.revision };
  project.edit = project.proposal.edit;
  project.proposal = undefined;
  if (project.start?.requestId === requestId)
    project.start = { ...project.start, status: "applied" };
  project.revision += 1;
  const { saveProject } = await import("./projects");
  return c.json(await saveProject(project));
});
api.post("/projects/:id/undo", async (c) => {
  const project = await requireProject(owner(c), c.req.param("id"));
  if (project.mode === "photo")
    return c.json(await undoPhoto(owner(c), project.id));
  if (!project.undo) fail(409, "Nothing to undo.");
  project.edit = project.undo.edit;
  project.undo = undefined;
  project.proposal = undefined;
  project.revision += 1;
  const { saveProject } = await import("./projects");
  return c.json(await saveProject(project));
});
api.get("/projects/:id/revisions/:rid", async (c) => {
  const project = await requireProject(owner(c), c.req.param("id"));
  const { ref, leaf } = await photoRevisionSource(project, c.req.param("rid"));
  return serveFile(c, ref, leaf);
});
api.post("/uploads", async (c) => {
  const a = intent.parse(await c.req.json());
  // SQLite distinguishes case even when the underlying filesystem does not.
  a.id = a.id.toLowerCase();
  return exclusive(a.id, async () => {
    let row = await uploads.get(a.id);
    if (row && row.owner !== owner(c)) fail(404, "Media not found.");
    if (await jobs.get(a.id)) fail(409, "ID in use.");
    if (!row) {
      const release = await reserveUpload(
        owner(c),
        a.id,
        a.bytes,
        (await uploads.owned(owner(c))).filter((a) => a.state === "uploading")
          .length,
      );
      try {
        row = {
          owner: owner(c),
          ...a,
          created: Date.now(),
          state: "uploading",
          progress: 0,
          objectPrefix: files.objectPrefix,
          remoteId: await files.initiate(a.id),
          remoteParts: files.mode === "r2" ? [] : undefined,
        };
        await uploads.save(row);
      } finally {
        release();
      }
    }
    if (row.fingerprint !== a.fingerprint || row.bytes !== a.bytes)
      fail(409, "This is a different file.");
    const done = row.state !== "uploading" || (await files.assembled(row));
    const parts = done ? [] : await files.parts(row);
    return c.json({ id: a.id, parts, done, state: row.state });
  });
});
async function part(c: Context<Env>) {
  const a = await asset(c, c.req.param("id")!),
    n = Number(c.req.param("n"));
  if (
    locks.has(a.id) ||
    a.state !== "uploading" ||
    !Number.isInteger(n) ||
    n < 1 ||
    n > Math.ceil(a.bytes / PART)
  )
    fail(409, "Invalid upload part.");
  return { a, n };
}
api.post("/uploads/:id/parts/:n", async (c) => {
  const { a, n } = await part(c);
  return c.json({ url: (await files.sign(a, n)) ?? null });
});
api.post("/uploads/:id/parts/:n/ack", async (c) => {
  const ack = z
    .object({
      etag: z.string().min(1).max(256),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(await c.req.json());
  // Re-read after the await so acknowledgements from parallel lanes cannot overwrite one another.
  const { a, n } = await part(c);
  if (!a.remoteId) fail(409, "No remote upload.");
  if (a.remoteParts) {
    a.remoteParts = a.remoteParts.filter((p) => p.number !== n);
    a.remoteParts.push({ ...ack, number: n, bytes: partLength(a.bytes, n) });
    await uploads.save(a);
  }
  return c.body(null, 204);
});
api.put("/uploads/:id/parts/:n", async (c) => {
  const { a, n } = await part(c);
  await exclusive(a.id + ":" + n, async () => {
    await files.writePart(a, n, c.req.raw);
  });
  return c.body(null, 204);
});
api.post("/uploads/:id/complete", (c) =>
  exclusive(c.req.param("id"), async () => {
    const a = await asset(c, c.req.param("id"));
    if (a.state === "uploading") {
      if ([...locks].some((k) => k.startsWith(a.id + ":")))
        fail(409, "Parts still uploading.");
      await files.complete(a);
      await uploads.save({ ...a, remoteParts: undefined, state: "queued" });
      schedule();
    }
    return c.json({ id: a.id }, 202);
  }),
);
api.delete("/assets/:id", (c) =>
  exclusive(c.req.param("id"), async () => {
    const a = await asset(c, c.req.param("id"));
    if (
      a.state === "processing" ||
      a.state === "queued" ||
      [...locks].some((k) => k.startsWith(a.id + ":")) ||
      (await jobs.all()).some(
        (j) => working(j) && j.draft.clips.some((k) => k.asset === a.id),
      )
    )
      fail(409, "Media is still in use.");
    if (await assetInUse(owner(c), a.id))
      fail(409, "This media is used by a saved project.");
    await files.discard(a);
    await uploads.delete(a.id);
    return c.body(null, 204);
  }),
);
api.post("/exports", async (c) => {
  const { id, edit } = z
    .object({ id: z.string().uuid().toLowerCase(), edit: draft })
    .parse(await c.req.json());
  const existing = await jobs.get(id);
  if (existing) {
    if (existing.owner !== owner(c)) fail(404, "Export not found.");
    if (JSON.stringify(existing.draft) !== JSON.stringify(edit))
      fail(409, "ID already used for another edit.");
    return c.json(existing);
  }
  if ((await uploads.get(id)) || locks.has(id)) fail(409, "ID in use.");
  if ((await outstanding()) >= maxExports)
    fail(429, "The render queue is full. Wait for a job to finish.");
  if (
    lengthOf(edit) > MAX_FRAMES ||
    (edit.format === "png" && lengthOf(edit) !== 1)
  )
    fail(422, "Invalid export duration.");
  const ids = new Set<string>();
  let bytes = 0;
  for (const clip of edit.clips) {
    const a = await asset(c, clip.asset);
    if (a.state !== "ready" || !a.meta || locks.has(a.id))
      fail(409, "Wait for this source to finish processing.");
    if (
      a.meta.kind === "video"
        ? clip.start + clip.frames > a.meta.frames
        : clip.start !== 0
    )
      fail(422, "Clip outside source duration.");
    if (!ids.has(a.id)) bytes += a.bytes;
    ids.add(a.id);
  }
  if (bytes > 1_000_000_000)
    fail(422, "Use up to 1 GB of source files per export.");
  await checkExport(
    owner(c),
    id,
    edit.format,
    (await jobs.owned(owner(c))).filter(working).length,
  );
  const item: Job = {
    objectPrefix: files.objectPrefix,
    owner: owner(c),
    id,
    draft: edit,
    created: Date.now(),
    state: "queued",
    progress: 0,
  };
  await jobs.save(item);
  return c.json(item, 202);
});
api.post("/exports/:id/cancel", async (c) => {
  const item = await job(c, c.req.param("id"));
  if (item.photoExport && working(item)) {
    photoExports.get(item.id)?.abort();
    return c.json(item, 202);
  }
  await cancel(item.id);
  return c.json(await job(c, item.id));
});
api.get("/exports/:id", async (c) => c.json(await job(c, c.req.param("id"))));
api.delete("/exports/:id", async (c) => {
  const j = await job(c, c.req.param("id"));
  if (working(j)) fail(409, "Cancel the export first.");
  await files.eraseResult(j, output(j));
  await jobs.delete(j.id);
  return c.body(null, 204);
});
async function serveFile(
  c: Context,
  fileRef: files.StoredFile,
  leaf: string,
  download = false,
) {
  const { id } = fileRef;
  const url = await files.signedRead(fileRef, leaf, c.req.method === "HEAD");
  if (url) return c.redirect(url, 302);
  const file = files.path(id, leaf),
    size = await files.exists(file);
  if (!size) fail(404, "File unavailable.");
  const ext = leaf.split(".").pop();
  c.header(
    "Content-Type",
    ext === "png" ? "image/png" : ext === "jpg" ? "image/jpeg" : "video/mp4",
  );
  if (download)
    c.header(
      "Content-Disposition",
      'attachment; filename="editori-' + id.slice(0, 8) + "." + ext + '"',
    );
  c.header("Accept-Ranges", "bytes");
  const range = c.req.header("Range");
  let start = 0,
    end = size - 1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (!m[1] && !m[2])) fail(416, "Invalid range.");
    start = m[1] ? Number(m[1]) : Math.max(size - Number(m[2]), 0);
    end = m[1] && m[2] ? Math.min(end, Number(m[2])) : end;
    if (start > end) {
      c.header("Content-Range", "bytes */" + size);
      return c.body(null, 416);
    }
    c.header("Content-Range", "bytes " + start + "-" + end + "/" + size);
  }
  c.header("Content-Length", String(end - start + 1));
  if (c.req.method === "HEAD") return c.body(null, range ? 206 : 200);
  const body = Readable.toWeb(
    createReadStream(file, { start, end }),
  ) as ReadableStream;
  return c.body(body, range ? 206 : 200);
}
api.get("/assets/:id/:kind", async (c) => {
  const a = await asset(c, c.req.param("id"));
  if (a.state !== "ready") fail(404, "Source unavailable.");
  return serveFile(
    c,
    a,
    c.req.param("kind") === "thumbnail" ? "thumbnail.jpg" : preview(a),
  );
});
api.get("/exports/:id/download", async (c) => {
  const j = await job(c, c.req.param("id"));
  if (j.state !== "ready") fail(404, "Export unavailable.");
  return serveFile(c, j, output(j), true);
});

async function expireUploads() {
  for (const a of await uploads.all()) {
    if (a.state === "uploading" && Date.now() - a.created > 86400000) {
      await exclusive(a.id, async () => {
        if (
          (await uploads.get(a.id))?.state !== "uploading" ||
          [...locks].some((k) => k.startsWith(a.id + ":"))
        )
          return;
        await files.discard(a);
        await uploads.delete(a.id);
      });
    }
  }
}
const expire = () => serialize(expireUploads);
await recover();
serve({ fetch: api.fetch, hostname: "127.0.0.1", port }, () => {
  startBroker();
  console.log(
    "Editori media service • " + files.mode + " • http://127.0.0.1:" + port,
  );
  void expire().catch(console.error);
  setInterval(() => void expire().catch(console.error), 3600000).unref();
});
