import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import {
  isPhotoEdit,
  needsGoogleMedia,
  videoStartOptions,
  type Draft,
  type Project,
} from "../shared/contracts";
import { proposeEdit } from "./ai-edit";
import { photoRequest, proposePhoto } from "./photo-edit";
import {
  appendChat,
  consentFor,
  normalizeStartChat,
  requireProject,
  saveProject,
} from "./projects";
import { uploads } from "./queue";

const staleMs = 120_000;
const starting = new Set<string>();

async function mediaReady(project: Project) {
  const assets = await uploads.owned(project.owner);
  if (project.mode === "photo") {
    const photo = project.edit;
    if (!isPhotoEdit(photo)) return false;
    const asset = assets.find((row) => row.id === photo.original);
    return asset?.state === "ready" && asset.meta?.kind === "image";
  }
  const timeline = project.edit as Draft;
  return (
    timeline.clips.length > 0 &&
    timeline.clips.every((clip) =>
      assets.some(
        (asset) => asset.id === clip.asset && asset.state === "ready",
      ),
    )
  );
}

export async function refreshStart(project: Project) {
  if (!project.start) return project;
  if (normalizeStartChat(project)) await saveProject(project);
  if (
    project.start.status === "running" &&
    project.start.claimedAt &&
    Date.now() - project.start.claimedAt > staleMs
  ) {
    project.start = {
      ...project.start,
      status: "failed",
      error: "The first edit timed out. Retry the instruction.",
    };
    await saveProject(project);
  }
  if (
    ["queued", "waiting_media", "waiting_consent"].includes(project.start.status)
  ) {
    const ready = await mediaReady(project);
    const options =
      project.mode === "video"
        ? videoStartOptions(project.start.prompt)
        : { analyze: false, captions: false };
    const consentNeeded = needsGoogleMedia(
      project.mode,
      project.start.prompt,
      options.analyze,
      options.captions,
    );
    const consented = Boolean(await consentFor(project.owner));
    const status = !ready
      ? "waiting_media"
      : consentNeeded && !consented
        ? "waiting_consent"
        : "queued";
    if (status !== project.start.status) {
      project.start = { ...project.start, status, ...options };
      await saveProject(project);
    }
  }
  return project;
}

export async function beginStart(
  owner: string,
  id: string,
  signal: AbortSignal,
) {
  let project = await refreshStart(await requireProject(owner, id));
  if (!project.start)
    throw new HTTPException(409, { message: "This project has no first instruction." });
  if (
    starting.has(id) ||
    ["running", "ready", "applied", "dismissed", "failed"].includes(
      project.start.status,
    )
  )
    return project;
  if (project.start.status === "waiting_media")
    throw new HTTPException(409, {
      message: "Wait for the media to finish processing.",
    });
  if (project.start.status === "waiting_consent")
    throw new HTTPException(403, {
      message: "Allow Google to receive this media before sending the first edit.",
    });
  starting.add(id);
  const requestId = project.start.requestId;
  project.start = {
    ...project.start,
    status: "running",
    claimedAt: Date.now(),
    error: undefined,
  };
  await saveProject(project);
  try {
    if (project.mode === "photo") {
      const result = await proposePhoto(
        owner,
        photoRequest.parse({
          prompt: project.start.prompt,
          projectId: project.id,
          revision: project.revision,
          requestId,
        }),
        signal,
      );
      project = result.project;
    } else {
      const options = videoStartOptions(project.start.prompt);
      const assets = await uploads.owned(owner);
      const proposal = await proposeEdit(
        owner,
        {
          prompt: project.start.prompt,
          analyze: options.analyze,
          captions: options.captions,
          edit: project.edit as Draft,
          selected: 0,
          frame: 0,
        },
        assets,
        signal,
      );
      project = await requireProject(owner, id);
      if (project.start?.requestId !== requestId) return project;
      project.proposal = {
        kind: "video",
        projectId: project.id,
        revision: project.revision,
        requestId,
        edit: proposal.edit,
        order: proposal.order,
        reason: proposal.reason,
      };
      appendChat(project, {
        id: randomUUID(),
        role: "assistant",
        text:
          proposal.reason ||
          "Review the proposed timeline, then apply or revise the request.",
        created: Date.now(),
        status: "ready",
        requestId,
      });
    }
    project = await requireProject(owner, id);
    if (project.start?.requestId !== requestId) return project;
    project.start = { ...project.start, status: "ready", error: undefined };
    project.chat = project.chat.map((message) =>
      message.role === "user" && message.status === "pending"
        ? { ...message, status: "ready" }
        : message,
    );
    return saveProject(project);
  } catch (error) {
    project = await requireProject(owner, id);
    if (project.start?.requestId === requestId) {
      const message =
        error instanceof HTTPException
          ? error.message
          : "The first edit failed. Retry the instruction.";
      project.start = { ...project.start, status: "failed", error: message };
      normalizeStartChat(project);
      await saveProject(project);
    }
    throw error;
  } finally {
    starting.delete(id);
  }
}

export async function retryStart(owner: string, id: string) {
  const project = await requireProject(owner, id);
  if (!project.start || !["failed", "ready"].includes(project.start.status))
    throw new HTTPException(409, {
      message: "Retry is available after a failed or reviewed first edit.",
    });
  project.start = {
    ...project.start,
    status: "queued",
    requestId: randomUUID(),
    error: undefined,
    claimedAt: undefined,
  };
  project.proposal = undefined;
  normalizeStartChat(project);
  return saveProject(await refreshStart(project));
}
