import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scryptSync } from "node:crypto";
import { NextRequest } from "next/server";
import { resolveClientIp, resolveRequestOrigin } from "../src/lib/proxy-trust";

const password = "Proxy-Trust-Test-Password-123!";

describe("proxy trust behind Traefik", () => {
  beforeEach(() => {
    vi.stubEnv("ESTATE_ADMIN_USERNAME", "Admin");
    vi.stubEnv("ESTATE_ADMIN_PASSWORD_HASH", `test-salt:${scryptSync(password, "test-salt", 64).toString("hex")}`);
    vi.stubEnv("ESTATE_SESSION_SECRET", "test-only-secret-with-at-least-thirty-two-characters");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("ignores X-Forwarded-For when ESTATE_TRUST_PROXY_HOPS is 0", () => {
    vi.stubEnv("ESTATE_TRUST_PROXY_HOPS", "0");
    const req = new NextRequest("http://app:3000/api/auth/login", {
      headers: { "x-forwarded-for": "198.51.100.10, 203.0.113.5" },
    });
    expect(resolveClientIp(req)).toBeNull();
  });

  it("extracts the right-most client IP according to ESTATE_TRUST_PROXY_HOPS", () => {
    vi.stubEnv("ESTATE_TRUST_PROXY_HOPS", "1");
    const req = new NextRequest("http://app:3000/api/auth/login", {
      headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.22" },
    });
    expect(resolveClientIp(req)).toBe("198.51.100.22");

    vi.stubEnv("ESTATE_TRUST_PROXY_HOPS", "2");
    expect(resolveClientIp(req)).toBe("1.2.3.4");
  });

  it("honors X-Forwarded-Proto and X-Forwarded-Host when ESTATE_PUBLIC_ORIGIN is unset and sets Secure cookies", async () => {
    vi.stubEnv("ESTATE_PUBLIC_ORIGIN", "");
    vi.stubEnv("ESTATE_TRUST_PROXY_HOPS", "1");
    vi.resetModules();

    const req = new NextRequest("http://app:3000/api/auth/login", {
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "ranga.example.com",
        "x-forwarded-for": "203.0.113.44",
      },
    });
    expect(resolveRequestOrigin(req)).toBe("https://ranga.example.com");

    const { POST } = await import("../src/app/api/auth/login/route");
    const loginRes = await POST(
      new NextRequest("http://app:3000/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://ranga.example.com",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "ranga.example.com",
          "x-forwarded-for": "203.0.113.44",
        },
        body: JSON.stringify({ username: "Admin", password }),
      })
    );
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get("set-cookie") || "";
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*SameSite=strict/i);
  });
});
