"use client";

import { useMemo, useRef, useState } from "react";
import { CloudUpload, LoaderCircle } from "lucide-react";
import { AccountGate } from "./account";
import { request, readable, upload, type Account, type Library } from "./client";
import {
  needsGoogleMedia,
  videoStartOptions,
  type Project,
  type ProjectMode,
} from "../shared/contracts";

export default function StartPage() {
  return (
    <AccountGate>{(account) => <GuidedStart account={account} />}</AccountGate>
  );
}

function GuidedStart({ account }: { account: Account }) {
  const mode = useMemo<ProjectMode>(() => {
    const value = new URLSearchParams(window.location.search).get("mode");
    return value === "photo" ? "photo" : "video";
  }, []);
  const [name, setName] = useState(
    mode === "photo" ? "Photo project" : "Video project",
  );
  const [prompt, setPrompt] = useState("");
  const [consent, setConsent] = useState(Boolean(account.googleConsent));
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const accept =
    mode === "photo" ? ".jpg,.jpeg,.png,.webp" : ".mov,.mp4,.jpg,.jpeg,.webp,.png";
  const options = videoStartOptions(prompt);
  const consentNeeded = needsGoogleMedia(
    mode,
    prompt,
    options.analyze,
    options.captions,
  );
  async function create() {
    if (!file || !prompt.trim() || busy) return;
    if (consentNeeded && !consent) {
      setError("Allow Google to receive this media before creating the project.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const library = await request<Library>("/library");
      let assetId = "";
      let fingerprint = "";
      try {
        assetId = await upload(file, library.assets, new AbortController().signal, (label, n) =>
          setProgress(label + " · " + n + "%"),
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
        consent,
      });
      window.location.href =
        (mode === "photo" ? "/photo/" : "/video/") + project.id;
    } catch (e) {
      setError(readable(e));
      setBusy(false);
    }
  }
  return (
    <main className="startPage">
      <header>
        <a className="brand" href="/">
          Editori
        </a>
        <div className="project">
          <span>/</span> {mode === "photo" ? "Edit photo" : "Edit video"}
        </div>
      </header>
      <section className="startBody">
        <h1>{mode === "photo" ? "Start a photo edit" : "Start a video edit"}</h1>
        <p>
          Upload {mode === "photo" ? "a photo" : "media"}, name the project and
          describe the first edit. The workspace opens with that instruction in
          the left chat.
        </p>
        <label>
          Project name
          <input
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div
          className="dropZone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const next = event.dataTransfer.files[0];
            if (next) setFile(next);
          }}
        >
          <CloudUpload />
          <p>{file ? file.name : "Drop media here or choose a file"}</p>
          <button type="button" onClick={() => picker.current?.click()}>
            Choose file
          </button>
          <input
            hidden
            ref={picker}
            type="file"
            accept={accept}
            onChange={(event) => setFile(event.target.files?.[0])}
          />
        </div>
        <label>
          Describe the edit
          <textarea
            rows={4}
            maxLength={600}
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
            I agree to send this media and prompt to Google for the requested
            edit. Only share media you have permission to send.
          </label>
        )}
        {progress && <p>{progress}</p>}
        {error && <p role="alert">{error}</p>}
        <button
          className="primary"
          disabled={busy || !file || !prompt.trim() || !name.trim()}
          onClick={() => void create()}
        >
          {busy && <LoaderCircle className="spin" />}
          Create project
        </button>
      </section>
    </main>
  );
}
