"use client";

import { useEffect, useState } from "react";
import { Clapperboard, Image as ImageIcon, Plus } from "lucide-react";
import { AccountGate, AccountMenu } from "./account";
import { api, request, readable, type Account, type Library } from "./client";
import { onboardingOptions, type ProjectSummary } from "../shared/contracts";

export default function DashboardPage() {
  return (
    <AccountGate>{(account) => <Dashboard account={account} />}</AccountGate>
  );
}

function Dashboard({ account }: { account: Account }) {
  const [projects, setProjects] = useState<ProjectSummary[]>();
  const [library, setLibrary] = useState<Library>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    Promise.all([
      request<{ projects: ProjectSummary[] }>("/projects"),
      request<Library>("/library"),
    ])
      .then(([list, lib]) => {
        if (!live) return;
        setProjects(list.projects);
        setLibrary(lib);
      })
      .catch((e) => live && setError(readable(e)));
    return () => {
      live = false;
    };
  }, []);
  async function signOut() {
    await request("/auth/logout", {});
    window.dispatchEvent(new Event("editori-logout"));
  }
  return (
    <main className="dashboard">
      <header>
        <div className="brand">
          <svg width="30" height="28" viewBox="0 0 30 28" fill="currentColor">
            <path d="M0 5h10l5 9-5 9H0l5-9zM17 5h12l-5 9 5 9H17l-5-9z" />
          </svg>
          Editori
        </div>
        <div className="project">
          <span>/</span> Projects
        </div>
        <AccountMenu
          account={account}
          usage={library?.usage}
          signOut={signOut}
        />
      </header>
      <section className="dashBody">
        {!account.onboardingComplete && <OnboardingQuestion />}
        <h1>What do you want to edit?</h1>
        <p>
          Choose a workspace, then upload media and describe the first edit.
        </p>
        <div className="modeCards">
          <a className="modeCard" href="/start?mode=video">
            <Clapperboard />
            <b>Edit video</b>
            <span>
              Cut, caption and reframe a timeline with the AI beside it.
            </span>
          </a>
          <a className="modeCard" href="/start?mode=photo">
            <ImageIcon />
            <b>Edit photo</b>
            <span>
              Crop, resize and retouch a still, then compare before applying.
            </span>
          </a>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="projectHead">
          <h2>Saved projects</h2>
        </div>
        {!projects && !error && <p>Loading projects…</p>}
        {projects && !projects.length && (
          <div className="emptyBin">
            <Plus />
            <h3>No projects yet</h3>
            <p>
              Start with Edit video or Edit photo. Each project keeps its own
              media, edit and chat.
            </p>
          </div>
        )}
        <div className="projectGrid">
          {projects?.map((project) => (
            <a
              key={project.id}
              className="projectCard"
              href={
                (project.mode === "photo" ? "/photo/" : "/video/") + project.id
              }
            >
              {project.thumbnail ? (
                <img
                  src={api + "/assets/" + project.thumbnail + "/thumbnail"}
                  alt=""
                />
              ) : null}
              <b>{project.name}</b>
              <small>
                {project.mode === "photo" ? "Photo" : "Video"} ·{" "}
                {new Date(project.updated).toLocaleString()}
              </small>
            </a>
          ))}
        </div>
      </section>
    </main>
  );
}

function OnboardingQuestion() {
  const [complete, setComplete] = useState(false);
  const [answer, setAnswer] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(value: string) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await request("/auth/onboarding", { answer: value });
      setComplete(true);
    } catch (error) {
      setError(readable(error));
    } finally {
      setSaving(false);
    }
  }

  if (complete) return null;
  return (
    <form
      className="onboardingQuestion"
      onSubmit={(e) => {
        e.preventDefault();
        if (answer) void save(answer);
      }}
    >
      <label htmlFor="onboarding-use">What do you usually create?</label>
      <p>Optional. Your answer helps us understand how you use Editori.</p>
      <select
        id="onboarding-use"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        disabled={saving}
      >
        <option value="">Choose one</option>
        {onboardingOptions.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <div className="onboardingActions">
        <button type="submit" className="accent" disabled={!answer || saving}>
          Save answer
        </button>
        <button
          type="button"
          onClick={() => void save("skipped")}
          disabled={saving}
        >
          Skip
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
