import { NextResponse } from "next/server";
import { queryEstate } from "@/lib/storage/pool";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const value = await queryEstate("SELECT '1' AS value");
    if (value !== "1") {
      return NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
