"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, MessageSquare, Sparkles, X } from "lucide-react";
import {
  mediaRecipient,
  type AIProvider,
  type ChatMessage,
  type Project,
  type ProjectProposal,
} from "../shared/contracts";

export function MediaConsentPrompt({
  provider,
  prompt,
  busy,
  onAllow,
  onCancel,
}: {
  provider: AIProvider;
  prompt?: string;
  busy: boolean;
  onAllow: () => Promise<void>;
  onCancel?: () => void;
}) {
  return (
    <div className="chatRetry">
      <p>Allow {mediaRecipient(provider)} to receive this media and prompt?</p>
      {prompt && <p>{prompt}</p>}
      <button disabled={busy} onClick={() => void onAllow()}>
        {prompt ? "Allow and send" : "Allow media sharing"}
      </button>
      {onCancel && (
        <button disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}

export function ChatPanel({
  project,
  busy,
  error,
  enabled,
  unavailable,
  onSend,
  onRetry,
  onApply,
  onUndo,
  canUndo,
  extra,
}: {
  project: Project;
  busy: boolean;
  error: string;
  enabled: boolean;
  unavailable?: string;
  onSend: (prompt: string) => Promise<void>;
  onRetry: () => Promise<void>;
  onApply: () => Promise<void>;
  onUndo: () => Promise<void>;
  canUndo: boolean;
  extra?: React.ReactNode;
}) {
  const [open, setOpen] = useState(
    typeof window === "undefined" ? true : window.innerWidth > 980,
  );
  const [prompt, setPrompt] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [project.chat.length, project.proposal]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    setPrompt("");
    await onSend(text);
  }
  const start = project.start;
  return (
    <aside className={"chatPanel" + (open ? " open" : "")}>
      <div className="strip">
        {open && (
          <span>
            <MessageSquare />
            AI chat
          </span>
        )}
        <button
          className="chatToggle"
          aria-label={open ? "Collapse chat" : "Open chat"}
          onClick={() => setOpen(!open)}
        >
          {open ? <X /> : <Sparkles />}
        </button>
      </div>
      {open && (
        <>
          <div className="chatLog" ref={list}>
            {project.chat
              .filter(
                (message: ChatMessage) =>
                  !(
                    message.role === "assistant" &&
                    (message.status === "failed" ||
                      message.text === start?.error)
                  ),
              )
              .map((message: ChatMessage) => (
                <article
                  key={message.id}
                  className={"chatBubble " + message.role}
                >
                  <p>{message.text}</p>
                </article>
              ))}
            {start?.status === "waiting_media" && (
              <p className="chatStatus">Waiting for media preparation…</p>
            )}
            {start?.status === "waiting_consent" && (
              <p className="chatStatus">
                Allow media sharing to send the first edit.
              </p>
            )}
            {(busy || start?.status === "running") && (
              <p className="chatStatus">
                <LoaderCircle className="spin" /> Preparing a proposal…
              </p>
            )}
            {start?.status === "failed" && (
              <div className="chatRetry">
                <p>{start.error || "The first instruction failed."}</p>
                <button onClick={() => void onRetry()}>Retry</button>
              </div>
            )}
            {project.proposal && (
              <ProposalCard proposal={project.proposal} onApply={onApply} />
            )}
            {canUndo && (
              <button onClick={() => void onUndo()}>
                Undo last applied edit
              </button>
            )}
            {unavailable && start?.status !== "failed" && (
              <p role="alert">{unavailable}</p>
            )}
            {error && error !== start?.error && <p role="alert">{error}</p>}
            {extra}
          </div>
          <form className="chatForm" onSubmit={submit}>
            <textarea
              aria-label="Describe your edit"
              maxLength={600}
              rows={3}
              placeholder="Describe the next edit…"
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <button
              className="primary"
              disabled={!enabled || busy || !prompt.trim()}
            >
              Send
            </button>
          </form>
        </>
      )}
    </aside>
  );
}

function ProposalCard({
  proposal,
  onApply,
}: {
  proposal: ProjectProposal;
  onApply: () => Promise<void>;
}) {
  return (
    <div className="proposalCard">
      <b>Proposed edit</b>
      <p>
        {proposal.reason ||
          (proposal.kind === "video"
            ? "Review the timeline preview, then apply or undo."
            : "Compare the original and the proposed photo before applying.")}
      </p>
      <button className="primary" onClick={() => void onApply()}>
        Apply edit
      </button>
    </div>
  );
}
