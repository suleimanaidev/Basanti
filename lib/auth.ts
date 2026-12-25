import "server-only";
import { cookies } from "next/headers";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Stateless session management for Basanti.
 *
 * No external auth library or database is required: the app uses a single
 * shared APP_PASSWORD (owner/admin gate). On a correct password we mint a
 * signed, HttpOnly cookie that proves the session is valid. The cookie value
 * is `base64url(payload).base64url(hmac)` so it cannot be tampered with.
 *
 * The signing secret is SESSION_SECRET if provided, otherwise derived from
 * APP_PASSWORD so the app still works with the existing .env.local. Set
 * SESSION_SECRET explicitly for production.
 */

const COOKIE_NAME = "basanti_session";
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

type SessionPayload = { iat: number; exp: number };

function b64url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input) : input;
  return buf.toString("base64url");
}

function secretKey(): string {
  const explicit = process.env.SESSION_SECRET;
  if (explicit && explicit.length >= 16) return explicit;
  // Fallback: derive a stable key from APP_PASSWORD so existing setups keep
  // working without an extra env var. A dedicated SESSION_SECRET is preferred.
  const pw = process.env.APP_PASSWORD || "basanti-dev-fallback";
  return createHmac("sha256", "basanti-session-salt").update(pw).digest("hex");
}

function sign(payload: SessionPayload): string {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secretKey()).update(body).digest();
  return `${body}.${b64url(sig)}`;
}

export function verifySession(token: string | undefined | null): boolean {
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
  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  return typeof payload.exp === "number" && payload.exp > Date.now();
}

/** Mint a session cookie. Call only after the password has been verified. */
export async function createSession(): Promise<void> {
  const now = Date.now();
  const payload: SessionPayload = { iat: now, exp: now + MAX_AGE_SECONDS * 1000 };
  const token = sign(payload);
  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE_NAME);
}

export const SESSION_COOKIE = COOKIE_NAME;

/** Constant-time string comparison, used for password checks. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return timingSafeEqual(ab, bb);
}
