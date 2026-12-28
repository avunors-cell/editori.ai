import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  cropForRatio,
  dimensions,
  isPhotoEdit,
  MAX_PHOTO_VERSIONS,
  photoEdit,
  photoNeedsRetouch,
  type PhotoEdit,
  type Project,
} from "../shared/contracts";
import { generateImage, GeminiError, imageModel } from "./gemini";
import { digest } from "./media";
import {
  fetchPublished,
  folder,
  publish,
  removePublished,
  root,
  type StoredFile,
} from "./storage";
import { uploads } from "./queue";
import { serialize } from "./catalogue";
import {
  appendChat,
  completeStart,
  requireGoogleMediaConsent,
  requireProject,
  saveProject,
} from "./projects";

export const photoRequest = z.strictObject({
  prompt: z.string().trim().min(1).max(600),
  projectId: z.string().uuid(),
  revision: z.number().int().positive(),
  requestId: z.string().uuid(),
});

export function imageEditStatus() {
  const key = Boolean(process.env.GEMINI_API_KEY?.trim());
  return {
    available: key,
    model: imageModel,
    reason: key
      ? undefined
      : "Photo retouching needs a Google AI Studio key with access to an image editing model. Set GEMINI_API_KEY on the media server.",
  };
}

const revisionLeaf = (id: string) => "revision-" + id + ".png";
const maxPhotoBytes = 25_000_000;
const recentRetouches: { owner: string; time: number }[] = [];
const activeRetouches = new Set<string>();

function reserveRetouch(owner: string) {
  const now = Date.now();
  while (recentRetouches.length && recentRetouches[0].time <= now - 60_000)
    recentRetouches.shift();
  if (
    activeRetouches.has(owner) ||
    activeRetouches.size >= 2 ||
    recentRetouches.length >= 12 ||
    recentRetouches.filter((request) => request.owner === owner).length >= 3
  )
    throw new HTTPException(429, {
      message: "Too many photo retouch requests. Try again in a minute.",
    });
  recentRetouches.push({ owner, time: now });
  activeRetouches.add(owner);
}

export async function photoRevisionSource(
  project: Project,
  revisionId: string,
): Promise<{ ref: StoredFile; leaf: string }> {
  if (!isPhotoEdit(project.edit))
    throw new HTTPException(422, { message: "This is not a photo project." });
  if (!project.edit.versions.some((version) => version.id === revisionId))
    throw new HTTPException(404, { message: "Revision not found." });
  if (revisionId === project.edit.versions[0]?.id) {
    const asset = await uploads.get(project.edit.original);
    if (
      !asset ||
      asset.owner !== project.owner ||
      asset.state !== "ready" ||
      asset.meta?.kind !== "image"
    )
      throw new HTTPException(404, { message: "Original photo unavailable." });
    return { ref: asset, leaf: "preview.png" };
  }
  return { ref: { id: project.id }, leaf: revisionLeaf(revisionId) };
}

function execute(args: string[], signal: AbortSignal) {
  const bin = process.env.FFMPEG_PATH || "ffmpeg";
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      bin,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-xerror",
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        "image2,png_pipe,jpeg_pipe,webp_pipe",
        ...args,
      ],
      { windowsHide: true, signal, timeout: 60_000, killSignal: "SIGKILL" },
    );
    let stderr = "";
    let spawnError: Error | undefined;
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2048);
    });
    child.on("error", (error) => {
      spawnError = error;
    });
    child.on("close", (code) =>
      code === 0 && !spawnError
        ? resolve()
        : reject(spawnError ?? new Error(stderr || "Photo render failed.")),
    );
  });
}

async function fixtureRetouch(
  source: string,
  destination: string,
  signal: AbortSignal,
) {
  await execute(
    ["-i", source, "-vf", "hue=h=28:s=1.15,eq=contrast=1.05", destination],
    signal,
  );
}

export async function proposePhoto(
  owner: string,
  request: z.infer<typeof photoRequest>,
  signal: AbortSignal,
  firstEdit = false,
) {
  const project = await requireProject(owner, request.projectId);
  if (project.mode !== "photo" || !isPhotoEdit(project.edit))
    throw new HTTPException(422, {
      message: "Open a photo project to retouch.",
    });
  if (project.revision !== request.revision)
    throw new HTTPException(409, {
      message: "This photo changed. Request another preview.",
    });
  const prompt = request.prompt;
  const asset = await uploads.get(project.edit.original);
  if (!asset || asset.owner !== owner || asset.state !== "ready" || !asset.meta)
    throw new HTTPException(409, {
      message: "Wait for the photo to finish processing.",
    });
  if (asset.meta.kind !== "image")
    throw new HTTPException(422, {
      message: "Photo projects edit still images.",
    });

  const wantsCrop =
    /\b(crop|square|vertical|landscape|resize|reframe|1080|720)\b/i.test(
      prompt,
    );
  const wantsRetouch = photoNeedsRetouch(prompt) || !wantsCrop;
  const revisionId = wantsRetouch ? randomUUID() : undefined;
  let reason: string | undefined;
  let release: (() => void) | undefined;
  let temporaryDir: string | undefined;
  let publishing = false;
  const revisionRef = { id: project.id };
  try {
    if (revisionId) {
      await requireGoogleMediaConsent(owner);
      const status = imageEditStatus();
      if (!status.available && process.env.EDITORI_TEST_RETOUCH !== "1")
        throw new HTTPException(503, { message: status.reason! });
      if (project.edit.versions.length >= MAX_PHOTO_VERSIONS)
        throw new HTTPException(409, {
          message: "This photo has reached its revision limit.",
        });
      reserveRetouch(owner);
      release = () => {
        activeRetouches.delete(owner);
      };
      temporaryDir = await mkdtemp(join(root, "photo-"));
      const { ref, leaf } = await photoRevisionSource(
        project,
        project.edit.applied ?? project.edit.versions[0].id,
      );
      const { file: source } = await fetchPublished(
        ref,
        leaf,
        join(temporaryDir, "source.png"),
        signal,
        maxPhotoBytes,
      );
      await folder(project.id);
      const temporary = join(temporaryDir, "result.png");
      if (process.env.EDITORI_TEST_RETOUCH === "1") {
        await fixtureRetouch(source, temporary, signal);
        reason = "Test retouch preview.";
      } else {
        const bytes = await readFile(source);
        try {
          const result = await generateImage(
            prompt,
            {
              mimeType: "image/png",
              data: bytes.toString("base64"),
            },
            signal,
          );
          const image = Buffer.from(result.data, "base64");
          if (image.length > maxPhotoBytes)
            throw new HTTPException(502, {
              message: "The retouched photo is too large.",
            });
          if (result.mimeType === "image/png") {
            await writeFile(temporary, image);
          } else {
            const input = join(temporaryDir, "generated-image");
            await writeFile(input, image);
            await execute(["-i", input, "-frames:v", "1", temporary], signal);
          }
          reason = result.text || "Review the edited photo before applying it.";
        } catch (error) {
          if (error instanceof GeminiError)
            throw new HTTPException(502, { message: error.message });
          throw error;
        }
      }
      publishing = true;
      await publish(
        revisionRef,
        revisionLeaf(revisionId),
        temporary,
        "image/png",
        signal,
      );
    }

    const ratio = /\bsquare\b/i.test(prompt)
      ? "1:1"
      : /\bvertical\b/i.test(prompt)
        ? "9:16"
        : /\blandscape\b/i.test(prompt)
          ? "16:9"
          : project.edit.ratio;
    const size = /\b720\b/.test(prompt) ? 720 : project.edit.size;
    const crop = wantsCrop
      ? cropForRatio(ratio, asset.meta.width, asset.meta.height)
      : undefined;
    const proposal = {
      kind: "photo" as const,
      projectId: project.id,
      revision: project.revision,
      requestId: request.requestId,
      revisionId,
      crop,
      ratio: wantsCrop ? ratio : undefined,
      size: wantsCrop ? size : undefined,
      fit: wantsCrop ? ("cover" as const) : undefined,
      reason,
    };
    return await serialize(async () => {
      const latest = await requireProject(owner, project.id);
      if (
        !isPhotoEdit(latest.edit) ||
        latest.revision !== request.revision ||
        latest.proposal?.requestId !== project.proposal?.requestId ||
        (firstEdit &&
          (latest.start?.requestId !== request.requestId ||
            latest.start.status !== "running"))
      )
        throw new HTTPException(409, {
          message: "This photo changed. Request another preview.",
        });
      if (revisionId) {
        latest.edit = photoEdit.parse({
          ...latest.edit,
          proposed: revisionId,
          versions: [
            ...latest.edit.versions,
            { id: revisionId, kind: "retouch", created: Date.now(), prompt },
          ],
        });
      }
      latest.proposal = proposal;
      appendChat(latest, {
        id: randomUUID(),
        role: "assistant",
        text: reason || "Review the proposed photo edit before applying it.",
        created: Date.now(),
        status: "ready",
        requestId: request.requestId,
      });
      if (firstEdit) completeStart(latest, request.requestId);
      await saveProject(latest);
      return { project: latest, proposal };
    });
  } catch (error) {
    if (publishing && revisionId)
      await removePublished(revisionRef, revisionLeaf(revisionId)).catch(
        () => {},
      );
    throw error;
  } finally {
    release?.();
    if (temporaryDir)
      await rm(temporaryDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function applyPhoto(owner: string, id: string, requestId: string) {
  const project = await requireProject(owner, id);
  if (!project.proposal || project.proposal.kind !== "photo")
    throw new HTTPException(409, { message: "No photo proposal to apply." });
  if (project.proposal.requestId !== requestId)
    throw new HTTPException(409, {
      message: "That proposal belongs to another request.",
    });
  if (project.proposal.revision !== project.revision)
    throw new HTTPException(409, {
      message: "This photo changed. Request another preview.",
    });
  const photo = project.edit as PhotoEdit;
  project.undo = { edit: photo, revision: project.revision };
  const next: PhotoEdit = {
    ...photo,
    applied: project.proposal.revisionId ?? photo.applied,
    proposed: null,
    crop: project.proposal.crop ?? photo.crop,
    ratio: project.proposal.ratio ?? photo.ratio,
    size: project.proposal.size ?? photo.size,
    fit: project.proposal.fit ?? photo.fit,
  };
  project.edit = next;
  project.proposal = undefined;
  if (project.start && project.start.requestId === requestId)
    project.start = { ...project.start, status: "applied" };
  project.revision += 1;
  return saveProject(project);
}

export async function undoPhoto(owner: string, id: string) {
  const project = await requireProject(owner, id);
  if (!project.undo || !isPhotoEdit(project.undo.edit))
    throw new HTTPException(409, { message: "Nothing to undo." });
  project.edit = project.undo.edit;
  project.undo = undefined;
  project.proposal = undefined;
  project.revision += 1;
  return saveProject(project);
}

export async function renderPhoto(
  project: Project,
  destination: string,
  signal: AbortSignal,
) {
  const photo = project.edit as PhotoEdit;
  const { ref, leaf } = await photoRevisionSource(
    project,
    photo.applied ?? photo.versions[0].id,
  );
  const { width, height } = dimensions({
    size: photo.size,
    ratio: photo.ratio,
    format: "png",
    clips: [],
  });
  const crop = photo.crop;
  const filter =
    photo.fit === "contain"
      ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`
      : `crop=iw*${crop.width}:ih*${crop.height}:iw*${crop.x}:ih*${crop.y},scale=${width}:${height}`;
  const temporaryDir = await mkdtemp(join(root, "photo-"));
  try {
    const { file } = await fetchPublished(
      ref,
      leaf,
      join(temporaryDir, "source.png"),
      signal,
      maxPhotoBytes,
    );
    await execute(
      ["-i", file, "-vf", filter, "-frames:v", "1", destination],
      signal,
    );
  } finally {
    await rm(temporaryDir, { recursive: true, force: true }).catch(() => {});
  }
  return {
    bytes: (await stat(destination)).size,
    sha256: await digest(destination),
  };
}
