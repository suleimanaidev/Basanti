import { NextResponse } from "next/server";
import { getResultPart } from "@/lib/results";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/results/part { resultId, query }
 * Returns ONLY the part of a saved result relevant to a follow-up question,
 * so the agent never receives the full article again.
 */
export async function POST(request: Request) {
  let body: { resultId?: string; query?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const resultId = String(body?.resultId ?? "").trim();
  const query = String(body?.query ?? "").trim();
  if (!query) {
    return NextResponse.json({ ok: false, error: "No question provided." }, { status: 400, headers: NO_STORE });
  }
  const r = getResultPart(resultId, query);
  if (!r.ok) {
    return NextResponse.json({ ok: false, error: r.error || "Result not found." }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json(
    {
      ok: true,
      resultId: r.id,
      title: r.title,
      relevantPart: r.part,
      message: "Use only this relevant part to answer briefly. Never read it out in full.",
    },
    { headers: NO_STORE }
  );
}
