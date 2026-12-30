import { NextResponse } from "next/server";
import {
  discardPendingAction,
  inspectDriveFolder,
  listFiles,
  listRecentEmails,
  listUpcomingEvents,
  loadTokens,
  prepareCreateEvent,
  prepareDeleteEvent,
  prepareEditEvent,
  prepareSendEmail,
  readEmail,
  addPendingAction,
  runPendingAction,
  type PendingAction,
} from "@/lib/google";
import { sseEvent, type ActivityEvent } from "@/lib/activity";

const NO_STORE = { "Cache-Control": "no-store" };
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
};

type Prepared = { summary: string; run: PendingAction["run"] };

function pendingResponse(op: string, summary: string, run: Prepared["run"]) {
  const actionId = addPendingAction(`[${op}] ${summary}`, run);
  return {
    ok: false,
    needsConfirmation: true,
    actionId,
    op,
    summary,
    message: `Ask the user to confirm before running: ${summary}`,
  };
}

function stepMeta(op: string, args: Record<string, unknown>): { label: string; detail?: string } {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  switch (op) {
    case "list_events":
      return { label: "Checking Google Calendar", detail: "upcoming events" };
    case "create_event":
      return { label: "Preparing calendar event", detail: s(args.title) || undefined };
    case "edit_event":
    case "delete_event":
      return { label: "Preparing calendar change", detail: s(args.find) || undefined };
    case "list_emails":
      return { label: "Checking Gmail", detail: "recent emails" };
    case "read_email":
      return { label: "Reading email", detail: s(args.id) || undefined };
    case "send_email":
      return { label: "Preparing email", detail: s(args.to) || undefined };
    case "list_files":
      return { label: "Looking in Google Drive", detail: s(args.query) || "all files" };
    case "drive_folder":
      return { label: "Looking in Google Drive", detail: s(args.folder) || s(args.name) || s(args.query) || "folder" };
    default:
      return { label: `Running ${op.replace(/_/g, " ")}` };
  }
}

function doneDetail(op: string, data: Record<string, unknown>): string | undefined {
  if (data.needsConfirmation) return "waiting for your approval";
  if (!data.ok) return undefined;
  switch (op) {
    case "list_events":
      return Array.isArray(data.events) ? `${data.events.length} event${data.events.length === 1 ? "" : "s"}` : undefined;
    case "list_emails":
      return Array.isArray(data.messages) ? `${data.messages.length} email${data.messages.length === 1 ? "" : "s"}` : undefined;
    case "read_email":
      return typeof data.subject === "string" ? data.subject.slice(0, 60) : "1 email";
    case "list_files":
      return Array.isArray(data.files) ? `${data.files.length} file${data.files.length === 1 ? "" : "s"}` : undefined;
    case "drive_folder":
      return `${data.totalFiles ?? 0} files, ${data.videoCount ?? 0} videos`;
    default:
      return undefined;
  }
}

async function executeOp(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  switch (op) {
    // ---------- Calendar ----------
    case "list_events": {
      const r = await listUpcomingEvents(Number(args.max ?? 8) || 8);
      return r.ok ? { ok: true, events: r.events } : { ok: false, error: r.error };
    }
    case "create_event": {
      const prep = prepareCreateEvent(args);
      return pendingResponse("create_event", prep.summary, prep.run);
    }
    case "edit_event": {
      const prep = await prepareEditEvent(args);
      if (!prep.ok) return { ok: false, error: prep.error };
      return pendingResponse("edit_event", prep.summary, prep.run);
    }
    case "delete_event": {
      const prep = await prepareDeleteEvent(args);
      if (!prep.ok) return { ok: false, error: prep.error };
      return pendingResponse("delete_event", prep.summary, prep.run);
    }
    // ---------- Gmail ----------
    case "list_emails": {
      const r = await listRecentEmails(Number(args.max ?? 6) || 6);
      return r.ok ? { ok: true, messages: r.messages } : { ok: false, error: r.error };
    }
    case "read_email": {
      const r = await readEmail(String(args.id ?? ""));
      return r.ok ? { ok: true, body: r.body, ...r.headers } : { ok: false, error: r.error };
    }
    case "send_email": {
      const t = loadTokens();
      const prep = prepareSendEmail(args, t?.email);
      if (!prep.ok) return { ok: false, error: prep.error };
      return pendingResponse("send_email", prep.summary, prep.run);
    }
    // ---------- Drive ----------
    case "list_files": {
      const r = await listFiles(String(args.query ?? ""), Number(args.max ?? 8) || 8);
      return r.ok ? { ok: true, files: r.files } : { ok: false, error: r.error };
    }
    case "drive_folder": {
      const folder = String(args.folder ?? args.name ?? args.query ?? "").trim();
      const recursive = args.recursive !== false;
      const r = await inspectDriveFolder(folder, recursive);
      return r as unknown as Record<string, unknown>;
    }
    default:
      return { ok: false, error: `Unknown Google tool: ${op}` };
  }
}

/**
 * POST /api/google/tools — executes one Google tool call for the chat.
 *
 * Read-only ops return data immediately. WRITE ops (create/edit/delete event,
 * send email) are only PREPARED: the response is {needsConfirmation:true,
 * actionId, summary} and the dashboard shows a Confirm/Cancel card; the actual
 * action runs through /api/google/confirm after the user approves.
 *
 * With stream:true (or Accept: text/event-stream) the real operation steps are
 * streamed as SSE ActivityEvent lines + a final {type:"result"} event.
 *
 * body: { op: string, args?: Record<string, unknown>, actionId?: string, stream?: boolean }
 */
export async function POST(request: Request) {
  let body: { op?: string; args?: Record<string, unknown>; actionId?: string; stream?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const op = String(body?.op ?? "");
  const args = body?.args ?? {};

  // Direct execution of a previously confirmed action.
  if (op === "run_action" && body.actionId) {
    const result = await runPendingAction(body.actionId);
    if (!result) return NextResponse.json({ ok: false, error: "This confirmation expired. Ask again." }, { status: 410, headers: NO_STORE });
    return NextResponse.json(result, { headers: NO_STORE });
  }
  if (op === "cancel_action" && body.actionId) {
    discardPendingAction(body.actionId);
    return NextResponse.json({ ok: false, cancelled: true }, { headers: NO_STORE });
  }

  const wantsStream =
    body?.stream === true ||
    (request.headers.get("accept") || "").toLowerCase().includes("text/event-stream");

  if (wantsStream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (ev: ActivityEvent) => {
          if (closed) return;
          if (ev.type === "step") {
            console.log(
              `[google] step ${ev.id} ${ev.status} — ${ev.label ?? ev.id}${ev.detail ? ` (${ev.detail})` : ""}${ev.error ? ` — ${ev.error}` : ""}`
            );
          }
          try {
            controller.enqueue(encoder.encode(sseEvent(ev)));
          } catch {
            closed = true;
          }
        };
        const finish = (ev: ActivityEvent) => {
          send(ev);
          send({ type: "done" });
          try {
            controller.close();
          } catch {
            /* ignore */
          }
          closed = true;
        };
        const meta = stepMeta(op, args);
        const known = !op || ["list_events", "create_event", "edit_event", "delete_event", "list_emails", "read_email", "send_email", "list_files", "drive_folder"].includes(op);
        if (!known) {
          send({ type: "step", id: "google", status: "error", label: meta.label, error: `Unknown Google tool: ${op}` });
          finish({ type: "error", error: `Unknown Google tool: ${op}` });
          return;
        }
        send({ type: "step", id: "google", status: "running", label: meta.label, detail: meta.detail });
        try {
          const data = await executeOp(op, args);
          if (data.ok || data.needsConfirmation) {
            const detail = doneDetail(op, data) || meta.detail;
            send({ type: "step", id: "google", status: "done", label: meta.label, detail });
            finish({ type: "result", data });
            return;
          }
          const err = typeof data.error === "string" ? data.error : "Google request failed.";
          send({ type: "step", id: "google", status: "error", label: meta.label, detail: meta.detail, error: err });
          finish({ type: "error", error: err });
        } catch (e) {
          const err = e instanceof Error ? e.message : String(e);
          send({ type: "step", id: "google", status: "error", label: meta.label, detail: meta.detail, error: err.slice(0, 160) });
          finish({ type: "error", error: err.slice(0, 160) });
        }
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }

  switch (op) {
    // ---------- Calendar ----------
    case "list_events": {
      const r = await listUpcomingEvents(Number(args.max ?? 8) || 8);
      return NextResponse.json(r.ok ? { ok: true, events: r.events } : { ok: false, error: r.error }, { headers: NO_STORE });
    }
    case "create_event": {
      const prep = prepareCreateEvent(args);
      return NextResponse.json(pendingResponse("create_event", prep.summary, prep.run), { headers: NO_STORE });
    }
    case "edit_event": {
      const prep = await prepareEditEvent(args);
      if (!prep.ok) return NextResponse.json({ ok: false, error: prep.error }, { headers: NO_STORE });
      return NextResponse.json(pendingResponse("edit_event", prep.summary, prep.run), { headers: NO_STORE });
    }
    case "delete_event": {
      const prep = await prepareDeleteEvent(args);
      if (!prep.ok) return NextResponse.json({ ok: false, error: prep.error }, { headers: NO_STORE });
      return NextResponse.json(pendingResponse("delete_event", prep.summary, prep.run), { headers: NO_STORE });
    }
    // ---------- Gmail ----------
    case "list_emails": {
      const r = await listRecentEmails(Number(args.max ?? 6) || 6);
      return NextResponse.json(r.ok ? { ok: true, messages: r.messages } : { ok: false, error: r.error }, { headers: NO_STORE });
    }
    case "read_email": {
      const r = await readEmail(String(args.id ?? ""));
      return NextResponse.json(r.ok ? { ok: true, body: r.body, ...r.headers } : { ok: false, error: r.error }, { headers: NO_STORE });
    }
    case "send_email": {
      const t = loadTokens();
      const prep = prepareSendEmail(args, t?.email);
      if (!prep.ok) return NextResponse.json({ ok: false, error: prep.error }, { headers: NO_STORE });
      return NextResponse.json(pendingResponse("send_email", prep.summary, prep.run), { headers: NO_STORE });
    }
    // ---------- Drive ----------
    case "list_files": {
      const r = await listFiles(String(args.query ?? ""), Number(args.max ?? 8) || 8);
      return NextResponse.json(r.ok ? { ok: true, files: r.files } : { ok: false, error: r.error }, { headers: NO_STORE });
    }
    case "drive_folder": {
      const folder = String(args.folder ?? args.name ?? args.query ?? "").trim();
      const recursive = args.recursive !== false;
      const r = await inspectDriveFolder(folder, recursive);
      return NextResponse.json(r, { headers: NO_STORE });
    }
    default:
      return NextResponse.json({ ok: false, error: `Unknown Google tool: ${op}` }, { status: 400, headers: NO_STORE });
  }
}
