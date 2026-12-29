import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  draft,
  aiProviders,
  emptyVideo,
  initialPhoto,
  isPhotoEdit,
  mediaRecipient,
  photoEdit,
  projectMode,
  projectName,
  projectStart,
  type ChatMessage,
  type AIProvider,
  type Draft,
  type PhotoEdit,
  type Project,
  type ProjectMode,
  type ProjectSummary,
} from "../shared/contracts";
import { selectedAIProvider } from "./ai-provider";
import { db, json, managed, sqlite } from "./catalogue";
import { uploads } from "./queue";

sqlite?.exec(`
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('video','photo')),
  body TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS project_owner ON projects(owner, updated DESC);
`);
if (managed) {
  // The production role has data access only. Apply the Supabase migrations first.
  await db.run("SELECT id FROM projects LIMIT 0");
  await db.run(
    "SELECT migrated_draft, google_consent, onboarding_use FROM accounts LIMIT 0",
  );
  if (selectedAIProvider() === "openrouter")
    await db.run("SELECT openrouter_consent FROM accounts LIMIT 0");
} else {
  const accountColumns = sqlite!.prepare("PRAGMA table_info(accounts)").all();
  const addColumn = async (name: string, type: string) => {
    if (!accountColumns.some((column) => column.name === name))
      await db.run("ALTER TABLE accounts ADD COLUMN " + name + " " + type);
  };
  await addColumn("migrated_draft", "INTEGER DEFAULT 0");
  await addColumn("google_consent", "INTEGER");
  await addColumn("openrouter_consent", "INTEGER");
  await addColumn("onboarding_use", "TEXT");
}

function fail(status: 400 | 403 | 404 | 409 | 422, message: string): never {
  throw new HTTPException(status, { message });
}

function decode(row: { body: string }): Project {
  return JSON.parse(row.body) as Project;
}

function summary(project: Project): ProjectSummary {
  const thumbnail = project.media[0];
  return {
    id: project.id,
    name: project.name,
    mode: project.mode,
    created: project.created,
    updated: project.updated,
    revision: project.revision,
    thumbnail,
  };
}

export async function listProjects(owner: string) {
  await migrateDraft(owner);
  const rows = await db.query(
    "SELECT body FROM projects WHERE owner=? ORDER BY updated DESC, id DESC",
    owner,
  );
  return rows.map((row) => summary(decode(row)));
}

export async function getProject(owner: string, id: string) {
  const row = await db.get(
    "SELECT body FROM projects WHERE id=? AND owner=?",
    id,
    owner,
  );
  return row ? decode(row) : undefined;
}

export async function requireProject(owner: string, id: string) {
  return (await getProject(owner, id)) ?? fail(404, "Project not found.");
}

export async function saveProject(project: Project) {
  project.updated = Date.now();
  await db.run(
    "INSERT INTO projects(id,owner,name,mode,body,created,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, body=excluded.body, updated=excluded.updated WHERE projects.owner=excluded.owner",
    project.id,
    project.owner,
    project.name,
    project.mode,
    JSON.stringify(project),
    project.created,
    project.updated,
  );
  return project;
}

export async function deleteProject(owner: string, id: string) {
  const project = await requireProject(owner, id);
  await db.run("DELETE FROM projects WHERE id=? AND owner=?", id, owner);
  return project;
}

export const createInput = z
  .strictObject({
    name: projectName,
    mode: projectMode,
    prompt: z.string().trim().min(1).max(600),
    media: z.array(z.string().uuid()).max(20).default([]),
    pendingUpload: z
      .strictObject({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(240),
        fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .optional(),
    consent: z.boolean().optional(),
    consentProvider: z.enum(aiProviders).optional(),
  })
  .refine(
    (value) => value.media.length > 0 || value.pendingUpload,
    "Add media before creating the project.",
  );

export async function createProject(
  owner: string,
  input: z.infer<typeof createInput>,
) {
  if (input.consent) await recordConsent(owner, input.consentProvider);
  const assets = await uploads.owned(owner);
  for (const id of input.media) {
    const asset = assets.find((row) => row.id === id);
    if (!asset) fail(404, "Media not found.");
  }
  const now = Date.now();
  const media = [...input.media];
  if (input.pendingUpload && !media.includes(input.pendingUpload.id))
    media.push(input.pendingUpload.id);
  const ready = input.media
    .map((id) => assets.find((row) => row.id === id))
    .filter((row) => row?.state === "ready" && row.meta);
  if (input.mode === "photo") {
    const image = ready.find((row) => row?.meta?.kind === "image");
    if (ready.length && !image)
      fail(422, "Photo projects need a JPEG, PNG or WebP image.");
  }
  const photoAsset =
    ready.find((row) => row?.meta?.kind === "image")?.id ??
    input.media[0] ??
    input.pendingUpload!.id;
  const videoClips = ready
    .filter((row) => row?.meta)
    .slice(0, 20)
    .map((row) => ({
      asset: row!.id,
      start: 0,
      frames: Math.min(
        1800,
        row!.meta!.kind === "image" ? 150 : row!.meta!.frames,
      ),
      fit: "contain" as const,
      mute: false,
    }));
  const project: Project = {
    id: randomUUID(),
    owner,
    name: input.name,
    mode: input.mode,
    created: now,
    updated: now,
    revision: 1,
    media,
    pendingUpload: input.pendingUpload,
    edit:
      input.mode === "photo"
        ? initialPhoto(photoAsset)
        : { ...emptyVideo, clips: videoClips },
    chat: [
      {
        id: randomUUID(),
        role: "user",
        text: input.prompt,
        created: now,
        status: "pending",
      },
    ],
    start: {
      prompt: input.prompt,
      status: ready.length ? "queued" : "waiting_media",
      requestId: randomUUID(),
    },
  };
  return saveProject(project);
}

export const saveInput = z.strictObject({
  name: projectName.optional(),
  edit: z.union([
    draft.extend({ clips: z.array(draft.shape.clips.element).max(20) }),
    photoEdit,
  ]),
  chat: z
    .array(
      z.strictObject({
        id: z.string().uuid(),
        role: z.enum(["user", "assistant"]),
        text: z.string().trim().min(1).max(1200),
        created: z.number().int().nonnegative(),
        status: z.enum(["pending", "ready", "failed"]).optional(),
        requestId: z.string().uuid().optional(),
      }),
    )
    .max(40)
    .optional(),
  media: z.array(z.string().uuid()).max(40).optional(),
  pendingUpload: z
    .strictObject({
      id: z.string().uuid(),
      name: z.string().trim().min(1).max(240),
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .nullable()
    .optional(),
  revision: z.number().int().positive().optional(),
});

export async function updateProject(
  owner: string,
  id: string,
  input: z.infer<typeof saveInput>,
) {
  const project = await requireProject(owner, id);
  if (project.mode === "photo" && !isPhotoEdit(input.edit))
    fail(422, "Photo projects store a photo edit.");
  if (project.mode === "video" && isPhotoEdit(input.edit))
    fail(422, "Video projects store a timeline.");
  const owned = new Set((await uploads.owned(owner)).map((row) => row.id));
  const media = input.media ?? project.media;
  for (const asset of media)
    if (!owned.has(asset) && asset !== project.pendingUpload?.id)
      fail(404, "Media not found.");
  if (project.mode === "video") {
    const timeline = input.edit as Draft;
    for (const clip of timeline.clips)
      if (!owned.has(clip.asset) && clip.asset !== project.pendingUpload?.id)
        fail(404, "Media not found.");
  } else {
    const photo = input.edit as PhotoEdit;
    if (
      !owned.has(photo.original) &&
      photo.original !== project.pendingUpload?.id
    )
      fail(404, "Media not found.");
  }
  const next: Project = {
    ...project,
    name: input.name ?? project.name,
    edit: input.edit,
    chat: input.chat ?? project.chat,
    media,
    pendingUpload:
      input.pendingUpload === null
        ? undefined
        : (input.pendingUpload ?? project.pendingUpload),
    revision:
      JSON.stringify(input.edit) === JSON.stringify(project.edit)
        ? project.revision
        : project.revision + 1,
  };
  return saveProject(next);
}

export async function migrateDraft(owner: string) {
  const account = await db.get(
    "SELECT draft, migrated_draft FROM accounts WHERE id=?",
    owner,
  );
  if (!account || Number(account.migrated_draft)) return;
  const raw = account.draft ? String(account.draft) : "";
  if (!raw) return;
  await db.run("UPDATE accounts SET migrated_draft=1 WHERE id=?", owner);
  let saved: Draft;
  try {
    saved = draft
      .extend({ clips: z.array(draft.shape.clips.element).max(20) })
      .parse(JSON.parse(raw));
  } catch {
    return;
  }
  const assets = await uploads.owned(owner);
  const clips = saved.clips.filter((clip) =>
    assets.some((asset) => asset.id === clip.asset),
  );
  const now = Date.now();
  const project: Project = {
    id: randomUUID(),
    owner,
    name: "Untitled project",
    mode: "video",
    created: now,
    updated: now,
    revision: 1,
    media: [...new Set(clips.map((clip) => clip.asset))],
    edit: { ...saved, clips },
    chat: [],
  };
  await saveProject(project);
}

export const consentInput = z.strictObject({
  provider: z.enum(aiProviders).optional(),
});

export async function requestedConsentProvider(request: Request) {
  const text = await request.text();
  return consentInput.parse(text ? JSON.parse(text) : {}).provider;
}

const consentColumn = (provider: AIProvider) =>
  provider === "openrouter" ? "openrouter_consent" : "google_consent";

export async function consentFor(owner: string, provider = selectedAIProvider()) {
  const row = await db.get(
    "SELECT " + consentColumn(provider) + " AS consent FROM accounts WHERE id=?",
    owner,
  );
  return Boolean(Number(row?.consent));
}

export async function requireMediaConsent(owner: string) {
  const provider = selectedAIProvider();
  if (!(await consentFor(owner, provider)))
    throw new HTTPException(403, {
      message: `Allow ${mediaRecipient(provider)} to receive this media before sending it.`,
    });
}

export async function recordConsent(owner: string, provider: AIProvider = "google") {
  if (provider !== selectedAIProvider())
    fail(409, "The AI provider changed. Reload the editor before sharing media.");
  await db.run(
    "UPDATE accounts SET " + consentColumn(provider) + "=? WHERE id=?",
    Date.now(),
    owner,
  );
  return provider;
}

export async function referencedAssets(owner: string) {
  const rows = await db.query("SELECT body FROM projects WHERE owner=?", owner);
  const ids = new Set<string>();
  for (const row of rows) {
    const project = decode(row);
    for (const id of project.media) ids.add(id);
    if (project.pendingUpload) ids.add(project.pendingUpload.id);
    if (project.mode === "video") {
      for (const clip of (project.edit as Draft).clips) ids.add(clip.asset);
    } else {
      const photo = project.edit as PhotoEdit;
      ids.add(photo.original);
      ids.add(photo.asset);
    }
  }
  return ids;
}

export async function assetInUse(owner: string, id: string) {
  return (await referencedAssets(owner)).has(id);
}

export function appendChat(project: Project, message: ChatMessage) {
  project.chat = [...project.chat, message].slice(-40);
}

export function completeStart(project: Project, requestId: string) {
  const start = project.start;
  if (start?.requestId !== requestId) return;
  project.start = { ...start, status: "ready", error: undefined };
  project.chat = project.chat.map((message) =>
    message.role === "user" && message.text === start.prompt
      ? { ...message, status: "ready" }
      : message,
  );
}

export function normalizeStartChat(project: Project) {
  if (!project.start) return false;
  const prompt = project.start.prompt;
  const error = project.start.error;
  const kept: ChatMessage[] = [];
  let keptPrompt = false;
  for (const message of project.chat) {
    if (message.role === "user" && message.text === prompt) {
      if (keptPrompt) continue;
      keptPrompt = true;
      kept.push(message);
      continue;
    }
    if (
      message.role === "assistant" &&
      (message.status === "failed" || (error && message.text === error))
    )
      continue;
    kept.push(message);
  }
  if (!keptPrompt) {
    kept.unshift({
      id: project.start.requestId,
      role: "user",
      text: prompt,
      created: project.created,
      status: project.start.status === "failed" ? "failed" : "ready",
    });
  } else if (project.start.status === "failed") {
    const index = kept.findIndex(
      (message) => message.role === "user" && message.text === prompt,
    );
    if (index >= 0) kept[index] = { ...kept[index], status: "failed" };
  }
  const changed = JSON.stringify(kept) !== JSON.stringify(project.chat);
  project.chat = kept;
  return changed;
}

export { projectStart };
