import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { subtitleFile } from "./subtitles";
import {
  dimensions,
  FPS,
  lengthOf,
  type Job,
  type Metadata,
} from "../shared/contracts";

type Report = (fraction: number) => void;
export class MediaError extends Error {}
export class CapacityError extends Error {}
export const memoryFailure = (text: string) =>
  /malloc of size \d+ failed|out of memory|cannot allocate memory|memory allocation failed/i.test(
    text,
  );
export async function digest(path: string) {
  const sum = createHash("sha256");
  for await (const chunk of createReadStream(path)) sum.update(chunk);
  return sum.digest("hex");
}

// Always use generated paths, a closed codec/filter policy and an argument vector.
function execute(
  probe: boolean,
  args: string[],
  signal: AbortSignal,
  progress?: Report,
  seconds = 1,
  cwd?: string,
) {
  const bin = probe
    ? process.env.FFPROBE_PATH || "ffprobe"
    : process.env.FFMPEG_PATH || "ffmpeg";
  const command = probe
    ? args
    : [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-xerror",
        "-y",
        "-progress",
        "pipe:1",
        "-filter_threads",
        "2",
        ...args,
      ];
  return new Promise<string>((resolve, reject) => {
    const p = spawn(bin, command, {
      windowsHide: true,
      cwd,
      env: { ...process.env, GEMINI_API_KEY: undefined, OPENROUTER_API_KEY: undefined },
      signal,
      timeout: probe ? 20000 : 600000,
      killSignal: "SIGKILL",
    });
    let output = "",
      pressure = false,
      err = "",
      line = "";
    p.stdout.setEncoding("utf8").on("data", (data: string) => {
      if (probe) {
        output += data;
        if (output.length > 1_000_000) p.kill("SIGKILL");
        return;
      }
      const rows = (line + data).split("\n");
      line = rows.pop() || "";
      for (const row of rows)
        if (row.startsWith("out_time_us=")) {
          const us = Number(row.split("=")[1]);
          if (Number.isFinite(us))
            progress?.(Math.min(0.99, Math.max(0, us / 1e6 / seconds)));
        }
    });
    p.stderr.on("data", (s) => {
      pressure ||= memoryFailure(err + s);
      err = (err + s).slice(-1500);
    });
    p.once("error", (e: NodeJS.ErrnoException) =>
      reject(
        e.code === "ENOENT"
          ? new MediaError(
              "Install FFmpeg and FFprobe, then restart the media service.",
            )
          : e,
      ),
    );
    p.once("close", (code) => {
      if (code === 0) resolve(output);
      else {
        if (!signal.aborted)
          console.warn("Media process failed:", code, err.slice(-550));
        if (pressure)
          return reject(new CapacityError("Encoder ran out of memory."));
        reject(
          new MediaError(
            probe
              ? "Could not read this media file."
              : "Processing failed. Check the source file or try a shorter clip.",
          ),
        );
      }
    });
  });
}
const input = [
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,image2,image2pipe,png_pipe,jpeg_pipe,webp_pipe",
  "-threads",
  "1",
];
// Keep CRF and resolution unchanged while bounding x264's buffered frames.
const lowMemory = [
  "-x264-params",
  "rc-lookahead=4:sync-lookahead=0:lookahead-threads=1",
];
type Stream = {
  codec_type: string;
  codec_name: string;
  width: number;
  height: number;
  duration?: string;
  nb_frames?: string;
  avg_frame_rate: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
  color_transfer?: string;
  sample_aspect_ratio?: string;
  pix_fmt?: string;
};
async function inspect(file: string, signal: AbortSignal) {
  const data = JSON.parse(
    await execute(
      true,
      [
        "-v",
        "error",
        ...input,
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        file,
      ],
      signal,
    ),
  );
  const streams: Stream[] = data.streams || [];
  const visual = streams.filter(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  if (visual.length !== 1 || streams.length > 12)
    throw new MediaError("Choose a file with a single picture or video track.");
  return {
    video: visual[0],
    audio: streams.some((s) => s.codec_type === "audio"),
    duration: Number(visual[0].duration ?? data.format?.duration),
  };
}

export async function prepare(
  file: string,
  photo: boolean,
  proxy: string,
  thumb: string,
  signal: AbortSignal,
  report: Report,
): Promise<Metadata> {
  const { video: v, audio, duration } = await inspect(file, signal);
  const rotation =
    v.side_data_list?.find((x) => x.rotation !== undefined)?.rotation ?? 0;
  const [width, height] =
    Math.abs(rotation) % 180 === 90 ? [v.height, v.width] : [v.width, v.height];
  if (
    !(width >= 2 && height >= 2) ||
    Math.max(width, height) > 12000 ||
    width * height > 24_000_000
  )
    throw new MediaError("Image dimensions exceed the 24 MP limit.");
  if (photo) {
    if (
      !["png", "mjpeg", "webp"].includes(v.codec_name) ||
      audio ||
      duration > 1
    )
      throw new MediaError("Choose a still JPEG, PNG or WebP.");
  } else {
    const [n, d] = v.avg_frame_rate.split("/").map(Number);
    if (
      v.codec_name !== "h264" ||
      Math.max(width, height) > 1920 ||
      Math.min(width, height) > 1080 ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      duration > 300 ||
      !(n / d > 0 && n / d <= 60.1) ||
      ["smpte2084", "arib-std-b67"].includes(v.color_transfer || "") ||
      !["1:1", "N/A", "0:1", undefined].includes(v.sample_aspect_ratio)
    )
      throw new MediaError(
        "Use SDR H.264, up to 1080p at 60 fps and 5 minutes with square pixels.",
      );
  }
  const sha256 = await digest(file);
  const meta: Metadata = {
    width,
    height,
    audio: !photo && audio,
    kind: photo ? "image" : "video",
    frames: photo ? 1 : Math.max(1, Math.floor(duration * FPS)),
    sha256,
  };
  const scale = (max: number) =>
    `scale=w='min(iw,` +
    max +
    `)':h='min(ih,` +
    max +
    `)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  const common = [...input, "-i", file, "-map", "0:V:0", "-map_metadata", "-1"];
  await execute(
    false,
    [...common, "-vf", scale(420), "-frames:v", "1", "-q:v", "3", thumb],
    signal,
  );
  if (photo)
    await execute(
      false,
      [...common, "-vf", scale(1600), "-frames:v", "1", proxy],
      signal,
    );
  else
    await execute(
      false,
      [
        ...common,
        "-map",
        "0:a:0?",
        "-vf",
        scale(960) + ",fps=30,format=yuv420p",
        "-t",
        String(duration),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        ...lowMemory,
        "-threads",
        "3",
        "-g",
        "30",
        "-crf",
        "24",
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        proxy,
      ],
      signal,
      report,
      duration,
    );
  return meta;
}

export type Source = { file: string; meta: Metadata };
export async function render(
  job: Pick<Job, "draft">,
  sources: Source[],
  out: string,
  signal: AbortSignal,
  report: Report,
  analysis = false,
) {
  const d = job.draft,
    { width, height } = dimensions(d),
    w = analysis ? (d.ratio === "16:9" ? 480 : 270) : width,
    h = analysis ? (d.ratio === "9:16" ? 480 : 270) : height,
    frames = lengthOf(d);
  const still = d.format === "png",
    seconds = frames / FPS;
  const audio =
    !still && sources.some((s, i) => s.meta.audio && !d.clips[i].mute);
  const args = ["-filter_complex_threads", "2"],
    filters: string[] = [];
  let streams = "";
  for (const [i, clip] of d.clips.entries()) {
    const { file, meta } = sources[i],
      isPhoto = meta.kind === "image";
    // A 30 fps edit can start *after* the final native sample of a 24 fps file.
    // Decode a short lead-in on the same grid as the proxy, then trim both tracks.
    const lead = isPhoto ? 0 : Math.min(clip.start, FPS);
    const sec = (lead + clip.frames) / FPS,
      seek = (clip.start - lead) / FPS;
    args.push(...input);
    if (!isPhoto) args.push("-ss", String(seek));
    args.push("-t", String(sec + 0.2), "-i", resolve(file));
    const fit =
      clip.fit === "contain"
        ? "scale=" +
          w +
          ":" +
          h +
          ":force_original_aspect_ratio=decrease:force_divisible_by=2,pad=" +
          w +
          ":" +
          h +
          ":(ow-iw)/2:(oh-ih)/2:black"
        : "scale=" +
          w +
          ":" +
          h +
          ":force_original_aspect_ratio=increase:force_divisible_by=2,crop=" +
          w +
          ":" +
          h;
    const visual = "[" + i + ":V:0]";
    const video =
      visual +
      "fps=30:start_time=0:eof_action=pass," +
      fit +
      ",setsar=1,format=yuv420p,tpad=stop_mode=clone:stop=-1,trim=start_frame=" +
      lead +
      ":end_frame=" +
      (lead + clip.frames) +
      ",setpts=PTS-STARTPTS[v" +
      i +
      "]";
    filters.push(video);
    streams += "[v" + i + "]";
    if (audio) {
      const track =
        meta.audio && !clip.mute
          ? "[" + i + ":a:0]aresample=48000:async=1:first_pts=0"
          : "anullsrc=r=48000:cl=stereo";
      filters.push(
        track +
          ",aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=start_sample=" +
          lead * 1600 +
          ":end_sample=" +
          (lead + clip.frames) * 1600 +
          ",asetpts=PTS-STARTPTS[a" +
          i +
          "]",
      );
      streams += "[a" + i + "]";
    }
  }
  filters.push(
    streams +
      "concat=n=" +
      sources.length +
      ":v=1:a=" +
      (audio ? "1[video][sound]" : "0[video]"),
  );
  // The worker owns a private scratch directory. No subtitle content or
  // user-supplied paths are interpolated into the FFmpeg filter graph.
  const subtitles = analysis ? undefined : subtitleFile(d);
  const cwd = dirname(resolve(out));
  if (subtitles) {
    await writeFile(join(cwd, "captions.ass"), subtitles, { flag: "wx" });
    filters.push("[video]ass=filename=captions.ass[captioned]");
  }
  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    subtitles ? "[captioned]" : "[video]",
    "-map_metadata",
    "-1",
    "-threads",
    "3",
  );
  if (still) args.push("-frames:v", "1", "-c:v", "png", "-pix_fmt", "rgb24");
  else {
    if (audio)
      args.push(
        "-map",
        "[sound]",
        "-c:a",
        "aac",
        "-b:a",
        analysis ? "64k" : "192k",
        "-ar",
        "48000",
      );
    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      ...lowMemory,
      "-crf",
      analysis ? "27" : "19",
      ...(analysis ? ["-maxrate", "720k", "-bufsize", "900k"] : []),
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-r",
      "30",
      "-t",
      String(seconds),
    );
  }
  await execute(false, [...args, resolve(out)], signal, report, seconds, cwd);
  const check = await inspect(out, signal);
  const bytes = (await stat(out)).size;
  if (
    !bytes ||
    check.video.width !== w ||
    check.video.height !== h ||
    check.audio !== audio ||
    check.video.codec_name !== (still ? "png" : "h264") ||
    (!still &&
      (!Number.isFinite(check.duration) ||
        Math.abs(check.duration - seconds) > 1 / FPS + 0.001 ||
        Number(check.video.nb_frames) !== frames))
  )
    throw new MediaError("Output verification failed. Retry the export.");
  await execute(
    false,
    [...input, "-i", out, "-frames:v", "1", "-f", "null", "-"],
    signal,
  );
  return { bytes, sha256: await digest(out) };
}

export async function audioForCaptions(
  file: string,
  out: string,
  signal: AbortSignal,
) {
  await execute(
    false,
    [
      ...input,
      "-i",
      file,
      "-map",
      "0:a:0",
      "-vn",
      "-map_metadata",
      "-1",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      out,
    ],
    signal,
  );
}
