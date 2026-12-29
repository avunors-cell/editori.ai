import {
  PART,
  intent,
  type AIProvider,
  type Asset,
  type Job,
  type Part,
} from "../shared/contracts";
import { apiOrigin } from "./origin";
import { clerkPublishableKey } from "./clerk-config";

const port =
  typeof window === "undefined"
    ? (process.env.EDITORI_PORT ?? process.env.CUTROOM_PORT ?? "4319")
    : "4319";
const host =
  typeof window !== "undefined" && window.location.hostname === "localhost"
    ? "localhost"
    : "127.0.0.1";
export const api = clerkPublishableKey
  ? "/v1"
  : apiOrigin
    ? new URL("/v1", apiOrigin).href
    : "http://" + host + ":" + port + "/v1";
export type Account = {
  id: string;
  name: string;
  draft?: import("../shared/contracts").Draft | null;
  googleConsent?: boolean;
  aiProvider?: AIProvider;
  mediaConsent?: boolean;
  onboardingComplete?: boolean;
};
export type Usage = {
  bytes: number;
  mp4: number;
  png: number;
  held: number;
  period: string;
  limits: {
    bytes: number;
    mp4: number;
    png: number;
    active: number;
    uploads: number;
  };
};
let workspace: string | undefined;
export function bindWorkspace(id?: string) {
  workspace = id;
}
export type Library = {
  ai?: { provider: AIProvider; available: boolean; reason?: string };
  gemini?: boolean;
  imageEdit?: { available: boolean; model: string; reason?: string };
  workspace?: Account;
  usage?: Usage;
  assets: Asset[];
  jobs: Job[];
  storage: "disk" | "r2";
};
export function readable(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong.";
}
export async function request<T = unknown>(
  route: string,
  data?: unknown,
  method?: string,
  signal?: AbortSignal,
): Promise<T> {
  const expectedWorkspace = workspace;
  const r = await fetch(api + route, {
    method: method ?? (data ? "POST" : "GET"),
    credentials: "include",
    cache: "no-store",
    signal,
    headers: {
      ...(workspace ? { "X-Workspace": workspace } : {}),
      ...(data ? { "Content-Type": "application/json", "X-Editori": "1" } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (
    r.status === 401 &&
    workspace &&
    workspace === expectedWorkspace &&
    typeof window !== "undefined"
  )
    window.dispatchEvent(new Event("editori-logout"));
  if (!r.ok)
    throw new Error(
      (await r.json().catch(() => null))?.error || "Media request failed.",
    );
  // Commands without a response body have no properties to decode.
  return r.status === 204 ? (undefined as T) : await r.json();
}
async function checksum(blob: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
export async function upload(
  file: File,
  existing: Asset[],
  signal: AbortSignal,
  progress: (name: string, n: number) => void,
) {
  const meta = {
    id: crypto.randomUUID(),
    name: file.name,
    bytes: file.size,
    fingerprint: "0".repeat(64),
  };
  const ok = intent.safeParse(meta);
  if (!ok.success) throw new Error(ok.error.issues[0].message);
  const chunks: Blob[] = [],
    digests: string[] = [];
  progress("Checking", 0);
  for (let at = 0; at < file.size; at += PART) {
    signal.throwIfAborted();
    const chunk = file.slice(at, at + PART);
    chunks.push(chunk);
    digests.push(await checksum(chunk));
    progress("Checking", Math.round(((at + chunk.size) * 100) / file.size));
  }
  meta.fingerprint = await checksum(new Blob([digests.join("")]));
  const previous = existing.find(
    (a) => a.fingerprint === meta.fingerprint && a.state !== "failed",
  );
  if (previous && previous.state !== "uploading") return previous.id;
  if (previous) meta.id = previous.id;
  const { id, parts, done } = await request<{
    id: string;
    parts: Part[];
    done: boolean;
  }>("/uploads", meta, undefined, signal);
  if (!done) {
    let cursor = 0,
      sent = 0;
    const lane = async () => {
      while (cursor < chunks.length) {
        signal.throwIfAborted();
        const i = cursor++,
          blob = chunks[i];
        const route = "/uploads/" + id + "/parts/" + (i + 1);
        if (
          !parts.some(
            (p) =>
              p.number === i + 1 &&
              p.bytes === blob.size &&
              (p.sha256 === undefined || p.sha256 === digests[i]),
          )
        ) {
          for (let attempt = 0; ; attempt++) {
            try {
              const { url } = await request<{ url: string | null }>(
                route,
                {},
                undefined,
                signal,
              );
              const response = await fetch(url || api + route, {
                credentials: url ? "omit" : "include",
                method: "PUT",
                body: blob,
                signal,
                headers: url ? {} : { "X-Part-Digest": digests[i] },
              });
              if (!response.ok)
                throw Error(
                  "Upload interrupted. Choose this file again to resume.",
                );
              if (url) {
                const etag = response.headers.get("etag");
                if (!etag)
                  throw Error("R2 did not return an ETag. Check bucket CORS.");
                await request(
                  route + "/ack",
                  { etag, sha256: digests[i] },
                  undefined,
                  signal,
                );
              }
              break;
            } catch (e) {
              if (attempt === 2 || signal.aborted) throw e;
              await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
            }
          }
        }
        sent += blob.size;
        progress("Uploading", Math.round((100 * sent) / file.size));
      }
    };
    await Promise.all([lane(), lane(), lane()]);
  }
  progress("Preparing", 100);
  await request("/uploads/" + id + "/complete", {}, undefined, signal);
  return id;
}
