import { browseWeb, fillForm, type FormFieldInput } from "@/lib/browser";
import { sseEvent, type ActivityEvent } from "@/lib/activity";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
};

/**
 * POST /api/browser { query?, url?, fields?, submit? } (SSE)
 * Opens a real headless browser, searches or opens the page, clicks the top
 * result and reads it. When `fields` are given it fills those form fields;
 * with `submit:true` the browser is held and a confirmation id is returned
 * (nothing is submitted until the user approves via /api/browser/confirm).
 * Streams the real steps (opening → clicking → filling → reading) with a
 * screenshot per step, then {type:"result"} or {type:"error"}.
 */
export async function POST(request: Request) {
  let body: {
    query?: string;
    url?: string;
    fields?: Array<{ name?: unknown; label?: unknown; value?: unknown; selector?: unknown }>;
    submit?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Invalid request." }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  if (!query && !url) {
    return new Response(JSON.stringify({ ok: false, error: "No URL or search query." }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const fields: FormFieldInput[] = (Array.isArray(body?.fields) ? body.fields : [])
    .map((f) => {
      const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
      const name = typeof o.name === "string" ? o.name.trim() : typeof o.label === "string" ? o.label.trim() : "";
      const selector = typeof o.selector === "string" ? o.selector.trim() : "";
      const value = o.value !== undefined && o.value !== null ? String(o.value) : "";
      return { name, value, selector };
    })
    .filter((f) => (f.name || f.selector) && f.value.length > 0)
    .slice(0, 20);
  const submit = body?.submit === true;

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
        const r = fields.length
          ? await fillForm({ query, url, fields, submit }, send)
          : await browseWeb({ query, url }, send);
        if (r.ok) {
          finish({
            type: "result",
            data: {
              ok: true,
              url: r.url,
              title: r.title,
              text: r.text,
              screenshots: r.screenshots,
              ...(r.needsConfirmation
                ? { needsConfirmation: true, actionId: r.actionId, summary: r.summary, filled: r.filled }
                : {}),
              ...(r.filled ? { filled: r.filled } : {}),
            },
          });
        } else {
          finish({ type: "error", error: r.error });
        }
      } catch (e) {
        finish({ type: "error", error: e instanceof Error ? e.message.slice(0, 200) : "Browsing failed." });
      }
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}
