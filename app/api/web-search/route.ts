import { NextResponse } from "next/server";
import { searchWeb } from "@/lib/web-search";
import { saveResult } from "@/lib/results";
import { sseEvent, type ActivityEvent } from "@/lib/activity";

const NO_STORE = { "Cache-Control": "no-store" };
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
};

function logStep(ev: ActivityEvent) {
  if (ev.type === "step") {
    console.log(
      `[web-search] step ${ev.id} ${ev.status} — ${ev.label ?? ev.id}${ev.detail ? ` (${ev.detail})` : ""}${ev.error ? ` — ${ev.error}` : ""}`
    );
  }
}

/**
 * POST /api/web-search { query, detailed?, stream?, userRequest? }
 * Runs a Tavily advanced search with raw page content, has Gemini (Groq
 * fallback) write the answer, saves ONLY that answer (sources are stored
 * separately, never shown as raw snippets), and returns the result id +
 * one-line summary. On LLM failure it returns an error, never raw results.
 *
 * With stream:true (or Accept: text/event-stream) the real steps are streamed
 * as SSE ActivityEvent lines (searching → reading sources → writing) followed
 * by a final {type:"result"} or {type:"error"} event.
 */
export async function POST(request: Request) {
  let body: { query?: string; detailed?: boolean; stream?: boolean; userRequest?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const query = String(body?.query ?? "").trim();
  if (!query) {
    return NextResponse.json({ ok: false, error: "No search query." }, { status: 400, headers: NO_STORE });
  }
  const detailed = body?.detailed !== false;
  const userRequest = typeof body?.userRequest === "string" ? body.userRequest : undefined;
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
          try {
            controller.enqueue(encoder.encode(sseEvent(ev)));
          } catch {
            closed = true;
          }
        };
        const emit = (ev: ActivityEvent) => {
          logStep(ev);
          send(ev);
        };
        try {
          const r = await searchWeb(query, { detailed, userRequest, onEvent: emit });
          if (!r.ok) {
            send({
              type: "error",
              error: r.error || "Could not write an answer.",
              blocked: Boolean(r.blocked),
              category: r.category,
            });
            send({ type: "done" });
            controller.close();
            return;
          }
          const saved = saveResult({
            kind: "web_search",
            title: r.title,
            summary: r.summary,
            content: r.content,
            sources: r.sources,
          });
          console.log(`[web-search] saved ${saved.id} (${r.provider}/${r.model}, ${saved.content.length} chars)`);
          // Sources for the activity card's expandable Sources list.
          emit({ type: "sources", sources: r.sources });
          send({
            type: "result",
            data: {
              ok: true,
              resultId: saved.id,
              title: saved.title,
              summary: saved.summary,
              content: saved.content,
              sources: saved.sources,
              count: saved.sources.length,
            },
          });
          send({ type: "done" });
          controller.close();
        } catch (e) {
          send({ type: "error", error: `Web search failed: ${e instanceof Error ? e.message : String(e)}` });
          send({ type: "done" });
          try {
            controller.close();
          } catch {
            /* ignore */
          }
        }
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }

  try {
    const r = await searchWeb(query, { detailed, userRequest });
    if (!r.ok) {
      return NextResponse.json(
        {
          ok: false,
          blocked: Boolean(r.blocked),
          category: r.category,
          reason: r.blocked ? r.error : undefined,
          error: r.error || "Could not write an answer.",
        },
        { status: 200, headers: NO_STORE }
      );
    }
    const saved = saveResult({
      kind: "web_search",
      title: r.title,
      summary: r.summary,
      content: r.content,
      sources: r.sources,
    });
    console.log(`[web-search] saved ${saved.id} (${r.provider}/${r.model}, ${saved.content.length} chars)`);
    return NextResponse.json(
      {
        ok: true,
        resultId: saved.id,
        title: saved.title,
        summary: saved.summary,
        content: saved.content,
        count: saved.sources.length,
      },
      { headers: NO_STORE }
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: `Web search failed: ${e instanceof Error ? e.message : String(e)}` },
      { status: 502, headers: NO_STORE }
    );
  }
}
