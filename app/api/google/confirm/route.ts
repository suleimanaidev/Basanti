import { NextResponse } from "next/server";
import { runPendingAction, discardPendingAction } from "@/lib/google";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/google/confirm { actionId, cancel? }
 * Executes a prepared write action after the user approved it in the
 * dashboard, or discards it on cancel. The action was already prepared by
 * /api/google/tools and lives for 10 minutes.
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

  const result = await runPendingAction(id);
  if (!result) {
    return NextResponse.json(
      { ok: false, error: "This confirmation expired or was already used. Ask me again." },
      { status: 410, headers: NO_STORE }
    );
  }
  return NextResponse.json(result, { headers: NO_STORE });
}
