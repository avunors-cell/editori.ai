"use client";

import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CloudUpload, LoaderCircle } from "lucide-react";
import { AccountGate } from "./account";
import { StudioBrand } from "./studio-brand";
import { editDraftKey } from "./edit-composer";
import {
  request,
  readable,
  upload,
  type Account,
  type Library,
} from "./client";
import {
  mediaRecipient,
  needsMediaConsent,
  videoStartOptions,
  type Project,
  type ProjectMode,
} from "../shared/contracts";

export default function StartPage({ mode }: { mode: ProjectMode }) {
  return (
    <AccountGate>
      {(account) => <GuidedStart account={account} mode={mode} />}
    </AccountGate>
  );
}

function GuidedStart({
  account,
  mode,
}: {
  account: Account;
  mode: ProjectMode;
}) {
  const [name, setName] = useState(
    mode === "photo" ? "Photo project" : "Video project",
  );
  const [prompt, setPrompt] = useState(() => {
    try {
      return sessionStorage.getItem(editDraftKey(mode))?.slice(0, 600) ?? "";
    } catch {
      return "";
    }
  });
  const provider = account.aiProvider ?? "google";
  const recipient = mediaRecipient(provider);
  const [consent, setConsent] = useState(
    Boolean(account.mediaConsent ?? account.googleConsent),
  );
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const accept =
    mode === "photo"
      ? ".jpg,.jpeg,.png,.webp"
      : ".mov,.mp4,.jpg,.jpeg,.webp,.png";
  const options = videoStartOptions(prompt);
  const consentNeeded = needsMediaConsent(
    mode,
    prompt,
    options.analyze,
    options.captions,
  );
  async function create() {
    if (!file || !prompt.trim() || busy) return;
    if (consentNeeded && !consent) {
      setError(
        `Allow ${recipient} to receive this media before creating the project.`,
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const library = await request<Library>("/library");
      let assetId = "";
      let fingerprint = "";
      try {
        assetId = await upload(
          file,
          library.assets,
          new AbortController().signal,
          (label, n) => setProgress(label + " · " + n + "%"),
        );
        const asset = (await request<Library>("/library")).assets.find(
          (row) => row.id === assetId,
        );
        fingerprint = asset?.fingerprint ?? "0".repeat(64);
      } catch (uploadError) {
        const pending = (await request<Library>("/library")).assets.find(
          (row) => row.name === file.name && row.state === "uploading",
        );
        if (!pending) throw uploadError;
        assetId = pending.id;
        fingerprint = pending.fingerprint;
      }
      const project = await request<Project>("/projects", {
        name,
        mode,
        prompt,
        media: [assetId],
        pendingUpload: {
          id: assetId,
          name: file.name,
          fingerprint,
        },
        consent: consentNeeded && consent,
        consentProvider: provider,
      });
      try {
        sessionStorage.removeItem(editDraftKey(mode));
      } catch {
        // Upload and project creation do not depend on browser storage.
      }
      window.location.href =
        (mode === "photo" ? "/photo/" : "/video/") + project.id;
    } catch (e) {
      setError(readable(e));
      setBusy(false);
    }
  }
  return (
    <main className="startPage startStudio">
      <header>
        <StudioBrand href="/workspace" />
        <div className="project">
          <span>/</span> {mode === "photo" ? "Edit photo" : "Edit video"}
        </div>
      </header>
      <section className="startBody">
        <a className="startBack" href="/workspace">
          <ArrowLeft /> Workspace
        </a>
        <h1>
          {mode === "photo" ? "Start a photo edit" : "Start a video edit"}
        </h1>
        <p>
          Add your source and describe the change you want to review in the
          editor.
        </p>
        <div className="startFormGrid">
          <div className="startSource">
            <label>
              Project name
              <input
                value={name}
                maxLength={80}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div
              className="dropZone"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (busy) return;
                const next = event.dataTransfer.files[0];
                if (next) setFile(next);
              }}
            >
              <CloudUpload />
              <p>{file ? file.name : "Drop your media here"}</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                Choose file
              </button>
              <input
                hidden
                ref={picker}
                type="file"
                accept={accept}
                disabled={busy}
                onChange={(event) => setFile(event.target.files?.[0])}
              />
            </div>
          </div>
          <div className="startInstruction">
            <label>
              Describe the edit
              <textarea
                rows={4}
                maxLength={600}
                disabled={busy}
                value={prompt}
                placeholder={
                  mode === "photo"
                    ? "Remove the person in the background, then crop it square."
                    : "Keep the interview answer and add captions."
                }
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
            {consentNeeded && (
              <label className="consent">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                />
                I agree to send this media and prompt to {recipient} for the
                requested edit. Only share media you have permission to send.
              </label>
            )}
            {progress && <p role="status">{progress}</p>}
            {error && <p role="alert">{error}</p>}
            <button
              className="primary"
              disabled={busy || !file || !prompt.trim() || !name.trim()}
              onClick={() => void create()}
            >
              {busy && <LoaderCircle className="spin" />}
              Open editor
              {!busy && <ArrowRight />}
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
