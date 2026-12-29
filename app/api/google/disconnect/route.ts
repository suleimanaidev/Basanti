import { NextResponse } from "next/server";
import { clearTokens } from "@/lib/google";

/** DELETE /api/google/disconnect -> forget the stored Google tokens. */
export async function DELETE() {
  clearTokens();
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
