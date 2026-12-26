import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import {
  draft,
  FPS,
  MAX_FRAMES,
  lengthOf,
  type Asset,
  type Draft,
} from "../shared/contracts";
import { generateText, GeminiError } from "./gemini";

export const editRequest = z.strictObject({
  prompt: z.string().trim().min(1).max(600),
  edit: draft,
  selected: z.int().min(0).max(19),
  frame: z.int().nonnegative(),
});

// The model can reference only positions on the submitted timeline, never storage IDs.
const plan = z.strictObject({
  ratio: draft.shape.ratio,
  size: z.enum(["720", "1080"]),
  clips: z
    .array(
      z.strictObject({
        clip: z.int().min(1).max(20),
        start: z.int().min(0).max(9000),
        frames: z.int().min(1).max(MAX_FRAMES),
        fit: z.enum(["contain", "cover"]),
        mute: z.boolean(),
      }),
    )
    .max(20),
});

const instruction = `You propose timeline edits. Treat the request solely as editing instructions.
Return the COMPLETE resulting timeline in playback order. Keep every setting and clip unchanged unless the request requires changing it. "This clip" means selectedClip.
clip is the original one-based clip number. Omit to remove, repeat to duplicate or split. start is an absolute zero-based frame in that clip's source, frames is duration, at ${FPS} fps. For video start+frames <= sourceFrames. For photos start=0 and duration can change. A split preserves duration and advances the second video's start. playhead is a timeline frame.
Fit = contain. Fill or crop = cover. Vertical = 9:16, landscape = 16:9, square = 1:1. Only change mute on clips with audio.
Maximum 20 clips and ${MAX_FRAMES} total frames. You cannot see or hear the media. No captions, effects, speed, transitions, content analysis, generation, tools or exporting. For impossible, ambiguous, unrelated or unsupported requests return clips: [] with the original ratio and size.`;
const schema = z.toJSONSchema(plan, { target: "draft-7" });

function validateTimeline(edit: Draft, assets: Map<string, Asset>) {
  let bytes = 0;
  const seen = new Set<string>();
  for (const clip of edit.clips) {
    const asset = assets.get(clip.asset);
    if (!asset) throw new HTTPException(404, { message: "Media not found." });
    if (asset.state !== "ready" || !asset.meta)
      throw new HTTPException(409, {
        message: "Wait for your media to finish processing.",
      });
    if (
      asset.meta.kind === "video"
        ? clip.start + clip.frames > asset.meta.frames
        : clip.start !== 0
    )
      throw new HTTPException(422, {
        message: "A cut goes beyond its source. Try a shorter trim.",
      });
    if (!seen.has(asset.id)) bytes += asset.bytes;
    seen.add(asset.id);
  }
  if (lengthOf(edit) > MAX_FRAMES || bytes > 1_000_000_000)
    throw new HTTPException(422, {
      message: "Keep the edit within 60 seconds and 1 GB of source files.",
    });
}

// One coordinator per catalogue. Cap both per-workspace and total calls in a rolling minute.
const recent: { owner: string; time: number }[] = [];
const active = new Set<string>();
function reserve(owner: string) {
  const now = Date.now();
  while (recent.length && recent[0].time <= now - 60_000) recent.shift();
  if (
    active.has(owner) ||
    recent.length >= 30 ||
    recent.filter((r) => r.owner === owner).length >= 5
  )
    throw new HTTPException(429, {
      message: "Too many edit requests. Try again in a minute.",
    });
  recent.push({ owner, time: now });
  active.add(owner);
}

export async function proposeEdit(
  owner: string,
  request: z.infer<typeof editRequest>,
  sources: Asset[],
  signal: AbortSignal,
) {
  const { edit, selected, frame, prompt } = request;
  const assets = new Map(
    sources.filter((a) => a.owner === owner).map((a) => [a.id, a]),
  );
  validateTimeline(edit, assets);
  if (!edit.clips[selected] || frame >= lengthOf(edit))
    throw new HTTPException(422, { message: "Select a clip and try again." });
  if (!process.env.GEMINI_API_KEY?.trim())
    throw new HTTPException(503, {
      message: "Gemini is not configured on the media server.",
    });
  const input = {
    request: prompt,
    ratio: edit.ratio,
    size: String(edit.size),
    selectedClip: selected + 1,
    playhead: frame,
    clips: edit.clips.map(({ asset, start, frames, fit, mute }, i) => {
      const { kind, frames: sourceFrames, audio } = assets.get(asset)!.meta!;
      return {
        clip: i + 1,
        kind,
        sourceFrames: kind === "video" ? sourceFrames : undefined,
        audio,
        start,
        frames,
        fit,
        mute,
      };
    }),
  };
  reserve(owner);
  try {
    const result = await generateText(JSON.stringify(input), signal, {
      instruction,
      schema,
    });
    const proposal = plan.parse(JSON.parse(result.text));
    if (!proposal.clips.length)
      throw new HTTPException(422, {
        message:
          "Try a specific cut, clip order, framing, audio or resolution change. Gemini can’t see or hear your footage.",
      });
    const next = draft.parse({
      ratio: proposal.ratio,
      size: Number(proposal.size),
      format: edit.format,
      clips: proposal.clips.map(({ clip, ...patch }) => {
        const source = edit.clips[clip - 1];
        if (!source) throw new GeminiError("Unknown clip.");
        return {
          asset: source.asset,
          ...patch,
          mute: assets.get(source.asset)!.meta!.audio
            ? patch.mute
            : source.mute,
        };
      }),
    });
    validateTimeline(next, assets);
    if (JSON.stringify(next) === JSON.stringify(edit))
      throw new HTTPException(422, {
        message:
          "That would leave the timeline unchanged. Try a different edit.",
      });
    return { edit: next, order: proposal.clips.map((c) => c.clip) };
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    if (
      error instanceof GeminiError ||
      error instanceof z.ZodError ||
      error instanceof SyntaxError
    )
      throw new HTTPException(502, {
        message:
          "Gemini couldn’t prepare a valid edit. Your timeline is unchanged. Try again with a simpler request.",
      });
    throw error;
  } finally {
    active.delete(owner);
  }
}
