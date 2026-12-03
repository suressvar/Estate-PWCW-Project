import { resolveActiveSession } from "@/lib/session-server";
import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  const session = resolveActiveSession(request);
  if (!session) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }
  return NextResponse.json(session, { headers: { "Cache-Control": "no-store" } });
}
