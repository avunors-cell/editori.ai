import { auth } from "@clerk/nextjs/server";
import type { NextRequest } from "next/server";
import { clerkPublishableKey } from "../../clerk-config";
import { apiOrigin } from "../../origin";
import { PART } from "../../../shared/contracts";

export const runtime = "nodejs";

async function forward(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const local = Boolean(
    clerkPublishableKey && !apiOrigin && process.env.VERCEL !== "1",
  );
  const port = process.env.EDITORI_PORT ?? process.env.CUTROOM_PORT ?? "4319";
  const host = request.headers.get("host") ?? "";
  const localOrigin = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
    ? request.nextUrl.protocol + "//" + host
    : undefined;
  const origin = local ? localOrigin : apiOrigin;
  const upstream = local
    ? "http://127.0.0.1:" + port
    : (process.env.EDITORI_MEDIA_UPSTREAM ??
      process.env.CUTROOM_MEDIA_UPSTREAM);
  const token =
    process.env.EDITORI_PROXY_TOKEN ?? process.env.CUTROOM_PROXY_TOKEN;
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  const fail = (status: number, error: string) =>
    Response.json({ error }, { status, headers });
  if (!origin || !upstream || (!local && (!token || token.length < 32)))
    return fail(503, "The staging media service is not configured.");
  if (
    (request.headers.has("Origin") &&
      request.headers.get("Origin") !== origin) ||
    (["POST", "PUT", "DELETE"].includes(request.method) &&
      request.headers.get("Origin") !== origin)
  )
    return fail(403, "Invalid editor origin.");

  const { path } = await params;
  if (!path.every((segment) => /^[a-zA-Z0-9_-]+$/.test(segment)))
    return fail(404, "Unknown media route.");
  const url = new URL(upstream);
  if ((!local && url.protocol !== "https:") || url.origin !== upstream)
    return fail(503, "Invalid media service origin.");
  url.pathname = "/v1/" + path.join("/");
  const outbound = new Headers();
  if (!local && token) outbound.set("X-Editori-Proxy", token);
  for (const name of [
    "Origin",
    "Content-Type",
    "X-Part-Digest",
    "Range",
    "X-Editori",
    "X-Cutroom",
    "X-Workspace",
    "Sec-Fetch-Site",
  ]) {
    const value = request.headers.get(name);
    if (value) outbound.set(name, value);
  }
  if (clerkPublishableKey && path.join("/") !== "auth/config") {
    const { userId, getToken } = await auth();
    const sessionToken = userId ? await getToken() : null;
    if (!sessionToken) return fail(401, "Sign in to your workspace.");
    outbound.set("Authorization", "Bearer " + sessionToken);
  } else if (!clerkPublishableKey) {
    const session =
      request.cookies.get("editori_sid") ?? request.cookies.get("cutroom_sid");
    if (session && /^[a-f0-9]{64}$/.test(session.value))
      outbound.set("Cookie", session.name + "=" + session.value);
  }

  try {
    if (
      request.method === "PUT" &&
      (!local ||
        path[0] !== "uploads" ||
        path[2] !== "parts" ||
        path.length !== 4)
    )
      return fail(
        405,
        "Upload video and photo data through a signed upload URL.",
      );
    const limit = request.method === "PUT" ? PART : 65536;
    if (Number(request.headers.get("Content-Length") ?? 0) > limit)
      return fail(413, "Media command is too large.");
    const body =
      request.method === "POST" || request.method === "PUT"
        ? await request.arrayBuffer()
        : undefined;
    if (body && body.byteLength > limit)
      return fail(413, "Media command is too large.");
    const response = await fetch(url, {
      method: request.method,
      headers: outbound,
      body,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([
        request.signal,
        AbortSignal.timeout(
          ["ai/edit", "ai/photo"].includes(path.join("/")) ||
            (path[0] === "projects" && path[2] === "start")
            ? 90_000
            : 25_000,
        ),
      ]),
    });
    for (const name of [
      "Content-Type",
      "X-Content-Type-Options",
      "Content-Disposition",
      "Content-Range",
      "Accept-Ranges",
      "Location",
    ]) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    for (const cookie of response.headers.getSetCookie())
      headers.append("Set-Cookie", cookie);
    return new Response(request.method === "HEAD" ? null : response.body, {
      status: response.status,
      headers,
    });
  } catch {
    return fail(502, "The staging media service is unreachable.");
  }
}

export {
  forward as GET,
  forward as HEAD,
  forward as POST,
  forward as PUT,
  forward as DELETE,
};
