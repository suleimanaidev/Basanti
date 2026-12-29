import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Protects the app and its API routes behind a valid session cookie.
 *
 * - /app (and anything under it) requires a session; otherwise redirect to /login.
 * - /api/chat, /api/listen, /api/speak, /api/task require a session; otherwise 401.
 * - /api/auth is always public (login/logout/status).
 * - / (landing) is public; /login redirects already-authed users to /app.
 *
 * This is an optimistic check (the cookie signature is verified). Proxy runs on
 * the Node.js runtime by default, so node:crypto is available.
 */
const COOKIE_NAME = "basanti_session";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const token = request.cookies.get(COOKIE_NAME)?.value;
  const authed = isAuthed(token);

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
    pathname.startsWith("/api/listen") ||
    pathname.startsWith("/api/warm") ||
    pathname.startsWith("/api/task") ||
    pathname.startsWith("/api/tools") ||
    pathname.startsWith("/api/youtube") ||
    pathname.startsWith("/api/google") ||
    pathname.startsWith("/api/deepgram");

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

function secretKey(): string {
  const explicit = process.env.SESSION_SECRET;
  if (explicit && explicit.length >= 16) return explicit;
  const pw = process.env.APP_PASSWORD || "basanti-dev-fallback";
  return createHmac("sha256", "basanti-session-salt").update(pw).digest("hex");
}

function isAuthed(token: string | undefined): boolean {
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return false;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secretKey()).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return false;
  }
  if (given.length !== expected.length) return false;
  if (!timingSafeEqual(given, expected)) return false;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return typeof payload.exp === "number" && payload.exp > Date.now();
  } catch {
    return false;
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|public).*)"],
};
