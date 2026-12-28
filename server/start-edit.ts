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
  completeStart,
  consentFor,
  getProject,
  normalizeStartChat,
  requireGoogleMediaConsent,
  requireProject,
  saveProject,
} from "./projects";
import { uploads } from "./queue";
import { serialize } from "./catalogue";

const staleMs = 120_000;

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
  const { project, claim } = await serialize(async () => {
    const project = await refreshStart(await requireProject(owner, id));
    if (!project.start)
      throw new HTTPException(409, {
        message: "This project has no first instruction.",
      });
    if (project.start.status === "waiting_media")
      throw new HTTPException(409, {
        message: "Wait for the media to finish processing.",
      });
    if (project.start.status === "waiting_consent")
      throw new HTTPException(403, {
        message:
          "Allow Google to receive this media before sending the first edit.",
      });
    if (project.start.status !== "queued") return { project };
    const claim = {
      ...project.start,
      status: "running" as const,
      claimedAt: Date.now(),
      error: undefined,
    };
    project.start = claim;
    await saveProject(project);
    return { project, claim };
  });
  if (!claim) return project;
  const { requestId, prompt } = claim;
  try {
    if (project.mode === "photo") {
      const result = await proposePhoto(
        owner,
        photoRequest.parse({
          prompt,
          projectId: project.id,
          revision: project.revision,
          requestId,
        }),
        signal,
        true,
      );
      return result.project;
    }
    const options = videoStartOptions(prompt);
    if (options.analyze || options.captions)
      await requireGoogleMediaConsent(owner);
    const proposal = await proposeEdit(
      owner,
      {
        prompt,
        ...options,
        edit: project.edit as Draft,
        selected: 0,
        frame: 0,
      },
      await uploads.owned(owner),
      signal,
    );
    return await serialize(async () => {
      const latest = await requireProject(owner, id);
      if (
        latest.start?.requestId !== requestId ||
        latest.start.status !== "running"
      )
        return latest;
      if (
        latest.revision !== project.revision ||
        latest.proposal?.requestId !== project.proposal?.requestId
      )
        throw new HTTPException(409, {
          message: "This timeline changed. Retry the first instruction.",
        });
      latest.proposal = {
        kind: "video",
        projectId: latest.id,
        revision: latest.revision,
        requestId,
        edit: proposal.edit,
        order: proposal.order,
        reason: proposal.reason,
      };
      appendChat(latest, {
        id: randomUUID(),
        role: "assistant",
        text:
          proposal.reason ||
          "Review the proposed timeline, then apply or revise the request.",
        created: Date.now(),
        status: "ready",
        requestId,
      });
      completeStart(latest, requestId);
      return saveProject(latest);
    });
  } catch (error) {
    await serialize(async () => {
      const latest = await getProject(owner, id);
      if (
        latest?.start?.requestId !== requestId ||
        latest.start.status !== "running"
      )
        return;
      const message =
        error instanceof HTTPException
          ? error.message
          : "The first edit failed. Retry the instruction.";
      latest.start = { ...latest.start, status: "failed", error: message };
      normalizeStartChat(latest);
      await saveProject(latest);
    });
    throw error;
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
