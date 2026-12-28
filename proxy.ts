import { clerkMiddleware } from "@clerk/nextjs/server";
import {
  NextResponse,
  type NextFetchEvent,
  type NextRequest,
} from "next/server";
import { clerkPublishableKey } from "./app/clerk-config";

const clerk = clerkPublishableKey ? clerkMiddleware() : null;

export default async function proxy(
  request: NextRequest,
  event: NextFetchEvent,
) {
  if (!clerk) return NextResponse.next();
  const response = await clerk(request, event);
  if (!response) return NextResponse.next();
  const rewrite = response.headers.get("x-middleware-rewrite");
  if (
    rewrite &&
    /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.get("host") ?? "")
  ) {
    const target = new URL(rewrite, request.url);
    // Clerk writes an internal rewrite to the current URL to pass auth
    // headers. Keep those headers and continue on the current loopback host.
    if (
      ["localhost", "127.0.0.1"].includes(target.hostname) &&
      target.protocol === request.nextUrl.protocol &&
      target.port === request.nextUrl.port &&
      target.pathname === request.nextUrl.pathname &&
      target.search === request.nextUrl.search
    ) {
      response.headers.delete("x-middleware-rewrite");
      response.headers.set("x-middleware-next", "1");
    }
  }
  return response;
}

export const config = {
  matcher: [
    "/",
    "/workspace",
    "/start",
    "/video/:path*",
    "/photo/:path*",
    "/sign-in/:path*",
    "/sign-up/:path*",
    "/v1/:path*",
    "/__clerk/:path*",
  ],
};
