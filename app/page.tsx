"use client";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  CloudUpload,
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
  Upload,
  Volume2,
  VolumeX,
  X,
  Maximize2,
  Layers,
  Clock3,
  Copy,
  Undo2,
} from "lucide-react";
import { CaptionList, PromptEditor } from "./prompt-editor";
import { AccountGate, AccountMenu } from "./account";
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
  initial,
  lengthOf,
  trimCaptions,
  MAX_FRAMES,
  FPS,
  type Asset,
  type Draft,
  type Clip,
} from "../shared/contracts";
import { SequencePreview } from "./preview";
import { paint, sample } from "./afterglow";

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

export default function Page() {
  return (
    <AccountGate>
      {(user) => <Studio key={user.id} account={user} />}
    </AccountGate>
  );
}
function Studio({ account }: { account: Account }) {
  const [library, setLibrary] = useState<Library>({
    assets: [],
    jobs: [],
    storage: "disk",
  });
  const [online, setOnline] = useState<boolean>();
  const [edit, setEdit] = useState<Draft>(initial);
  const [undo, setUndo] = useState<{
    before: Draft;
    after: Draft;
    selected: number;
    frame: number;
  }>();
  const [selected, pick] = useState(0),
    [frame, setFrame] = useState(0),
    [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState<"media" | "exports">("media");
  const [error, warn] = useState(""),
    [drag, setDrag] = useState(false);
  const [transfer, send] = useState<{ label: string; percent: number }>();
  const [posting, post] = useState(false);
  const player = useRef<PlayerRef>(null),
    picker = useRef<HTMLInputElement>(null);
  const stop = useRef<AbortController | null>(null),
    pending = useRef<string[]>([]);
  const requestKey = useRef<{ value: string; id: string } | null>(null);
  const cacheKey = "editori.edit." + account.id;
  const hydrated = useRef<Library["storage"] | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const refreshSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    try {
      const value = await request<Library>("/library");
      if (sequence === refreshSequence.current) {
        // A service restart can switch catalogues. Restore the other draft
        // without applying this catalogue's pending imports to it.
        if (hydrated.current && value.storage !== hydrated.current) {
          window.location.reload();
          return;
        }
        setLibrary(value);
        setOnline(true);
      }
      return value;
    } catch {
      if (sequence === refreshSequence.current) setOnline(false);
    }
  }, []);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      const lib = await refresh();
      if (!live) return;
      const busy =
        lib &&
        [...lib.assets, ...lib.jobs].some((x) =>
          ["queued", "processing", "rendering"].includes(x.state),
        );
      timer = setTimeout(update, busy ? 900 : 3500);
    };
    void update();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [refresh]);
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
    if (!online) return;
    if (!hydrated.current) {
      hydrated.current = library.storage;
      try {
        const saved = account.draft;
        if (saved)
          setEdit({
            ...saved,
            clips: saved.clips.filter((c) =>
              assets.some((a) => a.id === c.asset && a.state === "ready"),
            ),
          });
        pending.current = JSON.parse(
          sessionStorage.getItem(cacheKey + ".pending") ??
            sessionStorage.getItem("cutroom.edit." + account.id + ".pending") ??
            "[]",
        );
      } catch {
        warn(
          "The last edit could not be restored. Your originals are still in Media.",
        );
      }
    }
    while (pending.current.length) {
      const a = assets.find((x) => x.id === pending.current[0]);
      if (a && a.state !== "ready" && a.state !== "failed") break;
      pending.current.shift();
      if (a?.state === "ready") add(a);
    }
    sessionStorage.setItem(
      cacheKey + ".pending",
      JSON.stringify(pending.current),
    );
  }, [online, assets, add, cacheKey, library.storage, account]);
  const saving = useRef(Promise.resolve());
  function saveDraft(value: Draft) {
    saving.current = saving.current
      .catch(() => {})
      .then(() => request<void>("/draft", value));
    return saving.current;
  }
  useEffect(() => {
    if (!hydrated.current) return;
    const timer = setTimeout(
      () => void saveDraft(edit).catch((e) => warn(readable(e))),
      300,
    );
    return () => clearTimeout(timer);
  }, [edit]);
  useEffect(() => () => stop.current?.abort(), []);
  async function signOut() {
    stop.current?.abort();
    if (hydrated.current) await saveDraft(edit).catch(() => {});
    await request("/auth/logout", {});
    window.dispatchEvent(new Event("editori-logout"));
  }
  const total = lengthOf(edit),
    clip = edit.clips[selected],
    active = assets.find((a) => a.id === clip?.asset);
  const start = edit.clips.slice(0, selected).reduce((s, c) => s + c.frames, 0);
  const at = Math.max(0, Math.min(frame, total - 1));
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
    if (pendingSeek.current !== null) {
      p.seekTo(Math.min(total - 1, pendingSeek.current));
      pendingSeek.current = null;
    } else if (p.getCurrentFrame() >= total) p.seekTo(total - 1);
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
  function replaceTimeline(next: Draft, index: number, position: number) {
    player.current?.pause();
    setEdit(next);
    pick(index);
    if (lengthOf(next) === total) seek(position);
    else pendingSeek.current = position;
  }
  function select(i: number) {
    pick(i);
    seek(edit.clips.slice(0, i).reduce((s, c) => s + c.frames, 0));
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
      if (!room) return;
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
    const next = Math.max(0, Math.min(i, clips.length - 1));
    setEdit({ ...edit, clips: clips.map(trimCaptions) });
    pick(next);
    const position = clips.slice(0, next).reduce((s, c) => s + c.frames, 0);
    if (action === "copy") pendingSeek.current = position;
    else seek(position);
  }
  const room = total < MAX_FRAMES && edit.clips.length < 20;
  const canSplit =
    !!clip && at > start && at < start + clip.frames && edit.clips.length < 20;
  const maxDuration =
    clip && source
      ? Math.min(
          MAX_FRAMES - total + clip.frames,
          source.kind === "image" ? MAX_FRAMES : source.frames - clip.start,
        )
      : 0;
  async function importFiles(list: File[]) {
    if (!list.length || stop.current) return;
    setTab("media");
    warn("");
    const controller = new AbortController();
    stop.current = controller;
    let current = assets;
    try {
      for (const file of list) {
        const id = await upload(
          file,
          current,
          controller.signal,
          (label, percent) =>
            send({ label: label + " · " + file.name, percent }),
        );
        pending.current.push(id);
        sessionStorage.setItem(
          cacheKey + ".pending",
          JSON.stringify(pending.current),
        );
        const lib = await refresh();
        if (lib) current = lib.assets;
      }
    } catch (e) {
      if (!controller.signal.aborted) warn(readable(e));
      controller.abort();
      void refresh();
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
  function choose() {
    picker.current?.click();
  }
  const sampleClick = () =>
    sample()
      .then((file) => importFiles([file]))
      .catch((e) => warn(readable(e)));
  async function submit() {
    if (!total || posting) return;
    post(true);
    warn("");
    let manifest = edit;
    if (edit.format === "png") {
      let position = at;
      for (const c of edit.clips) {
        if (position < c.frames) {
          const still =
            assets.find((a) => a.id === c.asset)?.meta?.kind === "image";
          manifest = {
            ...edit,
            clips: [
              trimCaptions({
                ...c,
                start: still ? 0 : c.start + position,
                frames: 1,
              }),
            ],
          };
          break;
        }
        position -= c.frames;
      }
    }
    const value = JSON.stringify(manifest);
    if (requestKey.current?.value !== value)
      requestKey.current = { value, id: crypto.randomUUID() };
    try {
      await request("/exports", { edit: manifest, id: requestKey.current.id });
      requestKey.current = null;
      setTab("exports");
      await refresh();
    } catch (e) {
      warn(readable(e));
    } finally {
      post(false);
    }
  }
  const allowance = library.usage;
  const quotaFull =
    allowance && allowance[edit.format] >= allowance.limits[edit.format];
  const importing = !!transfer;
  const busy = jobs.some((j) => ["rendering", "queued"].includes(j.state));
  return (
    <main
      className="studio"
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => {
        if (!(
          e.relatedTarget instanceof Node &&
          e.currentTarget.contains(e.relatedTarget)
        ))
          setDrag(false);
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
        <div className="brand">
          <svg width="30" height="28" viewBox="0 0 30 28" fill="currentColor">
            <path d="M0 5h10l5 9-5 9H0l5-9zM17 5h12l-5 9 5 9H17l-5-9z" />
          </svg>
          Editori
        </div>
        <div className="project">
          <span>/</span> Untitled project
        </div>
        <div className="status">
          <i className={online ? "live" : ""} />
          {online
            ? library.storage === "disk"
              ? "Local workspace"
              : "R2 storage"
            : online === false
              ? "Disconnected"
              : "Connecting"}
        </div>
        <AccountMenu
          account={account}
          usage={library.usage}
          signOut={signOut}
        />
        <button
          className="primary export"
          title={
            quotaFull
              ? "Monthly limit reached. Open Workspace and usage for details."
              : undefined
          }
          disabled={!total || posting || !online || quotaFull}
          onClick={submit}
        >
          {posting ? <LoaderCircle className="spin" /> : <ArrowUpRight />}
          {quotaFull ? "Limit reached" : "Export " + edit.format.toUpperCase()}
        </button>
      </header>
      {drag && (
        <div className="drop">
          <CloudUpload size={44} />
          Drop media to import
        </div>
      )}
      {(error || online === false) && (
        <div role="alert" className="notice">
          {online === false
            ? "Media service unavailable. Reconnecting…"
            : error}
          {error && (
            <button aria-label="Dismiss" onClick={() => warn("")}>
              <X />
            </button>
          )}
        </div>
      )}
      <aside className="bin">
        <nav>
          {(["media", "exports"] as const).map((t) => (
            <button
              key={t}
              className={tab === t ? "active" : ""}
              onClick={() => setTab(t)}
            >
              {t === "media" ? (
                <FolderOpen />
              ) : busy ? (
                <LoaderCircle className="spin" />
              ) : (
                <Download />
              )}
              {t === "media" ? "Media" : "Exports"}
            </button>
          ))}
        </nav>
        <div className="binContent">
          {tab === "media" ? (
            <>
              <button
                className="import"
                disabled={importing || !online}
                onClick={choose}
              >
                <Plus /> Import media
              </button>
              {transfer && (
                <div className="transfer">
                  <div className="row">
                    <span>{transfer.label}</span>
                    <button
                      aria-label="Pause upload"
                      onClick={() => stop.current?.abort()}
                    >
                      <Pause />
                    </button>
                  </div>
                  <progress value={transfer.percent} max="100" />
                </div>
              )}
              {!assets.length && !transfer && (
                <div className="emptyBin">
                  <Layers />
                  <h3>Media library</h3>
                  <p>
                    Drop photos and videos here to add them to your timeline.
                  </p>
                </div>
              )}
              {assets.map((a) => (
                <div className="asset" key={a.id}>
                  <div className="row">
                    <button
                      className="source"
                      title={a.name}
                      disabled={a.state !== "ready" || !room}
                      onClick={() => {
                        add(a);
                        pick(edit.clips.length);
                        pendingSeek.current = total;
                      }}
                    >
                      {a.state === "ready" ? (
                        <img src={thumbnail(a.id)} alt="" />
                      ) : (
                        <Film />
                      )}
                      <span>
                        {a.name}
                        <small>
                          {a.meta?.kind === "video"
                            ? seconds(a.meta.frames) + " s · "
                            : ""}
                          {size(a.bytes)}
                        </small>
                      </span>
                      {a.state === "ready" && room && <Plus />}
                    </button>
                    {!["queued", "processing"].includes(a.state) && (
                      <button
                        title="Delete source"
                        disabled={
                          edit.clips.some((c) => c.asset === a.id) || importing
                        }
                        onClick={() => {
                          if (
                            confirm("Delete " + a.name + " from your library?")
                          )
                            void action("/assets/" + a.id, "DELETE");
                        }}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                  {a.state === "uploading" && !transfer && (
                    <button className="resume" onClick={choose}>
                      Reselect file to resume
                    </button>
                  )}
                  {a.state === "failed" && <p className="warn">{a.error}</p>}
                  {["queued", "processing"].includes(a.state) && (
                    <small>
                      {a.state === "queued"
                        ? "Queued"
                        : "Preparing preview · " + a.progress + "%"}
                    </small>
                  )}
                </div>
              ))}
              {!room && (
                <p className="warn">
                  Timeline full. Shorten or remove a clip to add more.
                </p>
              )}
              <p className="formats">
                MP4, MOV · 500 MB
                <br />
                JPG, PNG, WebP · 25 MB
              </p>
            </>
          ) : (
            <>
              {!jobs.length && (
                <div className="emptyBin">
                  <Clapperboard />
                  <h3>No exports yet</h3>
                  <p>
                    Your completed videos and still frames will appear here.
                  </p>
                </div>
              )}
              {jobs.map((j) => (
                <div className="job" key={j.id}>
                  <div className="row">
                    <b>
                      {j.draft.format.toUpperCase()} ·{" "}
                      {dimensions(j.draft).width} × {dimensions(j.draft).height}
                    </b>
                    {["rendering", "queued"].includes(j.state) ? (
                      <button
                        title="Cancel export"
                        onClick={() =>
                          action("/exports/" + j.id + "/cancel", "POST")
                        }
                      >
                        <X />
                      </button>
                    ) : (
                      <button
                        title="Delete export"
                        onClick={() => {
                          if (confirm("Remove this export?"))
                            void action("/exports/" + j.id, "DELETE");
                        }}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                  <small>
                    {new Date(j.created).toLocaleTimeString()} ·{" "}
                    {j.state === "ready" ? size(j.bytes!) : j.state}
                  </small>
                  {j.error && <p className="warn">{j.error}</p>}
                  {j.state === "rendering" && (
                    <>
                      <progress value={j.progress} max="100" />
                      <small>{j.progress}%</small>
                    </>
                  )}
                  {j.state === "ready" && (
                    <a href={api + "/exports/" + j.id + "/download"}>
                      <Download />
                      Download
                    </a>
                  )}
                </div>
              ))}
            </>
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
            {canvas.width} × {canvas.height} &nbsp; / &nbsp; 30 fps
          </small>
          {undo?.after === edit &&
            undo.before.clips.every((c) =>
              assets.some((a) => a.id === c.asset && a.state === "ready"),
            ) && (
              <button
                title="Undo Gemini edit"
                aria-label="Undo Gemini edit"
                onClick={() => {
                  replaceTimeline(undo.before, undo.selected, undo.frame);
                  setUndo(undefined);
                }}
              >
                <Undo2 /> Undo
              </button>
            )}
          <PromptEditor
            edit={edit}
            assets={assets}
            selected={selected}
            frame={at}
            enabled={!!online && !!library.gemini}
            pause={() => player.current?.pause()}
            apply={(next) => {
              setUndo({ before: edit, after: next, selected, frame: at });
              replaceTimeline(next, 0, 0);
            }}
          />
        </div>
        <div className="stage">
          {total ? (
            <Player
              ref={player}
              component={SequencePreview}
              inputProps={inputProps}
              durationInFrames={total}
              fps={FPS}
              compositionWidth={canvas.width}
              compositionHeight={canvas.height}
              clickToPlay
              doubleClickToFullscreen
              style={{ width: "100%", height: "100%" }}
              errorFallback={() => (
                <p>Preview unavailable. Reopen the project to reconnect.</p>
              )}
            />
          ) : (
            <div className="intro">
              <canvas
                ref={(node) => {
                  if (node) paint(node);
                }}
                aria-hidden="true"
              />
              <div className="shade" />
              <div className="introCopy">
                <h1>Start your edit</h1>
                <p>Drop videos or photos here</p>
                <button
                  className="primary"
                  onClick={choose}
                  disabled={!online || importing}
                >
                  <Upload />
                  Import media
                </button>
                <button
                  className="demo"
                  disabled={!online || importing}
                  onClick={sampleClick}
                >
                  <Play />
                  Try sample
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="transport">
          <output>
            {time(at)} <span>/ {time(total)}</span>
          </output>
          <div>
            <button
              title="Go to start"
              disabled={!total}
              onClick={() => seek(0)}
            >
              <SkipBack />
            </button>
            <button
              className="play"
              title={playing ? "Pause" : "Play"}
              disabled={!total}
              onClick={() => player.current?.toggle()}
            >
              {playing ? <Pause /> : <Play />}
            </button>
          </div>
          <button
            title="Full screen"
            disabled={!total}
            onClick={() => player.current?.requestFullscreen()}
          >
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
                <i />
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
              <Film />
              Video
            </button>
            <button
              aria-pressed={edit.format === "png"}
              onClick={() => setEdit({ ...edit, format: "png" })}
            >
              <ImageIcon />
              Frame
            </button>
          </div>
          <p>
            {edit.format === "mp4"
              ? "MP4 · H.264 · 30 fps"
              : "PNG · Current frame"}
          </p>
          {clip && source && (
            <div className="clipSettings">
              <div className="row">
                <b>Clip {selected + 1}</b>
                {source.audio && (
                  <button
                    onClick={() => change({ mute: !clip.mute })}
                    title={clip.mute ? "Unmute" : "Mute"}
                  >
                    {clip.mute ? <VolumeX /> : <Volume2 />}
                  </button>
                )}
              </div>
              <small>
                {source.width} × {source.height} · {source.kind}
              </small>
              <CaptionList
                edit={edit}
                selected={selected}
                seek={seek}
                change={setEdit}
              />
              <h4>Framing</h4>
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
              {source.kind === "video" && (
                <label>
                  Start <output>{seconds(clip.start)} s</output>
                  <input
                    type="range"
                    min={0}
                    max={source.frames - 1}
                    value={clip.start}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      change({
                        start: n,
                        frames: Math.min(clip.frames, source.frames - n),
                      });
                      seek(start);
                    }}
                  />
                </label>
              )}
              <label>
                Duration <output>{seconds(clip.frames)} s</output>
                <input
                  type="range"
                  min={1}
                  max={maxDuration}
                  value={clip.frames}
                  onChange={(e) => change({ frames: Number(e.target.value) })}
                />
              </label>
            </div>
          )}
        </div>
      </aside>
      <section className="timeline">
        <div className="tools">
          <span>
            <Layers />
            Timeline
          </span>
          <button
            title="Split at playhead"
            disabled={!canSplit}
            onClick={() => trim("split")}
          >
            <Scissors />
          </button>
          <button
            title="Duplicate selected clip"
            disabled={!clip || !room}
            onClick={() => trim("copy")}
          >
            <Copy />
          </button>
          <button
            title="Move clip earlier"
            disabled={!selected}
            onClick={() => trim("left")}
          >
            <ChevronLeft />
          </button>
          <button
            title="Move clip later"
            disabled={selected >= edit.clips.length - 1}
            onClick={() => trim("right")}
          >
            <ChevronRight />
          </button>
          <button
            title="Remove clip"
            disabled={!clip}
            onClick={() => trim("delete")}
          >
            <Trash2 />
          </button>
          <small>
            <Clock3 /> {seconds(total)} / 60 s
          </small>
        </div>
        <div className="track">
          <div className="ruler">
            {Array.from({ length: 7 }, (_, i) => (
              <small key={i}>
                {Number(
                  ((i * (total || MAX_FRAMES)) / (6 * FPS)).toFixed(
                    total < 6 ? 3 : total < 30 ? 2 : 1,
                  ),
                )}
                s
              </small>
            ))}
          </div>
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
                onClick={() => select(i)}
                style={{
                  flex: c.frames + " 1 0%",
                  backgroundImage:
                    "linear-gradient(#1113,#1117),url(" +
                    thumbnail(c.asset) +
                    ")",
                }}
              >
                <b>
                  {i + 1} · {seconds(c.frames)}s
                </b>
              </button>
            ))}
            {!total && (
              <button
                className="emptyTrack"
                disabled={importing || !online}
                onClick={choose}
              >
                <Plus /> Add your first clip
              </button>
            )}
          </div>
          <i
            className="playhead"
            style={{ left: (100 * at) / Math.max(total - 1, 1) + "%" }}
          />
        </div>
      </section>
    </main>
  );
}
