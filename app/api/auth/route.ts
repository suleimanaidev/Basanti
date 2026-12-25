import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createSession, destroySession, verifySession, SESSION_COOKIE, constantTimeEqual } from "@/lib/auth";

export async function GET() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  return NextResponse.json({ ok: verifySession(token) });
}

export async function POST(request: Request) {
  const APP_PASSWORD = process.env.APP_PASSWORD;
  if (!APP_PASSWORD) {
    return NextResponse.json(
      { ok: false, error: "APP_PASSWORD is not set on the server." },
      { status: 500 }
    );
  }

  let body: { password?: string } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }

  const password = body.password ?? "";
  if (!constantTimeEqual(password, APP_PASSWORD)) {
    return NextResponse.json({ ok: false, error: "Wrong password." }, { status: 401 });
  }

  await createSession();
  return NextResponse.json({ ok: true });
}

export async function DELETE() {
  await destroySession();
  return NextResponse.json({ ok: true });
}
