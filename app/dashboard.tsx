"use client";

import { useEffect, useState } from "react";
import {
  ArrowRight,
  Clapperboard,
  FolderOpen,
  Home,
  Image as ImageIcon,
  Plus,
} from "lucide-react";
import { AccountGate, AccountMenu } from "./account";
import { api, request, readable, type Account, type Library } from "./client";
import { EditComposer } from "./edit-composer";
import { StudioBrand } from "./studio-brand";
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
    <div className="dashboard dashboardStudio">
      <aside className="workspaceRail">
        <StudioBrand />
        <nav aria-label="Workspace">
          <a href="/workspace" aria-current="page">
            <Home /> Workspace
          </a>
          <a href="#saved-projects">
            <FolderOpen /> Saved projects
          </a>
          <a href="/start?mode=video">
            <Clapperboard /> New video
          </a>
          <a href="/start?mode=photo">
            <ImageIcon /> New photo
          </a>
        </nav>
      </aside>
      <header className="dashHeader">
        <span>Workspace</span>
        <AccountMenu
          account={account}
          usage={library?.usage}
          signOut={signOut}
        />
      </header>
      <main className="dashBody">
        <section className="dashboardIntro">
          <h1>What do you want to edit?</h1>
        </section>
        <EditComposer />
        {!account.onboardingComplete && <OnboardingQuestion />}
        {error && <p role="alert">{error}</p>}
        <div className="projectHead" id="saved-projects">
          <h2>Saved projects</h2>
          <a href="/start?mode=video">
            <Plus /> New project
          </a>
        </div>
        {!projects && !error && <p>Loading projects…</p>}
        {projects && !projects.length && (
          <div className="emptyBin">
            <Plus />
            <h3>No projects yet</h3>
            <p>Start a video or photo edit to save your work here.</p>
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
              <div className="projectThumb">
                {project.thumbnail ? (
                  <img
                    src={api + "/assets/" + project.thumbnail + "/thumbnail"}
                    alt=""
                  />
                ) : project.mode === "photo" ? (
                  <ImageIcon />
                ) : (
                  <Clapperboard />
                )}
              </div>
              <div className="projectMeta">
                <div>
                  <b>{project.name}</b>
                  <small>
                    {project.mode === "photo" ? "Photo" : "Video"} ·{" "}
                    {new Date(project.updated).toLocaleDateString()}
                  </small>
                </div>
                <ArrowRight />
              </div>
            </a>
          ))}
        </div>
      </main>
    </div>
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
