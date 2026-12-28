"use client";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  Scissors,
  SkipBack,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Maximize2,
  Layers,
  Clock3,
  Copy,
  Undo2,
} from "lucide-react";
import { CaptionList } from "./prompt-editor";
import { AccountMenu } from "./account";
import { ChatPanel } from "./chat-panel";
import {
  api,
  request,
  upload,
  readable,
  type Account,
  type Library,
} from "./client";
import {
  dimensions,
  lengthOf,
  trimCaptions,
  MAX_FRAMES,
  FPS,
  isPhotoEdit,
  videoStartOptions,
  type Asset,
  type Draft,
  type Clip,
  type Project,
} from "../shared/contracts";
import { SequencePreview } from "./preview";

const seconds = (n: number) => Number((n / FPS).toFixed(3));
const pad = (v: number) => String(v).padStart(2, "0");
function time(f: number) {
  return (
    pad(Math.floor(f / 1800)) +
    ":" +
    pad(Math.floor(f / 30) % 60) +
    ":" +
    pad(f % 30)
  );
}
function size(bytes: number) {
  return bytes > 999999
    ? (bytes / 1e6).toFixed(1) + " MB"
    : Math.ceil(bytes / 1000) + " KB";
}
const thumbnail = (a: string) => api + "/assets/" + a + "/thumbnail";

export function VideoStudio({
  account,
  projectId,
}: {
  account: Account;
  projectId: string;
}) {
  const [library, setLibrary] = useState<Library>({
    assets: [],
    jobs: [],
    storage: "disk",
  });
  const [project, setProject] = useState<Project>();
  const [online, setOnline] = useState<boolean>();
  const [edit, setEdit] = useState<Draft>({
    size: 1080,
    ratio: "16:9",
    format: "mp4",
    clips: [],
  });
  const [selected, pick] = useState(0),
    [frame, setFrame] = useState(0),
    [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState<"media" | "exports">("media");
  const [error, warn] = useState(""),
    [drag, setDrag] = useState(false);
  const [transfer, send] = useState<{ label: string; percent: number }>();
  const [posting, post] = useState(false);
  const [chatBusy, setChatBusy] = useState(false);
  const [googleConsent, setGoogleConsent] = useState(
    Boolean(account.googleConsent),
  );
  const [pendingConsent, setPendingConsent] = useState<string>();
  const player = useRef<PlayerRef>(null),
    picker = useRef<HTMLInputElement>(null);
  const stop = useRef<AbortController | null>(null);
  const started = useRef(false);
  const hydrated = useRef(false);
  const refresh = useCallback(async () => {
    try {
      const value = await request<Library>("/library");
      setLibrary(value);
      setOnline(true);
      return value;
    } catch {
      setOnline(false);
    }
  }, []);
  const loadProject = useCallback(async () => {
    const value = await request<Project>("/projects/" + projectId);
    if (value.owner !== account.id || value.mode !== "video" || isPhotoEdit(value.edit))
      throw new Error("Project not found.");
    setProject(value);
    if (!hydrated.current) {
      setEdit(value.edit);
      hydrated.current = true;
    }
    return value;
  }, [account.id, projectId]);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      await refresh();
      try {
        if (live) await loadProject();
      } catch (e) {
        if (live) warn(readable(e));
      }
      if (!live) return;
      timer = setTimeout(update, 2000);
    };
    void update();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [refresh, loadProject]);
  const { assets, jobs } = library;
  const add = useCallback((a: Asset) => {
    if (!a.meta || a.state !== "ready") return;
    setEdit((current) => {
      const capacity = MAX_FRAMES - lengthOf(current);
      if (current.clips.length >= 20 || !capacity) return current;
      const clip: Clip = {
        asset: a.id,
        start: 0,
        frames: Math.min(
          capacity,
          a.meta!.kind === "image" ? 150 : a.meta!.frames,
        ),
        fit: "contain",
        mute: false,
      };
      return { ...current, clips: [...current.clips, clip] };
    });
  }, []);
  useEffect(() => {
    if (!project || !hydrated.current) return;
    const pending = project.pendingUpload;
    if (!pending) return;
    const asset = assets.find((row) => row.id === pending.id);
    if (asset?.state === "ready") {
      if (!edit.clips.some((clip) => clip.asset === asset.id)) add(asset);
      void request<Project>("/projects/" + project.id, {
        edit,
        media: [...new Set([...project.media, asset.id])],
        pendingUpload: null,
      }).then(setProject);
    }
  }, [assets, project, add, edit]);
  useEffect(() => {
    if (!project || started.current) return;
    if (project.start?.status === "queued" && edit.clips.length) {
      started.current = true;
      setChatBusy(true);
      request<Project>("/projects/" + project.id + "/start", {})
        .then((next) => {
          setProject(next);
        })
        .catch(() => loadProject().catch((e) => warn(readable(e))))
        .finally(() => setChatBusy(false));
    }
  }, [project, edit.clips.length]);
  const saving = useRef(Promise.resolve());
  function saveDraft(value: Draft) {
    if (!project) return Promise.resolve();
    saving.current = saving.current.catch(() => {}).then(() =>
      request<Project>("/projects/" + project.id, {
        edit: value,
        media: [...new Set([...project.media, ...value.clips.map((c) => c.asset)])],
      }).then((next) => {
        setProject(next);
      }),
    );
    return saving.current;
  }
  useEffect(() => {
    if (!hydrated.current || !project) return;
    const timer = setTimeout(
      () => void saveDraft(edit).catch((e) => warn(readable(e))),
      400,
    );
    return () => clearTimeout(timer);
  }, [edit]);
  async function signOut() {
    stop.current?.abort();
    await saveDraft(edit).catch(() => {});
    await request("/auth/logout", {});
    window.dispatchEvent(new Event("editori-logout"));
  }
  const total = lengthOf(edit),
    clip = edit.clips[selected],
    active = assets.find((a) => a.id === clip?.asset);
  const start = edit.clips.slice(0, selected).reduce((s, c) => s + c.frames, 0);
  const at = Math.max(0, Math.min(frame, Math.max(total - 1, 0)));
  const source = active?.meta,
    canvas = dimensions(edit);
  const inputProps = useMemo(() => ({ edit, assets }), [edit, assets]);
  useEffect(() => {
    const p = player.current;
    if (!p) {
      setPlaying(false);
      setFrame(0);
      return;
    }
    const update = () => setFrame(p.getCurrentFrame());
    const on = () => setPlaying(true),
      off = () => setPlaying(false);
    p.addEventListener("frameupdate", update);
    p.addEventListener("play", on);
    p.addEventListener("pause", off);
    p.addEventListener("ended", off);
    return () => {
      p.removeEventListener("frameupdate", update);
      p.removeEventListener("play", on);
      p.removeEventListener("pause", off);
      p.removeEventListener("ended", off);
    };
  }, [total]);
  function seek(n: number) {
    player.current?.seekTo(Math.max(0, Math.min(n, total - 1)));
  }
  function change(patch: Partial<Clip>) {
    setEdit({
      ...edit,
      clips: edit.clips.map((c, i) =>
        i === selected ? trimCaptions({ ...c, ...patch }) : c,
      ),
    });
  }
  function trim(action: "split" | "left" | "right" | "delete" | "copy") {
    if (!clip) return;
    const clips = [...edit.clips];
    let i = selected;
    if (action === "delete") clips.splice(i, 1);
    if (action === "left" || action === "right") {
      const j = i + (action === "left" ? -1 : 1);
      if (!clips[j]) return;
      [clips[i], clips[j]] = [clips[j], clips[i]];
      i = j;
    }
    if (action === "copy") {
      clips.splice(i + 1, 0, {
        ...clip,
        frames: Math.min(clip.frames, MAX_FRAMES - total),
      });
      i++;
    }
    if (action === "split") {
      const head = at - start;
      if (head < 1 || head >= clip.frames || clips.length >= 20) return;
      clips.splice(
        i,
        1,
        { ...clip, frames: head },
        {
          ...clip,
          frames: clip.frames - head,
          start: source?.kind === "image" ? 0 : clip.start + head,
        },
      );
      i++;
    }
    setEdit({ ...edit, clips: clips.map(trimCaptions) });
    pick(Math.max(0, Math.min(i, clips.length - 1)));
  }
  const room = total < MAX_FRAMES && edit.clips.length < 20;
  const canSplit =
    !!clip && at > start && at < start + clip.frames && edit.clips.length < 20;
  async function importFiles(list: File[]) {
    if (!list.length || stop.current) return;
    setTab("media");
    warn("");
    const controller = new AbortController();
    stop.current = controller;
    let current = assets;
    try {
      for (const file of list) {
        const id = await upload(file, current, controller.signal, (label, percent) =>
          send({ label: label + " · " + file.name, percent }),
        );
        const lib = await refresh();
        if (lib) current = lib.assets;
        const asset = current.find((row) => row.id === id);
        if (asset) add(asset);
        if (project)
          setProject((currentProject) =>
            currentProject
              ? {
                  ...currentProject,
                  media: [...new Set([...currentProject.media, id])],
                }
              : currentProject,
          );
      }
    } catch (e) {
      if (!controller.signal.aborted) warn(readable(e));
    } finally {
      send(undefined);
      stop.current = null;
    }
  }
  async function action(path: string, method: "DELETE" | "POST") {
    try {
      await request(path, method === "POST" ? {} : undefined, method);
      await refresh();
    } catch (e) {
      warn(readable(e));
    }
  }
  async function submit() {
    if (!total || posting) return;
    post(true);
    warn("");
    try {
      await request("/exports", { edit, id: crypto.randomUUID() });
      setTab("exports");
      await refresh();
    } catch (e) {
      warn(readable(e));
    } finally {
      post(false);
    }
  }
  async function sendChat(prompt: string, grantConsent = false) {
    if (!project) return;
    const options = videoStartOptions(prompt);
    if (
      (options.analyze || options.captions) &&
      !googleConsent &&
      !grantConsent
    ) {
      warn("");
      setPendingConsent(prompt);
      return;
    }
    setChatBusy(true);
    warn("");
    try {
      if (grantConsent) {
        const consented = await request<Project>(
          "/projects/" + project.id + "/consent",
          {},
        );
        setGoogleConsent(true);
        setPendingConsent(undefined);
        setProject(consented);
      }
      const next = await request<Project>(
        "/projects/" + project.id + "/video",
        {
          prompt,
          selected,
          frame: at,
          analyze: options.analyze,
          captions: options.captions,
          requestId: crypto.randomUUID(),
        },
      );
      setProject(next);
    } catch (e) {
      warn(readable(e));
    } finally {
      setChatBusy(false);
    }
  }
  async function consentToFirstEdit() {
    if (!project) return;
    setChatBusy(true);
    warn("");
    try {
      const next = await request<Project>(
        "/projects/" + project.id + "/consent",
        {},
      );
      setGoogleConsent(true);
      setProject(next);
    } catch (e) {
      warn(readable(e));
    } finally {
      setChatBusy(false);
    }
  }
  async function applyProposal() {
    if (!project?.proposal) return;
    const next = await request<Project>("/projects/" + project.id + "/apply", {
      requestId: project.proposal.requestId,
    });
    setProject(next);
    if (!isPhotoEdit(next.edit)) setEdit(next.edit);
  }
  async function undoProposal() {
    if (!project) return;
    const next = await request<Project>("/projects/" + project.id + "/undo", {});
    setProject(next);
    if (!isPhotoEdit(next.edit)) setEdit(next.edit);
  }
  async function retryStart() {
    if (!project) return;
    started.current = false;
    setProject(await request<Project>("/projects/" + project.id + "/retry", {}));
  }
  const previewEdit =
    project?.proposal?.kind === "video" ? project.proposal.edit : edit;
  const allowance = library.usage;
  const quotaFull =
    allowance && allowance[edit.format] >= allowance.limits[edit.format];
  const firstPreviewMissing =
    project?.start?.status === "ready" &&
    !project.proposal &&
    !project.chat.some((message) =>
      message.role === "assistant" && message.requestId === project.start?.requestId,
    );
  if (!project)
    return <main className="accountLoading">{error || "Opening video project…"}</main>;
  return (
    <main
      className="studio withChat"
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        void importFiles([...e.dataTransfer.files]);
      }}
    >
      <input
        hidden
        type="file"
        multiple
        accept=".mov,.mp4,.jpg,.jpeg,.webp,.png"
        ref={picker}
        onChange={(e) => {
          void importFiles(Array.from(e.target.files || []));
          e.target.value = "";
        }}
      />
      <header>
        <a className="brand" href="/">
          <svg width="30" height="28" viewBox="0 0 30 28" fill="currentColor">
            <path d="M0 5h10l5 9-5 9H0l5-9zM17 5h12l-5 9 5 9H17l-5-9z" />
          </svg>
          Editori
        </a>
        <div className="project">
          <span>/</span> {project.name}
        </div>
        <div className="status">
          <i className={online ? "live" : ""} />
          {online ? "Local workspace" : "Connecting"}
        </div>
        <AccountMenu account={account} usage={library.usage} signOut={signOut} />
        <button
          className="primary export"
          disabled={!total || posting || !online || quotaFull}
          onClick={submit}
        >
          {posting ? <LoaderCircle className="spin" /> : <ArrowUpRight />}
          Export {edit.format.toUpperCase()}
        </button>
      </header>
      {drag && <div className="drop">Drop media to import</div>}
      {(online === false || (error && error !== project.start?.error)) && (
        <div role="alert" className="notice">
          {online === false ? "Media service unavailable. Reconnecting…" : error}
          {error && (
            <button aria-label="Dismiss" onClick={() => warn("")}>
              <X />
            </button>
          )}
        </div>
      )}
      <ChatPanel
        project={project}
        busy={chatBusy}
        error=""
        enabled={Boolean(library.gemini)}
        unavailable={
          library.gemini
            ? undefined
            : "Gemini is unavailable. Check the media server connection and API key."
        }
        onSend={sendChat}
        onRetry={retryStart}
        onApply={applyProposal}
        onUndo={undoProposal}
        canUndo={Boolean(project.undo)}
        extra={
          pendingConsent ? (
            <div>
              <p>Allow Google to receive video or audio for this prompt?</p>
              <p>{pendingConsent}</p>
              <button
                disabled={chatBusy}
                onClick={() => void sendChat(pendingConsent, true)}
              >
                Allow Google and send
              </button>
              <button
                disabled={chatBusy}
                onClick={() => setPendingConsent(undefined)}
              >
                Cancel
              </button>
            </div>
          ) : project.start?.status === "waiting_consent" ? (
            <button
              disabled={chatBusy}
              onClick={() => void consentToFirstEdit()}
            >
              Allow Google to receive this media
            </button>
          ) : firstPreviewMissing ? (
            <button disabled={chatBusy} onClick={() => void retryStart()}>
              Retry first instruction
            </button>
          ) : project.pendingUpload &&
            assets.find((a) => a.id === project.pendingUpload?.id)?.state !==
              "ready" ? (
            <p>
              {assets.find((a) => a.id === project.pendingUpload?.id)?.state ===
              "uploading"
                ? "Upload interrupted. Choose the same file to resume."
                : "Preparing preview…"}
              <button onClick={() => picker.current?.click()}>
                Reselect file
              </button>
            </p>
          ) : null
        }
      />
      <aside className="bin">
        <nav>
          {(["media", "exports"] as const).map((t) => (
            <button
              key={t}
              className={tab === t ? "active" : ""}
              onClick={() => setTab(t)}
            >
              {t === "media" ? <FolderOpen /> : <Download />}
              {t === "media" ? "Media" : "Exports"}
            </button>
          ))}
        </nav>
        <div className="binContent">
          {tab === "media" ? (
            <>
              <button className="import" onClick={() => picker.current?.click()}>
                <Plus /> Import media
              </button>
              {transfer && (
                <div className="transfer">
                  <span>{transfer.label}</span>
                  <progress value={transfer.percent} max="100" />
                </div>
              )}
              {assets
                .filter(
                  (a) =>
                    project.media.includes(a.id) ||
                    project.pendingUpload?.id === a.id ||
                    edit.clips.some((c) => c.asset === a.id),
                )
                .map((a) => (
                <div className="asset" key={a.id}>
                  <button
                    className="source"
                    disabled={a.state !== "ready" || !room}
                    onClick={() => add(a)}
                  >
                    {a.state === "ready" ? <img src={thumbnail(a.id)} alt="" /> : <Film />}
                    <span>
                      {a.name}
                      <small>{size(a.bytes)}</small>
                    </span>
                  </button>
                  {a.state !== "ready" && a.state !== "failed" && (
                    <small>
                      {a.state === "uploading"
                        ? "Resume by choosing the file again"
                        : "Preparing preview · " + a.progress + "%"}
                    </small>
                  )}
                </div>
              ))}
            </>
          ) : (
            jobs.map((j) => (
              <div className="job" key={j.id}>
                <b>
                  {j.draft.format.toUpperCase()} · {j.state}
                </b>
                {j.state === "ready" && (
                  <a href={api + "/exports/" + j.id + "/download"}>
                    <Download /> Download
                  </a>
                )}
              </div>
            ))
          )}
        </div>
      </aside>
      <section className="preview">
        <div className="strip previewBar">
          <span>
            <Clapperboard />
            Preview
          </span>
          <small>
            {canvas.width} × {canvas.height}
          </small>
          {project.undo && (
            <button onClick={() => void undoProposal()}>
              <Undo2 /> Undo
            </button>
          )}
        </div>
        <div className="stage">
          {lengthOf(previewEdit) ? (
            <Player
              ref={player}
              component={SequencePreview}
              inputProps={{ edit: previewEdit, assets }}
              durationInFrames={lengthOf(previewEdit)}
              fps={FPS}
              compositionWidth={dimensions(previewEdit).width}
              compositionHeight={dimensions(previewEdit).height}
              clickToPlay
              style={{ width: "100%", height: "100%" }}
            />
          ) : (
            <div className="intro">
              <div className="introCopy">
                <h1>Preparing your edit</h1>
                <p>Media preparation appears here, then the first instruction runs.</p>
              </div>
            </div>
          )}
        </div>
        <div className="transport">
          <output>
            {time(at)} <span>/ {time(total)}</span>
          </output>
          <button disabled={!total} onClick={() => player.current?.toggle()}>
            {playing ? <Pause /> : <Play />}
          </button>
          <button disabled={!total} onClick={() => player.current?.requestFullscreen()}>
            <Maximize2 />
          </button>
        </div>
      </section>
      <aside className="settings">
        <div className="strip">
          <span>
            <SlidersHorizontal />
            Output settings
          </span>
        </div>
        <div className="settingsBody">
          <h4>Canvas</h4>
          <div className="ratios">
            {(["16:9", "9:16", "1:1"] as const).map((r) => (
              <button
                key={r}
                aria-pressed={edit.ratio === r}
                onClick={() => setEdit({ ...edit, ratio: r })}
              >
                {r}
              </button>
            ))}
          </div>
          <h4>Resolution</h4>
          <div className="choice">
            {([720, 1080] as const).map((s) => (
              <button
                key={s}
                aria-pressed={edit.size === s}
                onClick={() => setEdit({ ...edit, size: s })}
              >
                {s}p
              </button>
            ))}
          </div>
          <h4>Export as</h4>
          <div className="choice">
            <button
              aria-pressed={edit.format === "mp4"}
              onClick={() => setEdit({ ...edit, format: "mp4" })}
            >
              <Film /> Video
            </button>
            <button
              aria-pressed={edit.format === "png"}
              onClick={() => setEdit({ ...edit, format: "png" })}
            >
              <ImageIcon /> Frame
            </button>
          </div>
          {clip && source && (
            <div className="clipSettings">
              <CaptionList edit={edit} selected={selected} seek={seek} change={setEdit} />
              <div className="choice">
                <button
                  aria-pressed={clip.fit === "contain"}
                  onClick={() => change({ fit: "contain" })}
                >
                  Fit
                </button>
                <button
                  aria-pressed={clip.fit === "cover"}
                  onClick={() => change({ fit: "cover" })}
                >
                  Fill
                </button>
              </div>
              {source.audio && (
                <button onClick={() => change({ mute: !clip.mute })}>
                  {clip.mute ? <VolumeX /> : <Volume2 />}
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
      <section className="timeline">
        <div className="tools">
          <span>
            <Layers /> Timeline
          </span>
          <button disabled={!canSplit} onClick={() => trim("split")}>
            <Scissors />
          </button>
          <button disabled={!clip || !room} onClick={() => trim("copy")}>
            <Copy />
          </button>
          <button disabled={!selected} onClick={() => trim("left")}>
            <ChevronLeft />
          </button>
          <button disabled={selected >= edit.clips.length - 1} onClick={() => trim("right")}>
            <ChevronRight />
          </button>
          <button disabled={!clip} onClick={() => trim("delete")}>
            <Trash2 />
          </button>
          <small>
            <Clock3 /> {seconds(total)} / 60 s
          </small>
        </div>
        <div className="track">
          <input
            aria-label="Seek timeline"
            type="range"
            disabled={!total}
            min="0"
            max={Math.max(total - 1, 1)}
            value={at}
            onChange={(e) => seek(Number(e.target.value))}
          />
          <div className="clips">
            {edit.clips.map((c, i) => (
              <button
                key={i}
                className={selected === i ? "clip selected" : "clip"}
                onClick={() => pick(i)}
                style={{
                  flex: c.frames + " 1 0%",
                  backgroundImage:
                    "linear-gradient(#1113,#1117),url(" + thumbnail(c.asset) + ")",
                }}
              >
                <b>
                  {i + 1} · {seconds(c.frames)}s
                </b>
              </button>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
