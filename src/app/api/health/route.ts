import { NextRequest, NextResponse } from "next/server";
import { queryEstate } from "@/lib/storage/pool";

export const dynamic = "force-dynamic";

const READINESS_SQL = `
  SELECT (
    to_regclass('public.estate_state') IS NOT NULL
    AND to_regclass('public.estate_reset_history') IS NOT NULL
    AND to_regclass('public.estate_login_attempts') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.estate_state
      WHERE singleton AND jsonb_typeof(payload) = 'object'
    )
  )::int::text AS value;
`;

export async function GET(request?: NextRequest) {
  const probe = request?.nextUrl?.searchParams?.get("probe");
  if (probe === "live") {
    return NextResponse.json(
      { ok: true, status: "live" },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const value = await queryEstate(READINESS_SQL);
    if (value !== "1") {
      return NextResponse.json(
        { ok: false, status: "unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { ok: true, status: "ready" },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { ok: false, status: "unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
