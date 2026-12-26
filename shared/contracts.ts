import { z } from "zod";

export const FPS = 30;
export const MAX_FRAMES = 60 * FPS;
export const PART = 8 * 1024 * 1024;
export const mediaTypes = ["mp4", "mov", "jpg", "jpeg", "png", "webp"] as const;
export const intent = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(240),
    bytes: z.number().int().positive().max(500_000_000),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
  .refine(({ name, bytes }) => {
    const ext = name.split(".").pop()?.toLowerCase() || "";
    return (
      mediaTypes.some((t) => t === ext) &&
      (["mov", "mp4"].includes(ext) || bytes <= 25_000_000)
    );
  }, "Choose an MP4 or MOV up to 500 MB, or a JPEG, PNG or WebP up to 25 MB.");

export type Metadata = {
  kind: "video" | "image";
  width: number;
  height: number;
  frames: number;
  audio: boolean;
  sha256: string;
};
export type Asset = z.infer<typeof intent> & {
  objectPrefix?: "editori";
  owner: string;
  created: number;
  state: "uploading" | "queued" | "processing" | "ready" | "failed";
  meta?: Metadata;
  progress: number;
  error?: string;
};
// Half-open frame ranges in the source, so reordering clips never moves speech
// relative to its audio. Global output times are derived only for rendering.
export const caption = z.strictObject({
  start: z.int().min(0).max(8999),
  end: z.int().min(1).max(9000),
  text: z
    .string()
    .trim()
    .min(1)
    .max(72)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
});
export type Caption = z.infer<typeof caption>;
export const draft = z
  .object({
    ratio: z.enum(["16:9", "9:16", "1:1"]),
    size: z.union([z.literal(720), z.literal(1080)]),
    format: z.enum(["mp4", "png"]),
    clips: z
      .array(
        z
          .object({
            asset: z.string().uuid(),
            start: z.number().int().min(0).max(9000),
            frames: z.number().int().min(1).max(MAX_FRAMES),
            fit: z.enum(["cover", "contain"]),
            mute: z.boolean(),
            captions: z.array(caption).max(100).optional(),
          })
          .strict()
          .refine(
            (c) =>
              !c.captions ||
              c.captions.every(
                (cue, i, list) =>
                  cue.start >= (i ? list[i - 1].end : c.start) &&
                  cue.start < cue.end &&
                  cue.end <= c.start + c.frames,
              ),
            "Caption times must be ordered and inside the clip.",
          ),
      )
      .min(1)
      .max(20),
  })
  .strict();
export type Draft = z.infer<typeof draft>;
export type Clip = Draft["clips"][number];
export function trimCaptions(clip: Clip): Clip {
  if (!clip.captions) return clip;
  const captions = clip.captions
    .map((c) => ({
      ...c,
      start: Math.max(clip.start, c.start),
      end: Math.min(clip.start + clip.frames, c.end),
    }))
    .filter((c) => c.start < c.end);
  return { ...clip, captions: captions.length ? captions : undefined };
}
export function timelineCaptions(edit: Draft) {
  let offset = 0;
  return edit.clips.flatMap((clip, index) => {
    const base = offset - clip.start;
    offset += clip.frames;
    return (clip.captions ?? []).map((cue, i) => ({
      ...cue,
      start: base + cue.start,
      end: base + cue.end,
      index,
      i,
    }));
  });
}
export function captionStyle(edit: Draft) {
  const { width, height } = dimensions(edit);
  return {
    fontSize: Math.round(Math.min(width * 0.056, height * 0.063)),
    margin: Math.round(height * 0.09),
  };
}
export type Job = {
  objectPrefix?: "editori";
  owner: string;
  id: string;
  created: number;
  draft: Draft;
  state: "queued" | "rendering" | "ready" | "failed" | "cancelled";
  progress: number;
  error?: string;
  bytes?: number;
  sha256?: string;
  attempts?: number;
  started?: number;
  finished?: number;
  availableAt?: number;
  workerHost?: string;
  artifact?: string;
};
export type Part = {
  number: number;
  etag: string;
  bytes: number;
  sha256?: string;
};

export function dimensions({ size, ratio }: Draft) {
  const wide = (size * 16) / 9;
  return {
    width: ratio === "16:9" ? wide : size,
    height: ratio === "9:16" ? wide : size,
  };
}
export function lengthOf(d: Draft) {
  return d.clips.reduce((sum, c) => sum + c.frames, 0);
}
export function partLength(bytes: number, n: number) {
  return Math.min(PART, bytes - (n - 1) * PART);
}
export const initial: Draft = {
  size: 1080,
  ratio: "16:9",
  format: "mp4",
  clips: [],
};
