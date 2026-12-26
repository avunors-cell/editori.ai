import {
  captionStyle,
  dimensions,
  FPS,
  timelineCaptions,
  type Draft,
} from "../shared/contracts";

function timestamp(frame: number) {
  // Concat timestamps can fall a microsecond before the exact frame. Place
  // each switch just before the target frame, still after the previous one.
  const ticks = Math.max(0, Math.floor((frame * 100 - 1) / FPS));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `0:${pad(Math.floor(ticks / 6000))}:${pad(Math.floor(ticks / 100) % 60)}.${pad(ticks % 100)}`;
}

export function subtitleFile(edit: Draft) {
  const cues = timelineCaptions(edit);
  if (!cues.length) return;
  const { width, height } = dimensions(edit);
  const { fontSize, margin } = captionStyle(edit);
  const side = Math.round(width * 0.06);
  const lines = cues.map(({ start, end, text }) => {
    // Literal text only. Neutralize ASS overrides, hard breaks and record separators.
    const safe = text
      .replaceAll("\\", "＼")
      .replaceAll("{", "｛")
      .replaceAll("}", "｝")
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
    return `Dialogue: 0,${timestamp(start)},${timestamp(end)},Default,,0,0,0,,${safe}`;
  });
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,${Math.round(fontSize * 1.13)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H70000000,-1,0,0,0,100,100,0,0,1,${Math.round(fontSize * 0.05)},2,2,${side},${side},${margin},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join("\n")}
`;
}
