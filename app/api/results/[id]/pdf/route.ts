import fs from "node:fs";
import { NextResponse } from "next/server";
import { pdfJobState, startPdfJob } from "@/lib/pdf";
import { getResult } from "@/lib/results";

const NO_STORE = { "Cache-Control": "no-store" };

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/results/[id]/pdf — start building the PDF from the saved answer
 * (no new search, no new LLM call) and return IMMEDIATELY. Poll
 * GET /api/results/[id]/pdf?status=1 until status is "ready".
 *
 * GET /api/results/[id]/pdf?status=1 — job status + downloadUrl when ready.
 * GET /api/results/[id]/pdf — download the PDF (waits for the job if needed).
 */
export async function POST(_request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const result = getResult(id);
  if (!result) {
    return NextResponse.json({ ok: false, error: "Result not found." }, { status: 404, headers: NO_STORE });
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
