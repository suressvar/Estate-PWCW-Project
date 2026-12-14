import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockQueryEstate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/storage/pool", () => ({
  queryEstate: mockQueryEstate,
}));

import { GET } from "../src/app/api/health/route";

describe("/api/health", () => {
  beforeEach(() => {
    mockQueryEstate.mockReset();
  });

  it("returns 200 live status for liveness probe without querying the database", async () => {
    const response = await GET(new NextRequest("http://localhost/api/health?probe=live"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, status: "live" });
    expect(mockQueryEstate).not.toHaveBeenCalled();
  });

  it("returns 200 ready status when database and schema singleton are initialized", async () => {
    mockQueryEstate.mockResolvedValueOnce("1");
    const response = await GET(new NextRequest("http://localhost/api/health"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, status: "ready" });
  });

  it("returns 503 unavailable when database tables or singleton are missing", async () => {
    mockQueryEstate.mockResolvedValueOnce("0");
    const response = await GET(new NextRequest("http://localhost/api/health"));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, status: "unavailable" });
  });

  it("returns 503 without leaking internal database error details when query fails", async () => {
    mockQueryEstate.mockRejectedValueOnce(new Error("password authentication failed for user estate_app"));
    const response = await GET(new NextRequest("http://localhost/api/health"));
    const text = await response.text();
    expect(response.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ ok: false, status: "unavailable" });
    expect(text).not.toContain("password");
    expect(text).not.toContain("estate_app");
  });
});
