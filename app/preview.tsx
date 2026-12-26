"use client";
import { AbsoluteFill, Html5Video, Img, Sequence } from "remotion";
import { captionStyle, type Draft, type Asset } from "../shared/contracts";
import { api } from "./client";

export function SequencePreview({
  edit,
  assets,
}: {
  edit: Draft;
  assets: Asset[];
}) {
  let from = 0;
  const { fontSize, margin } = captionStyle(edit);
  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {edit.clips.map((clip, i) => {
        const asset = assets.find((a) => a.id === clip.asset);
        const begin = from;
        from += clip.frames;
        if (!asset) return null;
        const src = api + "/assets/" + clip.asset + "/preview";
        const style = { objectFit: clip.fit, width: "100%", height: "100%" };
        return (
          <Sequence
            key={i + "-" + clip.asset}
            from={begin}
            durationInFrames={clip.frames}
            name={asset.name}
          >
            {asset.meta?.kind === "image" ? (
              <Img src={src} style={style} />
            ) : (
              <Html5Video
                src={src}
                style={style}
                trimBefore={clip.start}
                muted={clip.mute}
                pauseWhenBuffering
              />
            )}
            {clip.captions?.map((cue, j) => (
              <Sequence
                key={j}
                from={cue.start - clip.start}
                durationInFrames={cue.end - cue.start}
              >
                <div
                  dir="auto"
                  style={{
                    position: "absolute",
                    bottom: margin,
                    left: "6%",
                    width: "88%",
                    textAlign: "center",
                    color: "#fff",
                    fontFamily: "Arial, sans-serif",
                    fontWeight: 700,
                    fontSize,
                    lineHeight: 1.15,
                    overflowWrap: "anywhere",
                    WebkitTextStroke: Math.round(fontSize * 0.1) + "px black",
                    paintOrder: "stroke fill",
                    textShadow: "0 2px 4px #000",
                  }}
                >
                  {cue.text}
                </div>
              </Sequence>
            ))}
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}
