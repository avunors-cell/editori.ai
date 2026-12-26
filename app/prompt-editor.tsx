"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import { Captions, Check, LoaderCircle, Sparkles, X } from "lucide-react";
import {
  dimensions,
  FPS,
  lengthOf,
  timelineCaptions,
  type Asset,
  type Draft,
} from "../shared/contracts";
import { request, readable } from "./client";
import { SequencePreview } from "./preview";

type Proposal = { edit: Draft; order: number[]; reason?: string };
const seconds = (frames: number) => Number((frames / FPS).toFixed(2)) + "s";

export function CaptionList({
  edit,
  change,
  seek,
  selected,
}: {
  edit: Draft;
  change: (value: Draft) => void;
  seek: (frame: number) => void;
  selected?: number;
}) {
  const [empty, setEmpty] = useState<string>();
  const cues = timelineCaptions(edit).filter(
    (c) => selected === undefined || c.index === selected,
  );
  if (!cues.length) return null;
  function update(index: number, i: number, text?: string) {
    const clips = edit.clips.slice();
    const captions = clips[index].captions!.slice();
    if (text === undefined) captions.splice(i, 1);
    else captions[i] = { ...captions[i], text };
    clips[index] = {
      ...clips[index],
      captions: captions.length ? captions : undefined,
    };
    change({ ...edit, clips });
  }
  return (
    <div className="captionList">
      <h4>
        <Captions /> Captions ({cues.length})
      </h4>
      <div>
        {cues.map(({ start, end, text, index, i }) => (
          <div className="captionLine" key={index + "-" + start}>
            <button
              type="button"
              title={"Playhead to " + seconds(start) + " – " + seconds(end)}
              onClick={() => seek(start)}
            >
              {seconds(start)}
            </button>
            <input
              aria-label={"Caption at " + seconds(start)}
              maxLength={72}
              value={empty === index + "-" + start ? "" : text}
              dir="auto"
              onChange={(event) => {
                const value = event.target.value.replace(
                  /[\p{Cc}\p{Zl}\p{Zp}]/gu,
                  " ",
                );
                setEmpty(value.trim() ? undefined : index + "-" + start);
                if (value.trim()) update(index, i, value);
              }}
              onBlur={() => {
                setEmpty(undefined);
                if (text.trim() !== text) update(index, i, text.trim());
              }}
            />
            <button
              type="button"
              aria-label={"Remove caption at " + seconds(start)}
              onClick={() => update(index, i)}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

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
  const review = useRef<PlayerRef>(null);
  const [analyze, setAnalyze] = useState(false);
  const [captions, setCaptions] = useState(false);
  const audible = edit.clips.some(
    (c) => !c.mute && assets.find((a) => a.id === c.asset)?.meta?.audio,
  );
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
  const examples = analyze
    ? [
        "Keep the main action",
        ...(audible
          ? [
              "Cut the silence before the first words",
              "Keep only the parts with speech",
            ]
          : ["Remove the opening still frames"]),
      ]
    : [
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
  function close() {
    reset();
    setAnalyze(false);
    setCaptions(false);
  }
  async function preview(event: FormEvent) {
    event.preventDefault();
    if (
      controller.current ||
      (!prompt.trim() && !captions) ||
      !enabled ||
      !clip
    )
      return;
    const task = new AbortController();
    controller.current = task;
    setBusy(true);
    setBase(edit);
    setError("");
    try {
      const result = await request<Proposal>(
        "/ai/edit",
        { prompt, edit, selected, frame, analyze, captions },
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
        onClose={close}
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
            <p className="promptQuote">
              {proposal.reason ||
                prompt ||
                "Review the transcript before applying captions."}
            </p>
            <Player
              ref={review}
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
            <CaptionList
              edit={next}
              change={(edit) => setProposal({ ...proposal, edit })}
              seek={(n) => review.current?.seekTo(n)}
            />
            <div className="promptActions">
              <button onClick={reset}>Revise prompt</button>
              <button
                className="primary"
                disabled={
                  !enabled || timelineCaptions(next).some((c) => !c.text.trim())
                }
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
              required={!captions}
              maxLength={600}
              rows={3}
              placeholder={
                captions
                  ? "Leave blank to caption the whole timeline, or describe an edit…"
                  : analyze
                    ? "Start when the speaker says hello and cut to the close-up…"
                    : "Keep the first 5 seconds, mute the audio and crop to 9:16…"
              }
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
            <div className="mediaOptions">
              <label>
                <input
                  type="checkbox"
                  checked={analyze}
                  disabled={busy}
                  onChange={(e) => {
                    setAnalyze(e.target.checked);
                    setError("");
                  }}
                />{" "}
                Analyze video &amp; audio
              </label>
              <label
                title={
                  audible
                    ? "Transcribe spoken dialogue"
                    : "Add a clip with unmuted audio first"
                }
              >
                <input
                  type="checkbox"
                  checked={captions}
                  disabled={busy || !audible}
                  onChange={(e) => {
                    setCaptions(e.target.checked);
                    setError("");
                  }}
                />{" "}
                Auto captions
              </label>
            </div>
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
              {analyze
                ? "Google receives a low-resolution video of this timeline, including unmuted audio, with your prompt and clip settings."
                : captions
                  ? "Google receives the timeline’s unmuted audio, prompt and clip settings to transcribe speech."
                  : "Google receives your prompt and clip settings only. Select Analyze video & audio to edit by what happens in the footage."}{" "}
              {analyze || captions
                ? "Only share media you have permission to send. Google may review inputs and use them for training. "
                : "Leave out sensitive information. "}
              {captions &&
                "New captions replace existing captions when applied."}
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
                disabled={
                  !enabled || (!prompt.trim() && !captions) || busy || !clip
                }
              >
                {busy && <LoaderCircle className="spin" />}
                {busy
                  ? analyze
                    ? "Analyzing footage…"
                    : captions
                      ? "Transcribing…"
                      : "Preparing edit…"
                  : captions && !prompt.trim()
                    ? "Generate captions"
                    : "Preview edit"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
