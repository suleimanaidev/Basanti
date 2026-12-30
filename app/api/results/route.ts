import { NextResponse } from "next/server";
import { getResult, latestResult, saveResult } from "@/lib/results";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/results — save a full result (email, Drive, YouTube, tasks, etc.)
 * built by the client, returning its result id + one-line summary.
 * GET /api/results?id=<id> (or no id for the latest) returns the saved result.
 */
export async function POST(request: Request) {
  let body: {
    kind?: string;
    title?: string;
    summary?: string;
    content?: string;
    sources?: { title?: string; url?: string }[];
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const content = String(body?.content ?? "");
  if (!content.trim()) {
    return NextResponse.json({ ok: false, error: "No content to save." }, { status: 400, headers: NO_STORE });
  }
  const saved = saveResult({
    kind: String(body?.kind ?? "result"),
    title: String(body?.title ?? "Result"),
    summary: String(body?.summary ?? ""),
    content,
    sources: Array.isArray(body?.sources)
      ? body!.sources
          .filter((s) => s && typeof s.url === "string")
          .map((s) => ({ title: String(s.title ?? s.url), url: String(s.url) }))
      : [],
  });
  return NextResponse.json(
    { ok: true, resultId: saved.id, title: saved.title, summary: saved.summary },
    { headers: NO_STORE }
  );
}

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id") || "";
  const r = id ? getResult(id) : latestResult();
  if (!r) return NextResponse.json({ ok: false, error: "Result not found." }, { status: 404, headers: NO_STORE });
  return NextResponse.json(
    {
      ok: true,
      resultId: r.id,
      kind: r.kind,
      title: r.title,
      summary: r.summary,
      content: r.content,
      sources: r.sources,
      pdfUrl: r.pdfPath ? `/api/results/${r.id}/pdf` : null,
    },
    { headers: NO_STORE }
  );
}
