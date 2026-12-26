import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPException } from "hono/http-exception";
import type { Asset, Draft } from "../shared/contracts";
import { analysisSource } from "./storage";
import { audioForCaptions, render, type Source } from "./media";
import { budget } from "./memory";

let preparing = false;
export async function timelineMedia(
  edit: Draft,
  assets: Map<string, Asset>,
  video: boolean,
  signal: AbortSignal,
) {
  const release = !preparing && budget.acquire(384);
  if (!release)
    throw new HTTPException(429, {
      message: "Media analysis is busy. Please try again shortly.",
    });
  preparing = true;
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), "editori-analysis-"));
    const files = new Map<string, Source>();
    let remaining = 512 * 1024 ** 2;
    for (const { asset } of edit.clips) {
      if (files.has(asset)) continue;
      const source = assets.get(asset)!;
      const { file, bytes } = await analysisSource(
        source,
        join(dir, "proxy-" + files.size),
        signal,
        remaining,
      );
      files.set(asset, { file, meta: source.meta! });
      remaining -= bytes;
    }
    const movie = join(dir, "timeline.mp4");
    const result = await render(
      { draft: { ...edit, format: "mp4" } },
      edit.clips.map((c) => files.get(c.asset)!),
      movie,
      signal,
      () => {},
      true,
    );
    if (result.bytes > 10 * 1024 ** 2)
      throw new HTTPException(422, {
        message: "This preview is too large to analyze. Shorten the timeline.",
      });
    const file = video ? movie : join(dir, "speech.wav");
    if (!video) await audioForCaptions(movie, file, signal);
    const data = await readFile(file, { encoding: "base64", signal });
    return { mimeType: video ? "video/mp4" : "audio/wav", data };
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(502, {
      message:
        "Couldn’t prepare the timeline for analysis. Check the previews or try a shorter cut.",
    });
  } finally {
    try {
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    } finally {
      release();
      preparing = false;
    }
  }
}
