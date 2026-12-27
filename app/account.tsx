"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { RedirectToSignIn, useAuth, useClerk } from "@clerk/nextjs";
import { clerkPublishableKey } from "./clerk-config";
import { ArrowUpRight, LogOut, UserRound, X } from "lucide-react";
import { paint } from "./afterglow";
import {
  request,
  readable,
  bindWorkspace,
  type Account,
  type Usage,
} from "./client";

type GateProps = { children: (account: Account) => React.ReactNode };

export function AccountGate(props: GateProps) {
  return clerkPublishableKey ? (
    <ClerkGate {...props} />
  ) : (
    <LegacyGate {...props} />
  );
}

function ClerkGate({ children }: GateProps) {
  const { isLoaded, isSignedIn, sessionId } = useAuth();
  if (!isLoaded)
    return <main className="accountLoading">Opening Editori…</main>;
  if (!isSignedIn) return <RedirectToSignIn />;
  return <ClerkWorkspace key={sessionId}>{children}</ClerkWorkspace>;
}

function ClerkWorkspace({ children }: GateProps) {
  const [account, setAccount] = useState<Account>();
  const [error, setError] = useState("");
  const { signOut } = useClerk();
  useEffect(() => {
    const controller = new AbortController();
    bindWorkspace();
    request<Account>("/auth/session", undefined, "GET", controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        bindWorkspace(value.id);
        setAccount(value);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(readable(error));
      });
    return () => {
      controller.abort();
      bindWorkspace();
    };
  }, []);
  if (account) return children(account);
  return (
    <main className="accountLoading">
      {error ? (
        <div>
          <p role="alert">{error}</p>
          <button onClick={() => window.location.reload()}>Try again</button>
          <button onClick={() => void signOut({ redirectUrl: "/sign-in" })}>
            Sign out
          </button>
        </div>
      ) : (
        "Opening Editori…"
      )}
    </main>
  );
}

function LegacyGate({ children }: GateProps) {
  const [user, setUser] = useState<Account | null>();
  const [error, setError] = useState("");
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState<"local" | "supabase">();
  const [notice, setNotice] = useState("");
  const preview = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    function logout() {
      bindWorkspace();
      setUser(null);
    }
    window.addEventListener("editori-logout", logout);
    request<{ provider: "local" | "supabase" }>("/auth/config")
      .then((config) => {
        if (live) setProvider(config.provider);
      })
      .catch(() => {
        if (live) setError("Media service unavailable. Reload to retry.");
      });
    request<Account>("/auth/session")
      .then((a) => {
        if (live) {
          bindWorkspace(a.id);
          setUser(a);
        }
      })
      .catch((e) => {
        if (live) {
          logout();
          if (readable(e) !== "Sign in to your workspace.")
            setError(
              "Media service unavailable. Check the connection and try again.",
            );
        }
      });
    return () => {
      live = false;
      window.removeEventListener("editori-logout", logout);
    };
  }, []);
  useEffect(() => {
    if (preview.current) paint(preview.current);
  }, [user]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ confirmationRequired?: boolean }>(
        signup ? "/auth/register" : "/auth/login",
        {
          name: form.get("name"),
          password: form.get("password"),
        },
      );
      if (result.confirmationRequired) {
        setSignup(false);
        setNotice("Check your email for a confirmation link, then sign in.");
        return;
      }
      const a = await request<Account>("/auth/session");
      bindWorkspace(a.id);
      setUser(a);
    } catch (e) {
      setError(readable(e));
    } finally {
      setBusy(false);
    }
  }
  if (user) return children(user);
  if (user === undefined)
    return <main className="accountLoading">Opening Editori…</main>;
  const emailMode = provider === "supabase";
  return (
    <main className="entrance">
      <section className="entryForm">
        <div className="brand">
          <svg width="30" height="28" viewBox="0 0 30 28" fill="currentColor">
            <path d="M0 5h10l5 9-5 9H0l5-9zM17 5h12l-5 9 5 9H17l-5-9z" />
          </svg>
          Editori
        </div>
        <form onSubmit={submit}>
          <h1>{signup ? "Create your workspace" : "Welcome back"}</h1>
          <p>
            {signup
              ? emailMode
                ? "Create an account with your email address."
                : "Choose a username and password for this installation."
              : "Sign in to open your media, timeline and exports."}
          </p>
          <label>
            {emailMode ? "Email address" : "Username"}
            <input
              name="name"
              type={emailMode ? "email" : "text"}
              required
              autoCapitalize="none"
              autoComplete="username"
              minLength={3}
              maxLength={emailMode ? 254 : 32}
              placeholder={emailMode ? "you@example.com" : "Your username"}
            />
          </label>
          <label>
            Password
            <input
              name="password"
              required
              type="password"
              autoComplete={signup ? "new-password" : "current-password"}
              minLength={12}
              maxLength={emailMode ? 72 : 256}
              placeholder={signup ? "At least 12 characters" : "Your password"}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          <button className="primary" disabled={busy || !provider}>
            {busy ? "Please wait…" : signup ? "Create account" : "Sign in"}
            <ArrowUpRight />
          </button>
          <div className="switch">
            {signup ? "Already registered?" : "New to Editori?"}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSignup(!signup);
                setError("");
                setNotice("");
              }}
            >
              {signup ? "Sign in" : "Create account"}
            </button>
          </div>
        </form>
        <small>Private workspace</small>
      </section>
      <figure>
        <canvas ref={preview} aria-label="Afterglow, Editori sample artwork" />
        <figcaption>
          AFTERGLOW <span>1920 × 1080</span>
        </figcaption>
      </figure>
    </main>
  );
}
type AccountMenuProps = {
  account: Account;
  usage?: Usage;
  signOut: () => Promise<void>;
};

export function AccountMenu(props: AccountMenuProps) {
  return clerkPublishableKey ? (
    <ClerkAccountMenu {...props} />
  ) : (
    <WorkspaceMenu {...props} />
  );
}

function ClerkAccountMenu(props: AccountMenuProps) {
  const { signOut } = useClerk();
  return (
    <WorkspaceMenu
      {...props}
      signOut={() => signOut({ redirectUrl: "/sign-in" })}
    />
  );
}

function WorkspaceMenu({ account, usage, signOut }: AccountMenuProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        className="accountButton"
        title="Workspace and usage"
        aria-label="Workspace and usage"
        onClick={() => ref.current?.showModal()}
      >
        <UserRound />
        <span>{account.name}</span>
      </button>
      <dialog className="accountBox" ref={ref} aria-label="Workspace and usage">
        <div className="row">
          <h3>{account.name}</h3>
          <button onClick={() => ref.current?.close()} aria-label="Close">
            <X />
          </button>
        </div>
        {usage && (
          <>
            <p>Monthly exports · {usage.period} UTC</p>
            {(["mp4", "png", "bytes"] as const).map((k) => (
              <div key={k} className="meter">
                <div className="row">
                  <span>
                    {
                      {
                        mp4: "Videos",
                        png: "PNG frames",
                        bytes: "Original media",
                      }[k]
                    }
                  </span>
                  <small>
                    {k === "bytes"
                      ? (usage.bytes / 1e6).toFixed(2) +
                        " / " +
                        usage.limits.bytes / 1e6 +
                        " MB"
                      : usage[k] + " / " + usage.limits[k]}
                  </small>
                </div>
                <progress max={usage.limits[k]} value={usage[k]} />
              </div>
            ))}
            <p>
              Exports reset on the first of each month.{" "}
              {usage.held > 0
                ? usage.held + " reserved for jobs in progress. "
                : ""}
              Remove unused originals to free storage.
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button
          disabled={busy}
          className="logout"
          onClick={async () => {
            setBusy(true);
            try {
              await signOut();
            } catch (e) {
              setError(readable(e));
              setBusy(false);
            }
          }}
        >
          <LogOut />
          Sign out
        </button>
      </dialog>
    </>
  );
}
