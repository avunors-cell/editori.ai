"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Download, LoaderCircle, Undo2 } from "lucide-react";
import { AccountMenu } from "./account";
import { ChatPanel, MediaConsentPrompt } from "./chat-panel";
import { StudioBrand } from "./studio-brand";
import {
  api,
  request,
  readable,
  upload,
  type Account,
  type Library,
} from "./client";
import {
  cropForRatio,
  isPhotoEdit,
  photoNeedsRetouch,
  type PhotoEdit,
  type Project,
} from "../shared/contracts";

export function PhotoStudio({
  account,
  projectId,
}: {
  account: Account;
  projectId: string;
}) {
  const [project, setProject] = useState<Project>();
  const [library, setLibrary] = useState<Library>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const provider = account.aiProvider ?? "google";
  const [mediaConsent, setMediaConsent] = useState(
    Boolean(account.mediaConsent ?? account.googleConsent),
  );
  const [pendingConsent, setPendingConsent] = useState<string>();
  const [compare, setCompare] = useState<"original" | "proposed" | "applied">(
    "applied",
  );
  const started = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    const [next, lib] = await Promise.all([
      request<Project>("/projects/" + projectId),
      request<Library>("/library"),
    ]);
    if (next.owner !== account.id || next.mode !== "photo")
      throw new Error("Project not found.");
    setProject(next);
    setLibrary(lib);
    return next;
  }, [account.id, projectId]);
  useEffect(() => {
    let live = true;
    load().catch((e) => live && setError(readable(e)));
    const timer = setInterval(() => {
      void load().catch(() => {});
    }, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [load]);
  const photo = project && isPhotoEdit(project.edit) ? project.edit : undefined;
  const asset = library?.assets.find((row) => row.id === photo?.original);
  useEffect(() => {
    if (!project || started.current) return;
    if (project.start?.status === "queued") {
      started.current = true;
      setBusy(true);
      request<Project>("/projects/" + project.id + "/start", {})
        .then((next) => {
          setProject(next);
          if (next.proposal?.kind === "photo") setCompare("proposed");
        })
        .catch(() => load().catch((e) => setError(readable(e))))
        .finally(() => setBusy(false));
    }
  }, [project]);
  async function save(edit: PhotoEdit) {
    if (!project) return;
    const next = await request<Project>("/projects/" + project.id, {
      edit,
      chat: project.chat,
      media: project.media,
      revision: project.revision,
    });
    setProject(next);
  }
  async function signOut() {
    await request("/auth/logout", {});
    window.dispatchEvent(new Event("editori-logout"));
  }
  async function allowMedia(id: string) {
    const next = await request<Project>("/projects/" + id + "/consent", {
      provider,
    });
    setProject(next);
    setMediaConsent(true);
    setPendingConsent(undefined);
  }
  async function consentToFirstEdit() {
    if (!project) return;
    setBusy(true);
    setError("");
    try {
      await allowMedia(project.id);
    } catch (error) {
      setError(readable(error));
    } finally {
      setBusy(false);
    }
  }
  async function send(prompt: string, grantConsent = false) {
    if (!project) return;
    if (photoNeedsRetouch(prompt) && !mediaConsent && !grantConsent) {
      setError("");
      setPendingConsent(prompt);
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (grantConsent) await allowMedia(project.id);
      const chat = [
        ...project.chat,
        {
          id: crypto.randomUUID(),
          role: "user" as const,
          text: prompt,
          created: Date.now(),
        },
      ];
      await request("/projects/" + project.id, {
        edit: project.edit,
        chat,
        media: project.media,
      });
      const result = await request<{ project: Project }>("/ai/photo", {
        prompt,
        projectId: project.id,
        revision: project.revision,
        requestId: crypto.randomUUID(),
      });
      setProject(result.project);
      setCompare("proposed");
    } catch (e) {
      setError(readable(e));
      await load();
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!project?.proposal) return;
    setProject(
      await request<Project>("/projects/" + project.id + "/apply", {
        requestId: project.proposal.requestId,
      }),
    );
    setCompare("applied");
  }
  async function undo() {
    if (!project) return;
    setProject(await request<Project>("/projects/" + project.id + "/undo", {}));
  }
  async function retry() {
    if (!project) return;
    started.current = false;
    setProject(
      await request<Project>("/projects/" + project.id + "/retry", {}),
    );
  }
  async function resume(file: File) {
    if (!project || !library) return;
    setBusy(true);
    try {
      const id = await upload(
        file,
        library.assets,
        new AbortController().signal,
        () => {},
      );
      const next = await request<Project>("/projects/" + project.id, {
        edit: { ...(project.edit as PhotoEdit), asset: id, original: id },
        media: [id],
        pendingUpload: null,
      });
      setProject(next);
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(false);
    }
  }
  async function exportPng() {
    if (!project) return;
    setBusy(true);
    try {
      const job = await request<{ id: string }>(
        "/projects/" + project.id + "/export",
        {},
      );
      window.location.href = api + "/exports/" + job.id + "/download";
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(false);
    }
  }
  if (!project || !photo)
    return (
      <main className="accountLoading">
        {error || "Opening photo project…"}
      </main>
    );
  const originalId = photo.versions[0].id;
  const proposal =
    project.proposal?.kind === "photo" &&
    project.proposal.revision === project.revision
      ? project.proposal
      : undefined;
  const view = compare === "proposed" && !proposal ? "applied" : compare;
  const preview = view === "proposed" ? proposal : undefined;
  const shown =
    view === "original"
      ? originalId
      : (preview?.revisionId ?? photo.applied ?? originalId);
  const fit = view === "original" ? "contain" : (preview?.fit ?? photo.fit);
  const crop = preview?.crop ?? photo.crop;
  const [ratioWidth, ratioHeight] = (preview?.ratio ?? photo.ratio)
    .split(":")
    .map(Number);
  const ratio =
    view === "original" && asset?.meta
      ? asset.meta.width / asset.meta.height
      : ratioWidth / ratioHeight;
  const preparing =
    !asset || asset.state !== "ready"
      ? asset?.state === "uploading"
        ? "Upload interrupted. Choose the same file to resume."
        : "Preparing preview · " + (asset?.progress ?? 0) + "%"
      : "";
  return (
    <main className="workspace photoWorkspace">
      <header>
        <StudioBrand href="/workspace" />
        <div className="project">
          <span>/</span> {project.name}
        </div>
        <AccountMenu
          account={account}
          usage={library?.usage}
          signOut={signOut}
        />
        <button
          className="primary export"
          disabled={busy || !!preparing}
          onClick={() => void exportPng()}
        >
          {busy ? <LoaderCircle className="spin" /> : <Download />}
          Export PNG
        </button>
      </header>
      {error && error !== project.start?.error && (
        <div role="alert" className="notice photoNotice">
          {error}
        </div>
      )}
      <ChatPanel
        project={project}
        busy={busy}
        error={error === project.start?.error ? "" : error}
        enabled={Boolean(library?.imageEdit?.available || library)}
        unavailable={
          library?.imageEdit && !library.imageEdit.available
            ? library.imageEdit.reason
            : undefined
        }
        onSend={send}
        onRetry={retry}
        onApply={apply}
        onUndo={undo}
        canUndo={Boolean(project.undo)}
        extra={
          pendingConsent ? (
            <MediaConsentPrompt
              provider={provider}
              prompt={pendingConsent}
              busy={busy}
              onAllow={() => send(pendingConsent, true)}
              onCancel={() => setPendingConsent(undefined)}
            />
          ) : project.start?.status === "waiting_consent" ? (
            <MediaConsentPrompt
              provider={provider}
              busy={busy}
              onAllow={consentToFirstEdit}
            />
          ) : null
        }
      />
      <section className="photoStage">
        {preparing ? (
          <div className="prepState">
            <p>{preparing}</p>
            {asset?.state === "uploading" && (
              <button onClick={() => picker.current?.click()}>
                Reselect file to resume
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="compareBar">
              {(["original", "proposed", "applied"] as const).map((mode) => (
                <button
                  key={mode}
                  aria-pressed={view === mode}
                  disabled={mode === "proposed" && !proposal}
                  onClick={() => setCompare(mode)}
                >
                  {mode === "original"
                    ? "Original"
                    : mode === "proposed"
                      ? "Proposed"
                      : "Current"}
                </button>
              ))}
              {project.undo && (
                <button onClick={() => void undo()}>
                  <Undo2 /> Undo
                </button>
              )}
            </div>
            <div className="photoCanvas">
              <div
                className="photoFrame"
                style={{ "--photo-ratio": ratio } as CSSProperties}
              >
                <img
                  src={api + "/projects/" + project.id + "/revisions/" + shown}
                  alt={
                    view === "original"
                      ? "Original photo"
                      : view === "proposed"
                        ? "Proposed photo edit"
                        : "Current photo edit"
                  }
                  style={
                    fit === "cover"
                      ? {
                          width: 100 / crop.width + "%",
                          height: 100 / crop.height + "%",
                          left: (-100 * crop.x) / crop.width + "%",
                          top: (-100 * crop.y) / crop.height + "%",
                        }
                      : { objectFit: "contain" }
                  }
                />
              </div>
            </div>
          </>
        )}
      </section>
      <aside className="settings">
        <div className="strip">
          <span>Crop, reframe and resize</span>
        </div>
        <div className="settingsBody">
          <h4>Canvas</h4>
          <div className="ratios">
            {(["16:9", "9:16", "1:1"] as const).map((ratio) => (
              <button
                key={ratio}
                aria-pressed={photo.ratio === ratio}
                onClick={() =>
                  void save({
                    ...photo,
                    ratio,
                    crop: cropForRatio(
                      ratio,
                      asset?.meta?.width ?? 1,
                      asset?.meta?.height ?? 1,
                    ),
                  })
                }
              >
                {ratio}
              </button>
            ))}
          </div>
          <h4>Resolution</h4>
          <div className="choice">
            {([720, 1080] as const).map((size) => (
              <button
                key={size}
                aria-pressed={photo.size === size}
                onClick={() => void save({ ...photo, size })}
              >
                {size}p
              </button>
            ))}
          </div>
          <h4>Framing</h4>
          <div className="choice">
            <button
              aria-pressed={photo.fit === "contain"}
              onClick={() => void save({ ...photo, fit: "contain" })}
            >
              Fit
            </button>
            <button
              aria-pressed={photo.fit === "cover"}
              onClick={() => void save({ ...photo, fit: "cover" })}
            >
              Fill
            </button>
          </div>
          <label>
            Crop width
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.01}
              value={photo.crop.width}
              onChange={(event) =>
                void save({
                  ...photo,
                  crop: {
                    ...photo.crop,
                    width: Number(event.target.value),
                    x: Math.min(photo.crop.x, 1 - Number(event.target.value)),
                  },
                })
              }
            />
          </label>
          <p>
            Original stays available. Applied retouches are saved as separate
            versions.
          </p>
        </div>
      </aside>
      <input
        hidden
        ref={picker}
        type="file"
        accept=".jpg,.jpeg,.png,.webp"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void resume(file);
        }}
      />
    </main>
  );
}
