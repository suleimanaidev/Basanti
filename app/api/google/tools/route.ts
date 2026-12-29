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

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/google/tools — executes one Google tool call for the chat.
 *
 * Read-only ops return data immediately. WRITE ops (create/edit/delete event,
 * send email) are only PREPARED: the response is {needsConfirmation:true,
 * actionId, summary} and the dashboard shows a Confirm/Cancel card; the actual
 * action runs through /api/google/confirm after the user approves.
 *
 * body: { op: string, args?: Record<string, unknown>, actionId?: string }
 */
export async function POST(request: Request) {
  let body: { op?: string; args?: Record<string, unknown>; actionId?: string };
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
