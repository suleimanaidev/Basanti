import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stateless session token helpers shared by Next routes/proxy and the standalone
 * Voice Agent relay. No `server-only` / `next/*` imports so plain Node can use it.
 */
export const SESSION_COOKIE = "basanti_session";
export const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

type SessionPayload = { iat: number; exp: number };

function b64url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input) : input;
  return buf.toString("base64url");
}

function secretKey(): string {
  const explicit = process.env.SESSION_SECRET;
  if (explicit && explicit.length >= 16) return explicit;
  const pw = process.env.APP_PASSWORD || "basanti-dev-fallback";
  return createHmac("sha256", "basanti-session-salt").update(pw).digest("hex");
}

export function signSessionToken(payload: SessionPayload = { iat: Date.now(), exp: Date.now() + MAX_AGE_SECONDS * 1000 }): string {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secretKey()).update(body).digest();
  return `${body}.${b64url(sig)}`;
}

export function verifySessionToken(token: string | undefined | null): boolean {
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

/** Read a cookie value from a raw Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}
