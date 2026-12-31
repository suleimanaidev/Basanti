import fs from "node:fs";
import { NextResponse } from "next/server";
import { pdfJobState, startPdfJob } from "@/lib/pdf";
import { getResult } from "@/lib/results";
import { sseEvent, type ActivityEvent } from "@/lib/activity";

const NO_STORE = { "Cache-Control": "no-store" };
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
};

type Ctx = { params: Promise<{ id: string }> };

function logStep(ev: ActivityEvent) {
  if (ev.type === "step") {
    console.log(
      `[pdf] step ${ev.id} ${ev.status} — ${ev.label ?? ev.id}${ev.detail ? ` (${ev.detail})` : ""}${ev.error ? ` — ${ev.error}` : ""}`
    );
  }
}

/**
 * POST /api/results/[id]/pdf — start building the PDF from the saved answer
 * (no new search, no new LLM call) and return IMMEDIATELY. Poll
 * GET /api/results/[id]/pdf?status=1 until status is "ready".
 *
 * With Accept: text/event-stream (or body {stream:true}) the real PDF job is
 * followed and streamed as SSE steps ("Creating PDF" running → done/error)
 * plus a final {type:"result"} or {type:"error"} event.
 *
 * GET /api/results/[id]/pdf?status=1 — job status + downloadUrl when ready.
 * GET /api/results/[id]/pdf — download the PDF (waits for the job if needed).
 */
export async function POST(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const result = getResult(id);
  if (!result) {
    return NextResponse.json({ ok: false, error: "Result not found." }, { status: 404, headers: NO_STORE });
  }
  const wantsStream =
    (request.headers.get("accept") || "").toLowerCase().includes("text/event-stream");
  if (wantsStream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (ev: ActivityEvent) => {
          if (closed) return;
          logStep(ev);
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
        const label = "Creating PDF";
        const detail = result.title ? result.title.slice(0, 80) : undefined;
        send({ type: "step", id: "create", status: "running", label, detail });

        const readyData = {
          ok: true,
          resultId: result.id,
          status: "ready",
          downloadUrl: `/api/results/${result.id}/pdf`,
          filename: result.pdfName || `basanti-${result.id}.pdf`,
        };
        if (result.pdfPath && fs.existsSync(result.pdfPath)) {
          send({ type: "step", id: "create", status: "done", label, detail });
          finish({ type: "result", data: readyData });
          return;
        }

        void startPdfJob(result);
        // Two browser attempts at up to 45 s each (lib/pdf.ts) plus overhead.
        const deadline = Date.now() + 120000;
        while (Date.now() < deadline) {
          if (request.signal.aborted) {
            try {
              controller.close();
            } catch {
              /* ignore */
            }
            closed = true;
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
          if (result.pdfPath && fs.existsSync(result.pdfPath)) {
            send({ type: "step", id: "create", status: "done", label, detail });
            finish({ type: "result", data: readyData });
            return;
          }
          const st = pdfJobState(result.id);
          if (st?.status === "error") {
            const err = st.error || "PDF generation failed.";
            send({ type: "step", id: "create", status: "error", label, detail, error: err });
            finish({ type: "error", error: err });
            return;
          }
        }
        const err = "PDF generation timed out.";
        send({ type: "step", id: "create", status: "error", label, detail, error: err });
        finish({ type: "error", error: err });
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }
  if (result.pdfPath && fs.existsSync(result.pdfPath)) {
    return NextResponse.json(
      {
        ok: true,
        resultId: result.id,
        status: "ready",
        downloadUrl: `/api/results/${result.id}/pdf`,
        filename: result.pdfName || `basanti-${result.id}.pdf`,
      },
      { headers: NO_STORE }
    );
  }
  void startPdfJob(result);
  return NextResponse.json(
    { ok: true, resultId: result.id, status: "generating" },
    { headers: NO_STORE }
  );
}

export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const result = getResult(id);
  if (!result) {
    return NextResponse.json({ ok: false, error: "Result not found." }, { status: 404, headers: NO_STORE });
  }

  const url = new URL(request.url);
  if (url.searchParams.get("status") === "1") {
    if (result.pdfPath && fs.existsSync(result.pdfPath)) {
      return NextResponse.json(
        {
          ok: true,
          resultId: result.id,
          status: "ready",
          downloadUrl: `/api/results/${result.id}/pdf`,
          filename: result.pdfName || `basanti-${result.id}.pdf`,
        },
        { headers: NO_STORE }
      );
    }
    const st = pdfJobState(result.id);
    if (st?.status === "error") {
      return NextResponse.json(
        { ok: true, resultId: result.id, status: "error", error: st.error || "PDF generation failed." },
        { headers: NO_STORE }
      );
    }
    if (!st) void startPdfJob(result);
    return NextResponse.json({ ok: true, resultId: result.id, status: "generating" }, { headers: NO_STORE });
  }

  let pdfPath = result.pdfPath || "";
  let pdfName = result.pdfName || `basanti-${result.id}.pdf`;
  if (!pdfPath || !fs.existsSync(pdfPath)) {
    const gen = await startPdfJob(result);
    if (!gen.ok) {
      return NextResponse.json({ ok: false, error: gen.error }, { status: 500, headers: NO_STORE });
    }
    pdfPath = gen.pdfPath;
    pdfName = gen.pdfName;
  }
  try {
    const buf = fs.readFileSync(pdfPath);
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${pdfName}"`,
        "Content-Length": String(buf.length),
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ ok: false, error: "PDF file could not be read." }, { status: 500, headers: NO_STORE });
  }
}
