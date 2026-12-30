import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/session-token";

/**
 * Protects the app and its API routes behind a valid session cookie.
 *
 * - /app (and anything under it) requires a session; otherwise redirect to /login.
 * - /api/chat, /api/speak, /api/task, /api/tools, /api/youtube, /api/google
 *   require a session; otherwise 401.
 * - /api/auth is always public (login/logout/status).
 * - / (landing) is public; /login redirects already-authed users to /app.
 *
 * This is an optimistic check (the cookie signature is verified). Proxy runs on
 * the Node.js runtime by default, so node:crypto is available.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const authed = verifySessionToken(token);

  const isAuthApi = pathname.startsWith("/api/auth");
  const isStatic =
    pathname.startsWith("/_next") ||
    pathname.includes("/favicon") ||
    pathname.startsWith("/public") ||
    /\.[a-zA-Z0-9]+$/.test(pathname);

  if (isAuthApi || isStatic) return NextResponse.next();

  // Authenticated users browsing the login page go straight to the app.
  if (pathname === "/login" && authed) {
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    return NextResponse.redirect(url);
  }

  // Landing page and login page are public.
  if (pathname === "/" || pathname === "/login") return NextResponse.next();

  const isProtectedApi =
    pathname.startsWith("/api/chat") ||
    pathname.startsWith("/api/speak") ||
    pathname.startsWith("/api/task") ||
    pathname.startsWith("/api/tools") ||
    pathname.startsWith("/api/youtube") ||
    pathname.startsWith("/api/google") ||
    pathname.startsWith("/api/web-search") ||
    pathname.startsWith("/api/ack") ||
    pathname.startsWith("/api/results") ||
    pathname.startsWith("/api/browser");

  if (!authed) {
    if (isProtectedApi) {
      return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|public).*)"],
};
