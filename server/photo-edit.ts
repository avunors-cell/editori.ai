import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  cropForRatio,
  dimensions,
  isPhotoEdit,
  photoEdit,
  photoNeedsRetouch,
  type PhotoEdit,
  type Project,
} from "../shared/contracts";
import { generateImage, GeminiError, imageModel } from "./gemini";
import { digest } from "./media";
import {
  analysisSource,
  folder,
  path,
  publish,
  root,
} from "./storage";
import { uploads } from "./queue";
import {
  appendChat,
  consentFor,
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

function revisionFile(projectId: string, revisionId: string) {
  return join(root, projectId, "revision-" + revisionId + ".png");
}

export async function readRevision(project: Project, revisionId: string) {
  if (!isPhotoEdit(project.edit))
    throw new HTTPException(422, { message: "This is not a photo project." });
  if (!project.edit.versions.some((version) => version.id === revisionId))
    throw new HTTPException(404, { message: "Revision not found." });
  if (revisionId === project.edit.versions[0]?.id) {
    const asset = await uploads.get(project.edit.original);
    if (!asset || asset.owner !== project.owner || asset.state !== "ready")
      throw new HTTPException(404, { message: "Original photo unavailable." });
    const source = await analysisSource(
      asset,
      revisionFile(project.id, revisionId),
      AbortSignal.timeout(20_000),
      25_000_000,
    );
    return source.file;
  }
  const file = revisionFile(project.id, revisionId);
  try {
    await readFile(file);
    return file;
  } catch {
    throw new HTTPException(404, { message: "Revision file unavailable." });
  }
}

async function currentPhoto(project: Project) {
  const edit = project.edit as PhotoEdit;
  if (edit.applied) return readRevision(project, edit.applied);
  return readRevision(project, edit.versions[0].id);
}

function execute(args: string[], signal: AbortSignal) {
  const bin = process.env.FFMPEG_PATH || "ffmpeg";
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      bin,
      ["-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-y", ...args],
      { windowsHide: true, signal, timeout: 60_000, killSignal: "SIGKILL" },
    );
    let err = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      err += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(err || "Photo render failed.")),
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
) {
  const project = await requireProject(owner, request.projectId);
  if (project.mode !== "photo" || !isPhotoEdit(project.edit))
    throw new HTTPException(422, { message: "Open a photo project to retouch." });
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
    throw new HTTPException(422, { message: "Photo projects edit still images." });

  const wantsCrop = /\b(crop|square|vertical|landscape|resize|reframe|1080|720)\b/i.test(
    prompt,
  );
  const wantsRetouch = photoNeedsRetouch(prompt) || !wantsCrop;
  let revisionId: string | undefined;
  let reason: string | undefined;

  if (wantsRetouch) {
    if (!(await consentFor(owner)))
      throw new HTTPException(403, {
        message: "Allow Google to receive this photo before retouching.",
      });
    const status = imageEditStatus();
    if (!status.available && process.env.EDITORI_TEST_RETOUCH !== "1")
      throw new HTTPException(503, { message: status.reason! });
    const source = await currentPhoto(project);
    revisionId = randomUUID();
    await folder(project.id);
    const destination = revisionFile(project.id, revisionId);
    const temporary = destination.replace(/\.png$/, ".partial.png");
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
        await writeFile(temporary, Buffer.from(result.data, "base64"));
        reason = result.text || "Review the edited photo before applying it.";
      } catch (error) {
        if (error instanceof GeminiError)
          throw new HTTPException(502, { message: error.message });
        throw error;
      }
    }
    await publish(
      { id: project.id },
      "revision-" + revisionId + ".png",
      temporary,
      "image/png",
      signal,
    );
    project.edit = photoEdit.parse({
      ...project.edit,
      proposed: revisionId,
      versions: [
        ...project.edit.versions,
        {
          id: revisionId,
          kind: "retouch",
          created: Date.now(),
          prompt,
        },
      ],
    });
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
  project.proposal = proposal;
  appendChat(project, {
    id: randomUUID(),
    role: "assistant",
    text: reason || "Review the proposed photo edit before applying it.",
    created: Date.now(),
    status: "ready",
    requestId: request.requestId,
  });
  await saveProject(project);
  return { project, proposal };
}

export async function applyPhoto(
  owner: string,
  id: string,
  requestId: string,
) {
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
  const source = photo.applied
    ? await readRevision(project, photo.applied)
    : await readRevision(project, photo.versions[0].id);
  const { width, height } = dimensions({
    size: photo.size,
    ratio: photo.ratio,
    format: "png",
    clips: [],
  } as any);
  const crop = photo.crop;
  const filter =
    photo.fit === "contain"
      ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`
      : `crop=iw*${crop.width}:ih*${crop.height}:iw*${crop.x}:ih*${crop.y},scale=${width}:${height}`;
  await mkdir(join(root, project.id), { recursive: true });
  await execute(["-i", source, "-vf", filter, "-frames:v", "1", destination], signal);
  return {
    bytes: (await stat(destination)).size,
    sha256: await digest(destination),
  };
}

export { revisionFile, path };
