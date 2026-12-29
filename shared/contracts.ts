import { z } from "zod";

export const onboardingOptions = [
  ["social", "Social media"],
  ["client", "Client work"],
  ["business", "My business or team"],
  ["education", "School or teaching"],
  ["personal", "Personal projects"],
  ["other", "Something else"],
] as const;

export const onboardingAnswer = z.enum([
  ...onboardingOptions.map(([value]) => value),
  "skipped",
]);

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
  photoExport?: true;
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

export const projectName = z.string().trim().min(1).max(80);
export const projectMode = z.enum(["video", "photo"]);
export type ProjectMode = z.infer<typeof projectMode>;
export const startStatus = z.enum([
  "queued",
  "waiting_media",
  "waiting_consent",
  "running",
  "ready",
  "failed",
  "applied",
  "dismissed",
]);
export type StartStatus = z.infer<typeof startStatus>;
export const chatMessage = z.strictObject({
  id: z.string().uuid(),
  role: z.enum(["user", "assistant"]),
  text: z.string().trim().min(1).max(1200),
  created: z.number().int().nonnegative(),
  status: z.enum(["pending", "ready", "failed"]).optional(),
  requestId: z.string().uuid().optional(),
});
export type ChatMessage = z.infer<typeof chatMessage>;
export const cropBox = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.05).max(1),
  height: z.number().min(0.05).max(1),
});
export type CropBox = z.infer<typeof cropBox>;
export const photoVersion = z.strictObject({
  id: z.string().uuid(),
  kind: z.enum(["original", "retouch"]),
  created: z.number().int().nonnegative(),
  prompt: z.string().trim().max(600).optional(),
});
export type PhotoVersion = z.infer<typeof photoVersion>;
export const MAX_PHOTO_VERSIONS = 24;
export const photoEdit = z.strictObject({
  asset: z.string().uuid(),
  original: z.string().uuid(),
  applied: z.string().uuid().nullable(),
  proposed: z.string().uuid().nullable(),
  versions: z.array(photoVersion).min(1).max(MAX_PHOTO_VERSIONS),
  crop: cropBox,
  fit: z.enum(["cover", "contain"]),
  ratio: draft.shape.ratio,
  size: draft.shape.size,
});
export type PhotoEdit = z.infer<typeof photoEdit>;
export const initialPhoto = (asset: string): PhotoEdit => ({
  asset,
  original: asset,
  applied: null,
  proposed: null,
  versions: [
    { id: crypto.randomUUID(), kind: "original", created: Date.now() },
  ],
  crop: { x: 0, y: 0, width: 1, height: 1 },
  fit: "cover",
  ratio: "1:1",
  size: 1080,
});
export const projectStart = z.strictObject({
  prompt: z.string().trim().min(1).max(600),
  status: startStatus,
  requestId: z.string().uuid(),
  error: z.string().max(400).optional(),
  analyze: z.boolean().optional(),
  captions: z.boolean().optional(),
  claimedAt: z.number().int().nonnegative().optional(),
});
export type ProjectStart = z.infer<typeof projectStart>;
export const videoProposal = z.strictObject({
  kind: z.literal("video"),
  projectId: z.string().uuid(),
  revision: z.number().int().positive(),
  requestId: z.string().uuid(),
  edit: draft,
  order: z.array(z.int().min(1).max(20)).max(20),
  reason: z.string().max(300).optional(),
});
export const photoProposal = z.strictObject({
  kind: z.literal("photo"),
  projectId: z.string().uuid(),
  revision: z.number().int().positive(),
  requestId: z.string().uuid(),
  revisionId: z.string().uuid().optional(),
  crop: cropBox.optional(),
  ratio: draft.shape.ratio.optional(),
  size: draft.shape.size.optional(),
  fit: z.enum(["cover", "contain"]).optional(),
  reason: z.string().max(300).optional(),
});
export const projectProposal = z.discriminatedUnion("kind", [
  videoProposal,
  photoProposal,
]);
export type ProjectProposal = z.infer<typeof projectProposal>;
export type ProjectSummary = {
  id: string;
  name: string;
  mode: ProjectMode;
  created: number;
  updated: number;
  revision: number;
  thumbnail?: string;
};
export type Project = ProjectSummary & {
  owner: string;
  media: string[];
  pendingUpload?: { id: string; name: string; fingerprint: string };
  edit: Draft | PhotoEdit;
  chat: ChatMessage[];
  start?: ProjectStart;
  proposal?: ProjectProposal;
  undo?: { edit: Draft | PhotoEdit; revision: number };
};
export const emptyVideo: Draft = { ...initial, clips: [] };
export function isPhotoEdit(edit: Draft | PhotoEdit): edit is PhotoEdit {
  return "original" in edit && "crop" in edit;
}
export const aiProviders = ["openrouter", "google"] as const;
export type AIProvider = (typeof aiProviders)[number];

export function mediaRecipient(provider: AIProvider) {
  return provider === "openrouter" ? "OpenRouter and its model provider" : "Google";
}

export function needsMediaConsent(
  mode: ProjectMode,
  prompt: string,
  analyze = false,
  captions = false,
) {
  if (mode === "photo") return photoNeedsRetouch(prompt);
  return (
    analyze ||
    captions ||
    /\b(captions?|subtitles?|transcri(?:be|pt)|scene|speech|silence|interview|footage|what happens)\b/i.test(
      prompt,
    )
  );
}
export function videoStartOptions(prompt: string) {
  const captions =
    /\b(captions?|subtitles?|transcri(?:be|pt))\b/i.test(prompt);
  const analyze =
    captions ||
    /\b(scene|speech|silence|interview|footage|what happens|keep the)\b/i.test(
      prompt,
    );
  return { analyze, captions };
}
export function photoWantsCrop(prompt: string) {
  return /\b(crop|square|vertical|landscape|resize|reframe|1080|720)\b/i.test(prompt);
}

export function photoNeedsRetouch(prompt: string) {
  return !photoWantsCrop(prompt) || /\b(remove|erase|delete|background|replace|retouch|object|person|people|someone|blemish|inpaint|fill in|clean up)\b/i.test(
    prompt,
  );
}
export function cropForRatio(
  ratio: Draft["ratio"],
  width: number,
  height: number,
): CropBox {
  const target = ratio === "16:9" ? 16 / 9 : ratio === "9:16" ? 9 / 16 : 1;
  const source = width / Math.max(height, 1);
  if (source > target) {
    const cropWidth = target / source;
    return { x: (1 - cropWidth) / 2, y: 0, width: cropWidth, height: 1 };
  }
  const cropHeight = source / target;
  return { x: 0, y: (1 - cropHeight) / 2, width: 1, height: cropHeight };
}
