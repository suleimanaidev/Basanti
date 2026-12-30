import { NextResponse } from "next/server";
import { runPendingAction, discardPendingAction } from "@/lib/google";
import { sseEvent, type ActivityEvent } from "@/lib/activity";

const NO_STORE = { "Cache-Control": "no-store" };
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
};

/**
 * POST /api/google/confirm { actionId, cancel? }
 * Executes a prepared write action after the user approved it in the
 * dashboard, or discards it on cancel. The action was already prepared by
 * /api/google/tools and lives for 10 minutes.
 *
 * With Accept: text/event-stream the real execution is streamed as SSE steps
 * ("Applying the change" running → done/error) + a final result/error event.
 */
export async function POST(request: Request) {
  let body: { actionId?: string; cancel?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const id = String(body?.actionId ?? "");
  if (!id) return NextResponse.json({ ok: false, error: "Missing actionId." }, { status: 400, headers: NO_STORE });

  if (body.cancel) {
    const discarded = discardPendingAction(id);
    return NextResponse.json(
      { ok: false, cancelled: true, discarded },
      { headers: NO_STORE }
    );
  }

  const wantsStream = (request.headers.get("accept") || "").toLowerCase().includes("text/event-stream");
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
        const label = "Applying the change";
        send({ type: "step", id: "confirm", status: "running", label });
        try {
          const result = await runPendingAction(id);
          if (!result) {
            const err = "This confirmation expired or was already used. Ask me again.";
            send({ type: "step", id: "confirm", status: "error", label, error: err });
            finish({ type: "error", error: err });
            return;
          }
          if (result.ok === false) {
            const err = typeof result.error === "string" ? result.error : "The change failed.";
            send({ type: "step", id: "confirm", status: "error", label, error: err });
            finish({ type: "result", data: result });
            return;
          }
          send({ type: "step", id: "confirm", status: "done", label });
          finish({ type: "result", data: result });
        } catch (e) {
          const err = e instanceof Error ? e.message : String(e);
          send({ type: "step", id: "confirm", status: "error", label, error: err.slice(0, 160) });
          finish({ type: "error", error: err.slice(0, 160) });
        }
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }

  const result = await runPendingAction(id);
  if (!result) {
    return NextResponse.json(
      { ok: false, error: "This confirmation expired or was already used. Ask me again." },
      { status: 410, headers: NO_STORE }
    );
  }
  return NextResponse.json(result, { headers: NO_STORE });
}
