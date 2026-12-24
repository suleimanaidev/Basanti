import { NextResponse } from "next/server";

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
  const ok =
    password.length > 0 &&
    password.length === APP_PASSWORD.length &&
    password.split("").every((ch, i) => ch === APP_PASSWORD[i]);

  if (!ok) {
    return NextResponse.json({ ok: false, error: "Wrong password." }, { status: 401 });
  }
  return NextResponse.json({ ok: true });
}
