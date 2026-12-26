"use client";
import { AbsoluteFill, Html5Video, Img, Sequence } from "remotion";
import { type Draft, type Asset } from "../shared/contracts";
import { api } from "./client";

export function SequencePreview({
  edit,
  assets,
}: {
  edit: Draft;
  assets: Asset[];
}) {
  let from = 0;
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
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}
