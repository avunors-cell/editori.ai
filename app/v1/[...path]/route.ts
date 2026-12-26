import type { NextRequest } from "next/server";
import { apiOrigin as origin } from "../../origin";

export const runtime = "nodejs";

async function forward(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const upstream =
    process.env.EDITORI_MEDIA_UPSTREAM ?? process.env.CUTROOM_MEDIA_UPSTREAM;
  const token =
    process.env.EDITORI_PROXY_TOKEN ?? process.env.CUTROOM_PROXY_TOKEN;
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  const fail = (status: number, error: string) =>
    Response.json({ error }, { status, headers });
  if (!origin || !upstream || !token || token.length < 32)
    return fail(503, "The staging media service is not configured.");
  if (
    (request.headers.has("Origin") &&
      request.headers.get("Origin") !== origin) ||
    (["POST", "DELETE"].includes(request.method) &&
      request.headers.get("Origin") !== origin)
  )
    return fail(403, "Invalid editor origin.");

  const { path } = await params;
  if (!path.every((segment) => /^[a-zA-Z0-9_-]+$/.test(segment)))
    return fail(404, "Unknown media route.");
  const url = new URL(upstream);
  if (url.protocol !== "https:" || url.origin !== upstream)
    return fail(503, "Invalid media service origin.");
  url.pathname = "/v1/" + path.join("/");
  const outbound = new Headers({ "X-Editori-Proxy": token });
  for (const name of [
    "Origin",
    "Content-Type",
    "Range",
    "X-Editori",
    "X-Cutroom",
    "X-Workspace",
    "Sec-Fetch-Site",
  ]) {
    const value = request.headers.get(name);
    if (value) outbound.set(name, value);
  }
  const session =
    request.cookies.get("editori_sid") ?? request.cookies.get("cutroom_sid");
  if (session && /^[a-f0-9]{64}$/.test(session.value))
    outbound.set("Cookie", session.name + "=" + session.value);

  try {
    const body =
      request.method === "POST" ? await request.arrayBuffer() : undefined;
    if (body && body.byteLength > 65536)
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

export { forward as GET, forward as HEAD, forward as POST, forward as DELETE };
