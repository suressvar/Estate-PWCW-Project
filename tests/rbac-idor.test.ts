import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scryptSync } from "node:crypto";
import { NextRequest } from "next/server";
import { createSession, SESSION_COOKIE } from "../src/lib/auth";
import { allowsEstateApi, allowsEstatePage } from "../src/lib/estate-access";
import { isIpAllowed } from "../src/lib/proxy-trust";
import { proxy } from "../src/proxy";

describe("RBAC, IDOR boundaries, and IP allowlisting", () => {
  beforeEach(() => {
    vi.stubEnv("ESTATE_ADMIN_USERNAME", "Admin");
    vi.stubEnv("ESTATE_ADMIN_PASSWORD_HASH", `test-salt:${scryptSync("StrongPass!123", "test-salt", 64).toString("hex")}`);
    vi.stubEnv("ESTATE_SESSION_SECRET", "test-only-secret-with-at-least-thirty-two-characters");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("enforces ESTATE_ALLOWED_IPS with single IP and CIDR matching", () => {
    vi.stubEnv("ESTATE_ALLOWED_IPS", "203.0.113.10 198.51.100.0/24");
    expect(isIpAllowed("203.0.113.10")).toBe(true);
    expect(isIpAllowed("198.51.100.42")).toBe(true);
    expect(isIpAllowed("::ffff:198.51.100.42")).toBe(true);
    expect(isIpAllowed("192.0.2.5")).toBe(false);
    expect(isIpAllowed(null)).toBe(false);
  });

  it("blocks disallowed IPs in proxy while keeping /health/ready reachable", async () => {
    vi.stubEnv("ESTATE_ALLOWED_IPS", "203.0.113.10");
    vi.stubEnv("ESTATE_TRUST_PROXY_HOPS", "1");

    const blocked = await proxy(
      new NextRequest("http://localhost/login", {
        headers: { "x-forwarded-for": "192.0.2.99" },
      })
    );
    expect(blocked.status).toBe(403);

    const allowed = await proxy(
      new NextRequest("http://localhost/login", {
        headers: { "x-forwarded-for": "203.0.113.10" },
      })
    );
    expect(allowed.status).toBe(200);

    const health = await proxy(
      new NextRequest("http://localhost/health/ready", {
        headers: { "x-forwarded-for": "192.0.2.99" },
      })
    );
    expect(health.status).toBe(200);
  });

  it("enforces FIELD_STAFF least-privilege page and API boundaries", () => {
    expect(allowsEstatePage("FIELD_STAFF", "/daily-log")).toBe(true);
    expect(allowsEstatePage("FIELD_STAFF", "/settings")).toBe(false);
    expect(allowsEstatePage("FIELD_STAFF", "/users")).toBe(false);
    expect(allowsEstatePage("FIELD_STAFF", "/wages")).toBe(false);

    expect(allowsEstateApi("FIELD_STAFF", "/api/fertilizer-logs", "POST")).toBe(true);
    expect(allowsEstateApi("FIELD_STAFF", "/api/plots", "GET")).toBe(true);
    expect(allowsEstateApi("FIELD_STAFF", "/api/plots", "POST")).toBe(false);
    expect(allowsEstateApi("FIELD_STAFF", "/api/plots/p1", "DELETE")).toBe(false);
    expect(allowsEstateApi("FIELD_STAFF", "/api/users", "POST")).toBe(false);
    expect(allowsEstateApi("FIELD_STAFF", "/api/settings/reset", "POST")).toBe(false);
    expect(allowsEstateApi("FIELD_STAFF", "/api/daily-log/master-sheet", "POST")).toBe(false);
  });

  it("prevents MANAGER from accessing admin-only settings and user mutations", () => {
    expect(allowsEstatePage("MANAGER", "/settings")).toBe(false);
    expect(allowsEstatePage("MANAGER", "/wages")).toBe(true);
    expect(allowsEstateApi("MANAGER", "/api/settings/reset", "POST")).toBe(false);
    expect(allowsEstateApi("MANAGER", "/api/users", "POST")).toBe(false);
    expect(allowsEstateApi("MANAGER", "/api/users/u1", "DELETE")).toBe(false);
    expect(allowsEstateApi("MANAGER", "/api/plots", "POST")).toBe(true);
  });

  it("blocks unauthenticated record mutations even with valid session-less cookies", async () => {
    const res = await proxy(
      new NextRequest("http://localhost/api/employees/emp-1", {
        method: "DELETE",
        headers: { Cookie: `${SESSION_COOKIE}=tampered.token` },
      })
    );
    expect(res.status).toBe(401);

    const adminCookie = `${SESSION_COOKIE}=${createSession("Admin", Date.now(), "ADMIN")}`;
    const allowed = await proxy(
      new NextRequest("http://localhost/api/employees/emp-1", {
        method: "GET",
        headers: { Cookie: adminCookie },
      })
    );
    expect(allowed.status).toBe(200);
  });
});
