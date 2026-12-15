import type { NextRequest } from "next/server";
import { publicOrigin } from "./public-origin";

export function getTrustProxyHops(): number {
  const raw = process.env.ESTATE_TRUST_PROXY_HOPS;
  if (raw === undefined || raw === "") return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10) : 0;
}

/**
 * Resolve client IP from X-Forwarded-For counting trusted proxy hops from the right.
 * Returns null when proxy trust is disabled (0 hops) or no valid IP is present.
 */
export function resolveClientIp(request: Pick<NextRequest, "headers">): string | null {
  const hops = getTrustProxyHops();
  if (hops <= 0) return null;
  const header = request.headers.get("x-forwarded-for");
  if (!header) return null;
  const parts = header
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const index = Math.max(0, parts.length - hops);
  return parts[index] || null;
}

/**
 * Resolve the effective external origin, honoring ESTATE_PUBLIC_ORIGIN first and
 * falling back to X-Forwarded-Proto / X-Forwarded-Host when behind trusted proxies.
 */
export function resolveRequestOrigin(request: NextRequest): string {
  if (process.env.ESTATE_PUBLIC_ORIGIN) {
    return publicOrigin(request.nextUrl.origin);
  }
  if (getTrustProxyHops() > 0) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const host = (request.headers.get("x-forwarded-host") || request.headers.get("host"))
      ?.split(",")[0]
      ?.trim();
    if ((proto === "https" || proto === "http") && host && /^[a-z0-9.:-]+$/i.test(host)) {
      return `${proto}://${host}`;
    }
  }
  return request.nextUrl.origin;
}

function ipv4ToInt(ip: string): number | null {
  const octets = ip.split(".");
  if (octets.length !== 4) return null;
  let value = 0;
  for (const part of octets) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

function matchesCidrOrIp(clientIp: string, entry: string): boolean {
  if (entry === "0.0.0.0/0" || entry === "::/0") return true;
  if (!entry.includes("/")) return clientIp === entry;
  const [network, prefixRaw] = entry.split("/");
  const prefix = Number(prefixRaw);
  const clientNum = ipv4ToInt(clientIp);
  const netNum = ipv4ToInt(network);
  if (clientNum === null || netNum === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return false;
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (clientNum & mask) === (netNum & mask);
}

/**
 * Enforce optional ESTATE_ALLOWED_IPS (comma or space-separated IPs/IPv4 CIDRs).
 * Returns true when ESTATE_ALLOWED_IPS is unset/empty.
 */
export function isIpAllowed(clientIp: string | null): boolean {
  const raw = process.env.ESTATE_ALLOWED_IPS?.trim();
  if (!raw) return true;
  if (!clientIp) return false;
  const normalized = clientIp.replace(/^::ffff:/i, "");
  const entries = raw.split(/[\s,]+/).filter(Boolean);
  return entries.some((entry) => matchesCidrOrIp(normalized, entry));
}
