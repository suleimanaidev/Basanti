/**
 * Google (Calendar / Gmail / Drive) server-side helpers.
 *
 * - OAuth tokens are stored AES-256-GCM encrypted in .data/google-tokens.json
 *   (the folder is gitignored). The refresh token never leaves the server.
 * - Read-only operations run immediately.
 * - WRITE operations (create/edit/delete event, send email) are only PREPARED
 *   here: they return a pending action id + human-readable summary, and the
 *   user must confirm via /api/google/confirm before anything is sent,
 *   changed, or deleted.
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";

const DATA_DIR = path.join(process.cwd(), ".data");
const TOKEN_FILE = path.join(DATA_DIR, "google-tokens.json");
const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/drive.readonly",
];

export type StoredGoogleTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // ms epoch
  email?: string;
  connectedAt: number;
};

// ---- token storage (encrypted at rest) ----
function encKey(): Buffer {
  const secret = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET || "basanti-google-fallback";
  return createHash("sha256").update(secret).digest();
}

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), enc.toString("base64url")].join(".");
}

function decrypt(blob: string): string | null {
  const parts = blob.split(".");
  if (parts.length !== 3) return null;
  try {
    const [iv, tag, data] = parts.map((p) => Buffer.from(p, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", encKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function readStore(): Record<string, string> {
  try {
    if (!existsSync(TOKEN_FILE)) return {};
    return JSON.parse(readFileSync(TOKEN_FILE, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, string>) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(TOKEN_FILE, JSON.stringify(store), { mode: 0o600 });
}

const SINGLE_USER_KEY = "user";

export function saveTokens(t: StoredGoogleTokens) {
  writeStore({ ...readStore(), [SINGLE_USER_KEY]: encrypt(JSON.stringify(t)) });
}

export function loadTokens(): StoredGoogleTokens | null {
  const blob = readStore()[SINGLE_USER_KEY];
  if (!blob) return null;
  const raw = decrypt(blob);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredGoogleTokens;
  } catch {
    return null;
  }
}

export function clearTokens() {
  const store = readStore();
  delete store[SINGLE_USER_KEY];
  writeStore(store);
}

// ---- access tokens (refresh + cache) ----
let cachedAccess: { token: string; expiresAt: number } | null = null;

export async function getAccessToken(): Promise<string | null> {
  const t = loadTokens();
  if (!t) return null;
  if (cachedAccess && cachedAccess.expiresAt > Date.now() + 30_000) return cachedAccess.token;
  if (t.expiresAt > Date.now() + 30_000 && t.accessToken) {
    cachedAccess = { token: t.accessToken, expiresAt: t.expiresAt };
    return t.accessToken;
  }
  if (!t.refreshToken) return null;
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID || "",
        client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
        refresh_token: t.refreshToken,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      // Revoked / invalid refresh token -> disconnect so the UI offers reconnect.
      if (res.status === 400 || res.status === 401) clearTokens();
      return null;
    }
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!j.access_token) return null;
    const expiresAt = Date.now() + (Number(j.expires_in) || 3600) * 1000;
    saveTokens({ ...t, accessToken: j.access_token, expiresAt });
    cachedAccess = { token: j.access_token, expiresAt };
    return j.access_token;
  } catch {
    return null;
  }
}

export function googleConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function redirectUri(origin: string): string {
  return process.env.GOOGLE_REDIRECT_URI?.trim() || `${origin}/api/google/callback`;
}

export function buildAuthUrl(origin: string): string {
  const state = createState();
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID || "",
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

// ---- OAuth state (CSRF) ----
function oauthSecret(): string {
  return process.env.SESSION_SECRET || process.env.APP_PASSWORD || "basanti-oauth-fallback";
}

function createState(): string {
  const payload = `${Date.now()}.${randomBytes(8).toString("hex")}`;
  const sig = createHmac("sha256", oauthSecret()).update(payload).digest("base64url");
  return `${Buffer.from(payload).toString("base64url")}.${sig}`;
}

export function verifyState(state: string | null): boolean {
  if (!state) return false;
  const dot = state.lastIndexOf(".");
  if (dot < 1) return false;
  const b64 = state.slice(0, dot);
  const sig = state.slice(dot + 1);
  let payload: string;
  try {
    payload = Buffer.from(b64, "base64url").toString("utf8");
  } catch {
    return false;
  }
  const expected = createHmac("sha256", oauthSecret()).update(payload).digest("base64url");
  if (sig !== expected) return false;
  const ts = Number(payload.split(".")[0]);
  return Number.isFinite(ts) && Date.now() - ts < 15 * 60 * 1000;
}

export async function exchangeCode(code: string, origin: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID || "",
        client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
        redirect_uri: redirectUri(origin),
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(20000),
    });
    const j = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
    };
    if (!res.ok || !j.access_token) {
      return { ok: false, error: j.error_description || `Token exchange failed (${res.status}).` };
    }
    if (!j.refresh_token) {
      return { ok: false, error: "Google did not return a refresh token. Remove access at myaccount.google.com/permissions and try again." };
    }
    let email: string | undefined;
    try {
      const p = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
        headers: { Authorization: `Bearer ${j.access_token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (p.ok) email = ((await p.json()) as { emailAddress?: string }).emailAddress;
    } catch {
      /* email is optional */
    }
    saveTokens({
      accessToken: j.access_token,
      refreshToken: j.refresh_token,
      expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000,
      email,
      connectedAt: Date.now(),
    });
    cachedAccess = null;
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 140) };
  }
}

// ---- pending confirm-gated actions ----
export type PendingAction = {
  id: string;
  createdAt: number;
  run: () => Promise<Record<string, unknown>>;
  describe: string;
};

const PENDING_TTL_MS = 10 * 60 * 1000;

const globalStore = globalThis as unknown as { __basantiPendingActions?: Map<string, PendingAction> };
const pending: Map<string, PendingAction> = globalStore.__basantiPendingActions ?? new Map();
globalStore.__basantiPendingActions = pending;

export function addPendingAction(describe: string, run: () => Promise<Record<string, unknown>>): string {
  // Prune expired entries.
  for (const [id, a] of pending) {
    if (Date.now() - a.createdAt > PENDING_TTL_MS) pending.delete(id);
  }
  if (pending.size > 25) pending.delete(pending.keys().next().value as string);
  const id = randomBytes(12).toString("hex");
  pending.set(id, { id, createdAt: Date.now(), run, describe });
  return id;
}

export async function runPendingAction(id: string): Promise<Record<string, unknown> | null> {
  const action = pending.get(id);
  if (!action) return null;
  pending.delete(id);
  return action.run();
}

export function discardPendingAction(id: string): boolean {
  return pending.delete(id);
}

// ---- Google API helpers ----
async function gapi<T>(
  url: string,
  init: RequestInit & { json?: unknown } = {}
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, status: 401, error: "Google account not connected." };
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      let msg = `Google API ${res.status}`;
      try {
        msg = (JSON.parse(detail) as { error?: { message?: string } }).error?.message || msg;
      } catch {
        /* keep default */
      }
      return { ok: false, status: res.status, error: msg };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch (e) {
    return { ok: false, status: 0, error: String(e).slice(0, 140) };
  }
}

const KHI_TZ = "Asia/Karachi";

export type CalendarEvent = {
  id: string;
  title: string;
  start?: string;
  end?: string;
  location?: string;
  link?: string;
};

export async function listUpcomingEvents(max = 8): Promise<{ ok: true; events: CalendarEvent[] } | { ok: false; error: string }> {
  const timeMin = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const r = await gapi<{ items?: any[] }>(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?` +
      `timeMin=${encodeURIComponent(timeMin)}&maxResults=${max}&singleEvents=true&orderBy=startTime`
  );
  if (!r.ok) return { ok: false, error: r.error };
  const events: CalendarEvent[] = (r.data.items ?? []).map((e) => ({
    id: e.id,
    title: e.summary || "(untitled)",
    start: e.start?.dateTime || e.start?.date,
    end: e.end?.dateTime || e.end?.date,
    location: e.location,
    link: e.htmlLink,
  }));
  return { ok: true, events };
}

function toEventBody(a: Record<string, unknown>) {
  const body: Record<string, unknown> = { summary: String(a.title ?? "Event") };
  if (a.description) body.description = String(a.description);
  if (a.location) body.location = String(a.location);
  const startIso = String(a.start ?? "");
  const durationMins = Number(a.durationMins ?? 30) || 30;
  if (startIso) {
    const start = new Date(startIso);
    const end = new Date(start.getTime() + durationMins * 60 * 1000);
    body.start = { dateTime: start.toISOString(), timeZone: KHI_TZ };
    body.end = { dateTime: end.toISOString(), timeZone: KHI_TZ };
  } else {
    body.start = { date: String(a.date ?? "") };
    body.end = { date: String(a.date ?? "") };
  }
  return body;
}

export function prepareCreateEvent(a: Record<string, unknown>) {
  const title = String(a.title ?? "").trim() || "Event";
  const when = String(a.start || a.date || "").trim();
  const summary = `Create calendar event "${title}"${when ? ` at ${when}` : ""}`;
  const run = async () => {
    const r = await gapi<{ id: string; htmlLink: string }>(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events",
      { method: "POST", json: toEventBody(a) }
    );
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, eventId: r.data.id, link: r.data.htmlLink };
  };
  return { summary, run };
}

export type PreparedWriteResult =
  | { ok: true; summary: string; run: () => Promise<Record<string, unknown>> }
  | { ok: false; error: string };

export async function prepareEditEvent(a: Record<string, unknown>): Promise<PreparedWriteResult> {
  const find = String(a.find ?? a.title ?? "").toLowerCase().trim();
  if (!find) return { ok: false, error: "No search text for the event." };
  const list = await listUpcomingEvents(25);
  if (!list.ok) return { ok: false, error: list.error };
  const match = list.events.find((e) => e.title.toLowerCase().includes(find));
  if (!match) return { ok: false, error: `No upcoming event matching "${find}".` };
  const updates: Record<string, unknown> = {};
  if (a.title !== undefined && String(a.title).trim() && String(a.title) !== match.title) updates.summary = String(a.title);
  if (a.location !== undefined) updates.location = String(a.location);
  if (a.description !== undefined) updates.description = String(a.description);
  if (a.start !== undefined || a.durationMins !== undefined) {
    const merged = { ...a, title: a.title ?? match.title };
    const body = toEventBody(merged);
    if (body.start) {
      updates.start = body.start;
      updates.end = body.end;
    }
  }
  if (Object.keys(updates).length === 0) return { ok: false, error: "Nothing to change." };
  const summary = `Edit event "${match.title}"${match.start ? ` (${match.start})` : ""}`;
  const run = async () => {
    const r = await gapi<{ id: string }>(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(match.id)}`,
      { method: "PATCH", json: updates }
    );
    return r.ok ? { ok: true, eventId: r.data.id } : { ok: false, error: r.error };
  };
  return { ok: true as const, summary, run };
}

export async function prepareDeleteEvent(a: Record<string, unknown>): Promise<PreparedWriteResult> {
  const find = String(a.find ?? a.title ?? "").toLowerCase().trim();
  if (!find) return { ok: false, error: "No search text for the event." };
  const list = await listUpcomingEvents(25);
  if (!list.ok) return { ok: false, error: list.error };
  const match = list.events.find((e) => e.title.toLowerCase().includes(find));
  if (!match) return { ok: false, error: `No upcoming event matching "${find}".` };
  const summary = `Delete event "${match.title}"${match.start ? ` (${match.start})` : ""}`;
  const run = async () => {
    const r = await gapi<unknown>(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(match.id)}`,
      { method: "DELETE" }
    );
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  };
  return { ok: true as const, summary, run };
}

// ---- Gmail ----
export type GmailMessage = { id: string; from: string; subject: string; date: string; snippet: string };

export async function listRecentEmails(max = 6): Promise<{ ok: true; messages: GmailMessage[] } | { ok: false; error: string }> {
  const r = await gapi<{ messages?: { id: string }[] }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}&q=${encodeURIComponent("in:inbox")}`
  );
  if (!r.ok) return { ok: false, error: r.error };
  const ids = (r.data.messages ?? []).slice(0, max).map((m) => m.id);
  const messages: GmailMessage[] = [];
  for (const id of ids) {
    const m = await gapi<{ snippet?: string; payload?: { headers?: { name: string; value: string }[] } }>(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`
    );
    if (!m.ok) continue;
    const h = (name: string) => m.data.payload?.headers?.find((x) => x.name === name)?.value ?? "";
    messages.push({
      id,
      from: h("From"),
      subject: h("Subject") || "(no subject)",
      date: h("Date"),
      snippet: m.data.snippet ?? "",
    });
  }
  return { ok: true, messages };
}

export async function readEmail(id: string): Promise<{ ok: true; body: string; headers?: GmailMessage } | { ok: false; error: string }> {
  const r = await gapi<any>(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`);
  if (!r.ok) return { ok: false, error: r.error };
  const data = r.data;
  const headers = {
    id,
    from: data?.payload?.headers?.find((h: any) => h.name === "From")?.value ?? "",
    subject: data?.payload?.headers?.find((h: any) => h.name === "Subject")?.value ?? "",
    date: data?.payload?.headers?.find((h: any) => h.name === "Date")?.value ?? "",
    snippet: data?.snippet ?? "",
  };
  const body = decodeGmailBody(data?.payload);
  return { ok: true, body: body || data?.snippet || "(empty email)", headers };
}

function decodeGmailBody(payload: any): string {
  const decode = (data: string) => Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  if (payload?.body?.data && (!payload.parts || payload.mimeType?.includes("text/plain"))) {
    return decode(payload.body.data);
  }
  for (const part of payload?.parts ?? []) {
    if (part.mimeType?.includes("text/plain") && part.body?.data) return decode(part.body.data);
    if (part.mimeType?.includes("text/html") && part.body?.data) {
      // Prefer plain text if it exists in a sibling part; fall back to stripping tags.
      return decode(part.body.data).replace(/<[^>]+>/g, " ");
    }
    const nested = decodeGmailBody(part);
    if (nested) return nested;
  }
  return "";
}

export function prepareSendEmail(a: Record<string, unknown>, from: string | undefined) {
  const to = String(a.to ?? "").trim();
  const subject = String(a.subject ?? "").trim() || "(no subject)";
  const body = String(a.body ?? "").trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false as const, error: "No valid recipient email address." };
  if (!body) return { ok: false as const, error: "Empty email body." };
  const run = async () => {
    const raw = [
      `To: ${to}`,
      `Subject: ${subject}`,
      `Content-Type: text/plain; charset="UTF-8"`,
      "",
      body,
    ].join("\r\n");
    const r = await gapi<{ id: string }>("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      json: { raw: Buffer.from(raw).toString("base64url") },
    });
    return r.ok ? { ok: true, messageId: r.data.id } : { ok: false, error: r.error };
  };
  return {
    ok: true as const,
    summary: `Send email to ${to}${from ? ` (from ${from})` : ""} — subject "${subject}"`,
    run,
  };
}

// ---- Drive ----
export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  link?: string;
  isFolder?: boolean;
};

export async function listFiles(query: string, max = 8): Promise<{ ok: true; files: DriveFile[] } | { ok: false; error: string }> {
  let q = "trashed=false";
  if (query.trim()) q += ` and name contains '${query.trim().replace(/'/g, "\\'")}'`;
  const r = await gapi<{ files?: any[] }>(
    `https://www.googleapis.com/drive/v3/files?pageSize=${max}&orderBy=modifiedTime` +
      `&fields=files(id,name,mimeType,modifiedTime,webViewLink)&q=${encodeURIComponent(q)}`
  );
  if (!r.ok) return { ok: false, error: r.error };
  const files: DriveFile[] = (r.data.files ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    link: f.webViewLink,
    isFolder: f.mimeType === "application/vnd.google-apps.folder",
  }));
  return { ok: true, files };
}

const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

export type DriveFolderVideo = {
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  link?: string;
  folder?: string;
};

export type DriveFolderInspection = {
  ok: true;
  folder: { id: string; name: string; link?: string };
  totalFiles: number;
  fileCount: number;
  videoCount: number;
  directVideoCount: number;
  subfolderCount: number;
  videos: DriveFolderVideo[];
  folders: { id: string; name: string }[];
  truncated: boolean;
};

/**
 * Find a Drive folder by name and inspect its contents (recursively by
 * default): counts files, subfolders, and videos (video/*). Used so questions
 * like "how many videos are in my Muse folder?" get an exact, real answer.
 */
export async function inspectDriveFolder(
  folderName: string,
  recursive = true
): Promise<DriveFolderInspection | { ok: false; error: string }> {
  const cleaned = folderName.trim();
  if (!cleaned) return { ok: false, error: "No folder name given." };
  const safe = cleaned.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const qFolders = `mimeType='${DRIVE_FOLDER_MIME}' and trashed=false and name contains '${safe}'`;
  const fr = await gapi<{ files?: any[] }>(
    `https://www.googleapis.com/drive/v3/files?pageSize=20&fields=files(id,name,webViewLink)&q=${encodeURIComponent(qFolders)}`
  );
  if (!fr.ok) return { ok: false, error: fr.error };
  const candidates = fr.data.files ?? [];
  if (candidates.length === 0) {
    return { ok: false, error: `No Google Drive folder named "${cleaned}" was found.` };
  }
  const folder =
    candidates.find((f: any) => String(f.name ?? "").toLowerCase() === cleaned.toLowerCase()) ?? candidates[0];

  const videos: DriveFolderVideo[] = [];
  const folders: { id: string; name: string }[] = [];
  let totalFiles = 0;
  let fileCount = 0;
  let directVideoCount = 0;
  let truncated = false;

  const MAX_ITEMS = 2000;
  const MAX_DEPTH = 3;
  const queue: { id: string; name: string; depth: number }[] = [
    { id: folder.id, name: folder.name, depth: 0 },
  ];
  const seen = new Set<string>();

  while (queue.length > 0 && !truncated) {
    const cur = queue.shift()!;
    if (seen.has(cur.id)) continue;
    seen.add(cur.id);
    let pageToken = "";
    do {
      const url =
        `https://www.googleapis.com/drive/v3/files?pageSize=1000` +
        `&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)` +
        `&q=${encodeURIComponent(`'${cur.id}' in parents and trashed=false`)}` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
      const r = await gapi<{ nextPageToken?: string; files?: any[] }>(url);
      if (!r.ok) {
        if (cur.depth === 0) return { ok: false, error: r.error };
        break;
      }
      for (const f of r.data.files ?? []) {
        totalFiles++;
        if (f.mimeType === DRIVE_FOLDER_MIME) {
          if (cur.depth === 0) folders.push({ id: f.id, name: f.name });
          if (recursive && cur.depth < MAX_DEPTH) {
            queue.push({ id: f.id, name: f.name, depth: cur.depth + 1 });
          }
        } else {
          fileCount++;
          if (String(f.mimeType ?? "").startsWith("video/")) {
            if (cur.depth === 0) directVideoCount++;
            videos.push({
              name: f.name,
              mimeType: f.mimeType,
              size: f.size,
              modifiedTime: f.modifiedTime,
              link: f.webViewLink,
              ...(cur.depth > 0 ? { folder: cur.name } : {}),
            });
          }
        }
        if (totalFiles >= MAX_ITEMS) {
          truncated = true;
          break;
        }
      }
      pageToken = r.data.nextPageToken || "";
      if (truncated) break;
    } while (pageToken);
  }

  return {
    ok: true,
    folder: { id: folder.id, name: folder.name, link: folder.webViewLink },
    totalFiles,
    fileCount,
    videoCount: videos.length,
    directVideoCount,
    subfolderCount: folders.length,
    videos: videos.slice(0, 60),
    folders: folders.slice(0, 40),
    truncated,
  };
}
