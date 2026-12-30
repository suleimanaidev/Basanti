import { NextResponse } from "next/server";
import { cancelPendingForm, submitPendingForm } from "@/lib/browser";
import { sseEvent, type ActivityEvent } from "@/lib/activity";

const NO_STORE = { "Cache-Control": "no-store" };
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
};

/**
 * POST /api/browser/confirm { actionId, cancel? }
 * After the user approves a filled form in the chat, clicks its real Submit
 * button on the held browser page and streams the step (SSE). On cancel the
 * held browser is closed and nothing is submitted.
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
    const discarded = await cancelPendingForm(id);
    return NextResponse.json({ ok: false, cancelled: true, discarded }, { headers: NO_STORE });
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
              `[browser] step ${ev.id} ${ev.status} — ${ev.label ?? ev.id}${ev.detail ? ` (${ev.detail})` : ""}${ev.error ? ` — ${ev.error}` : ""}${ev.screenshot ? " [screenshot]" : ""}`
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
        try {
          const r = await submitPendingForm(id, send);
          if (r.ok) {
            finish({
              type: "result",
              data: { ok: true, url: r.url, title: r.title, text: r.text, screenshots: r.screenshots, filled: r.filled },
            });
          } else {
            finish({ type: "error", error: r.error });
          }
        } catch (e) {
          finish({ type: "error", error: e instanceof Error ? e.message.slice(0, 200) : "Submitting the form failed." });
        }
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }

  const r = await submitPendingForm(id);
  return NextResponse.json(r, { headers: NO_STORE });
}
