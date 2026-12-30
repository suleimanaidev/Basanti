import "server-only";
import { cookies } from "next/headers";
import { timingSafeEqual } from "crypto";
import {
  SESSION_COOKIE,
  MAX_AGE_SECONDS,
  signSessionToken,
  verifySessionToken,
} from "@/lib/session-token";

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

export function verifySession(token: string | undefined | null): boolean {
  return verifySessionToken(token);
}

/** Mint a session cookie. Call only after the password has been verified. */
export async function createSession(): Promise<void> {
  const token = signSessionToken();
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

export { SESSION_COOKIE };

/** Constant-time string comparison, used for password checks. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return timingSafeEqual(ab, bb);
}
