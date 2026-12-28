"use client";

import { useRef, useState } from "react";
import { ArrowRight, Clapperboard, Image, Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ProjectMode } from "../shared/contracts";

const suggestions = {
  video: [
    ["Add captions", "Add accurate captions to the spoken audio."],
    ["Make it vertical", "Reframe this video for a vertical 9:16 screen."],
    ["Trim the pauses", "Trim the pauses between spoken sentences."],
  ],
  photo: [
    ["Crop it square", "Crop this photo to a square."],
    ["Clean up the background", "Remove distractions from the background."],
    ["Adjust the color", "Retouch the colors for a warmer look."],
  ],
} as const;

export const editDraftKey = (mode: ProjectMode) =>
  "editori:start-prompt:" + mode;

export function EditComposer() {
  const [mode, setMode] = useState<ProjectMode>("video");
  const [prompt, setPrompt] = useState("");
  const router = useRouter();
  const input = useRef<HTMLTextAreaElement>(null);

  return (
    <div className="composerWrap">
      <form
        className="editComposer"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            sessionStorage.setItem(editDraftKey(mode), prompt.trim());
          } catch {
            // The upload step remains usable when browser storage is disabled.
          }
          router.push("/start?mode=" + mode);
        }}
      >
        <div className="composerModes" role="group" aria-label="Project type">
          <button
            type="button"
            aria-pressed={mode === "video"}
            onClick={() => setMode("video")}
          >
            <Clapperboard /> Video
          </button>
          <button
            type="button"
            aria-pressed={mode === "photo"}
            onClick={() => setMode("photo")}
          >
            <Image /> Photo
          </button>
        </div>
        <textarea
          ref={input}
          name="prompt"
          aria-label="Describe the edit"
          value={prompt}
          maxLength={600}
          rows={2}
          placeholder={
            mode === "video"
              ? "What should change in your footage?"
              : "What should change in your photo?"
          }
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div className="composerActions">
          <span>
            Add your {mode === "photo" ? "photo" : "footage"} in the next step.
          </span>
          <button className="studioButton filled" type="submit">
            <Paperclip /> Add media <ArrowRight className="composerArrow" />
          </button>
        </div>
      </form>
      <div className="promptSuggestions" aria-label="Example instructions">
        {suggestions[mode].map(([label, instruction]) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              setPrompt(instruction);
              input.current?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
