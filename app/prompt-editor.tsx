"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Player } from "@remotion/player";
import { Check, LoaderCircle, Sparkles, X } from "lucide-react";
import {
  dimensions,
  FPS,
  lengthOf,
  type Asset,
  type Draft,
} from "../shared/contracts";
import { request, readable } from "./client";
import { SequencePreview } from "./preview";

type Proposal = { edit: Draft; order: number[] };
const seconds = (frames: number) => Number((frames / FPS).toFixed(2)) + "s";

export function PromptEditor({
  edit,
  assets,
  selected,
  frame,
  enabled,
  pause,
  apply,
}: {
  edit: Draft;
  assets: Asset[];
  selected: number;
  frame: number;
  enabled: boolean;
  pause: () => void;
  apply: (next: Draft) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<Proposal>();
  const [base, setBase] = useState<Draft>();
  const next = proposal?.edit;
  const stale =
    base &&
    (base !== edit ||
      base.clips.some(
        (c) => !assets.some((a) => a.id === c.asset && a.state === "ready"),
      ));
  const clip = edit.clips[selected];
  const examples = [
    edit.ratio === "9:16"
      ? "Make it square and fill the frame"
      : "Make it vertical and fill the frame",
    edit.clips.length > 1
      ? "Move the last clip to the start"
      : "Split this clip in half",
    assets.find((a) => a.id === clip?.asset)?.meta?.audio
      ? clip?.mute
        ? "Unmute this clip"
        : "Mute this clip"
      : "Set this clip to 3 seconds",
  ];

  useEffect(() => () => controller.current?.abort(), []);
  function reset() {
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
    setProposal(undefined);
    setBase(undefined);
    setError("");
  }
  async function preview(event: FormEvent) {
    event.preventDefault();
    if (controller.current || !prompt.trim() || !enabled || !clip) return;
    const task = new AbortController();
    controller.current = task;
    setBusy(true);
    setBase(edit);
    setError("");
    try {
      const result = await request<Proposal>(
        "/ai/edit",
        { prompt, edit, selected, frame },
        "POST",
        task.signal,
      );
      if (!task.signal.aborted) setProposal(result);
    } catch (e) {
      if (!task.signal.aborted) setError(readable(e));
    } finally {
      if (controller.current === task) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <button
        className="geminiTrigger"
        disabled={!clip}
        title={clip ? "Edit with Gemini" : "Add media to edit with Gemini"}
        onClick={() => {
          pause();
          dialog.current?.showModal();
          field.current?.focus();
        }}
      >
        <Sparkles /> Edit with Gemini
      </button>
      <dialog
        ref={dialog}
        className="promptEditor"
        aria-labelledby="promptTitle"
        onClose={reset}
      >
        <div className="row">
          <h2 id="promptTitle">
            <Sparkles /> {proposal ? "Review edit" : "Edit with Gemini"}
          </h2>
          <button
            aria-label="Close Gemini"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        {stale ? (
          <>
            <p role="alert">
              Your timeline changed. Request another preview using the latest
              clips.
            </p>
            <button onClick={reset}>Back to prompt</button>
          </>
        ) : proposal && next ? (
          <>
            <p className="promptQuote">{prompt}</p>
            <Player
              component={SequencePreview}
              inputProps={{ edit: next, assets }}
              durationInFrames={lengthOf(next)}
              fps={FPS}
              compositionWidth={dimensions(next).width}
              compositionHeight={dimensions(next).height}
              controls
              clickToPlay
              style={{
                width: "100%",
                height: "min(34dvh, 310px)",
                backgroundColor: "#09090a",
              }}
              errorFallback={() => (
                <p>Preview unavailable. Close this edit and try again.</p>
              )}
            />
            <div className="proposalInfo" role="status">
              {seconds(lengthOf(edit))} → {seconds(lengthOf(next))} ·{" "}
              {next.ratio} · {next.size}p
            </div>
            <ol aria-label="Proposed timeline">
              {next.clips.map((item, i) => (
                <li key={i}>
                  Clip {proposal.order[i]} · {seconds(item.frames)}
                  {item.start > 0 && " from " + seconds(item.start)}
                  {" · "}
                  {item.fit === "cover" ? "Fill" : "Fit"}
                  {assets.find((a) => a.id === item.asset)?.meta?.audio &&
                    (item.mute ? " · Muted" : " · Audio on")}
                </li>
              ))}
            </ol>
            <div className="promptActions">
              <button onClick={reset}>Revise prompt</button>
              <button
                className="primary"
                disabled={!enabled}
                onClick={() => {
                  apply(next);
                  setPrompt("");
                  dialog.current?.close();
                }}
              >
                <Check /> Apply edit
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={preview}>
            <label htmlFor="editPrompt">
              Clip {selected + 1} selected · Playhead {seconds(frame)} ·{" "}
              {seconds(lengthOf(edit))} total
            </label>
            <textarea
              ref={field}
              id="editPrompt"
              aria-label="Describe your edit"
              required
              maxLength={600}
              rows={3}
              placeholder="Keep the first 5 seconds, mute the audio and crop to 9:16…"
              value={prompt}
              disabled={busy}
              onChange={(e) => {
                setPrompt(e.target.value);
                setError("");
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="suggestions">
              {examples.map((example) => (
                <button
                  type="button"
                  key={example}
                  disabled={busy}
                  onClick={() => {
                    setPrompt(example);
                    setError("");
                    field.current?.focus();
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
            <p>
              Google receives your prompt and clip settings only. Gemini can’t
              see or hear your footage. Leave out sensitive information.
            </p>
            {(!enabled || error) && (
              <p role="alert">
                {!enabled
                  ? "Gemini is unavailable. Check the media server connection and API key."
                  : error}
              </p>
            )}
            <div className="promptActions">
              <button type="button" onClick={() => dialog.current?.close()}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={!enabled || !prompt.trim() || busy || !clip}
              >
                {busy && <LoaderCircle className="spin" />}
                {busy ? "Preparing edit…" : "Preview edit"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
