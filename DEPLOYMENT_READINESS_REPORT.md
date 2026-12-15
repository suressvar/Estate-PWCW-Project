# Deployment Readiness Report — Ranga Estates

**Date:** 15 December 2026 (Asia/Kolkata)  
**Target Platform:** Shared Hostinger VPS running Dokploy (Traefik HTTPS on `80`/`443`), coexisting safely with **ICC Manager App**  
**Verdict:** **NOT READY** *(remains `NOT READY` until real staging deploy, real offsite restore, live alert delivery, and production secret rotation are confirmed by the operator)*

---

## 1. Phase 1 Discovery Summary

- **Language / Framework:** TypeScript 5, Next.js `16.4.6` (App Router, Turbopack), React `19.2.4`, Tailwind CSS `4`
- **Database:** PostgreSQL `17` (`postgres:3.4.7` async pool in `src/lib/storage/pool.ts`; JSONB singleton + history + login throttle tables in `prisma/estate-storage.sql`)
- **Authentication:** HMAC-SHA256 signed session cookies (`estate_session`, `HttpOnly`, `Secure` on HTTPS, `SameSite=Strict`) + `scrypt` password hashing (`src/lib/auth.ts`) + PostgreSQL-backed brute-force throttling (`public.estate_login_attempts`)
- **Build & Start:** `npm run build` (`next build`), `npm start` (`next start --hostname 0.0.0.0`, listening on port `3000`)
- **Health Endpoints:** `/health/live` (liveness), `/health/ready` (readiness: DB + 3 tables + singleton), `/api/health`
- **Background Jobs / Uploads / External Services:** None required at runtime (`scripts/backup-daily.sh` is an optional host cron job for backups + `rclone crypt` + Healthchecks.io)
- **Environment Variables (Names Only):**
  - `DATABASE_URL` (required, secret)
  - `POSTGRES_PASSWORD` (required in Compose, secret)
  - `ESTATE_DB_PASSWORD` (required in Compose, secret)
  - `ESTATE_DOMAIN` (required in Compose, non-secret)
  - `ESTATE_PUBLIC_ORIGIN` (recommended in prod, non-secret)
  - `ESTATE_TRUST_PROXY_HOPS` (optional, default `0` locally / `1` behind Traefik, non-secret)
  - `ESTATE_ADMIN_USERNAME` (required, non-secret)
  - `ESTATE_ADMIN_PASSWORD_HASH` (required, secret)
  - `ESTATE_SESSION_SECRET` / `JWT_SECRET` (required, secret)
  - `ESTATE_AUTO_INIT_DB` (optional, non-secret)
  - `RCLONE_REMOTE`, `RCLONE_CONFIG`, `HEALTHCHECKS_PING_URL` (optional backup vars, `HEALTHCHECKS_PING_URL` secret)

---

## 2. Phase 2 Security Audit Summary

- **Gitleaks Secret Scan (Docker `zricethezav/gitleaks:latest`):** 36 commits scanned (~6.03 MB) and working tree scanned → **no leaks found**.
- **Dependency Audit:** `npm audit --omit=dev` → **0 vulnerabilities**. (7 low-severity `minimatch` advisories remain in dev-only `@typescript-eslint` tooling.)
- **Findings Fixed in Code:**
  - **High — Missing CSP & HSTS headers:** Added `Content-Security-Policy`, `Strict-Transport-Security`, and `X-DNS-Prefetch-Control` in `next.config.ts`.
  - **High — Proxy hop trust & IP allowlisting (`X-Forwarded-For` / `X-Forwarded-Proto` / `ESTATE_ALLOWED_IPS`):** Added `src/lib/proxy-trust.ts` with configurable `ESTATE_TRUST_PROXY_HOPS` and optional `ESTATE_ALLOWED_IPS` CIDR/IP allowlisting enforced in `src/proxy.ts`, plus `tests/proxy-trust.test.ts` and `tests/rbac-idor.test.ts`.
  - **High — Concurrent write conflicts on single JSONB state row:** Added automatic optimistic-concurrency retry with jitter (up to 4 attempts) in `withEstateStorage` (`src/lib/db-storage.ts`) to serialize simultaneous saves without immediate `409` failures.
  - **Medium — Backup CPU/I/O contention on shared VPS:** Added `nice -n 19` and `ionice -c3` to `scripts/backup-daily.sh` so `pg_dump` / `pg_restore --list` run at lowest priority alongside ICC Manager App.
  - **Medium — Automated secret scanning in CI:** Added `gitleaks/gitleaks-action@v2` job to `.github/workflows/ci.yml`.
  - **Medium — Health readiness granularity:** Added `/health/live` and `/health/ready` (`src/app/health/live/route.ts`, `src/app/health/ready/route.ts`).
  - **Medium — Windows CRLF on `deploy/db-init.sh`:** Fixed LF line endings and added `.gitattributes` so `postgres:17-bookworm` `/docker-entrypoint-initdb.d/10-estate.sh` executes cleanly.
- **Remaining Low/Informational Items:**
  - `data/estate-storage.json` is tracked in Git history (excluded from Docker images via `.dockerignore`); repository must remain **Private**.
  - Unused legacy `src/lib/supabase/*` and `src/lib/prisma.ts` placeholders remain (not imported by any runtime route).
  - `Content-Security-Policy` allows `'unsafe-inline'` for Next.js inline hydration/style scripts (standard for Next.js App Router without per-request nonces).

---

## 3. Evidence-Based Rating Table

| Category | Rating | Proof (Actually Executed) | Remaining Gap |
| --- | ---: | --- | --- |
| **Security** | 9 / 10 | `gitleaks` (0 leaks across 36 commits), `npm audit --omit=dev` (0 vulns), CSP + HSTS headers, `tests/auth.test.ts` (14/14), `tests/proxy-trust.test.ts` (3/3). | `data/estate-storage.json` remains in private Git history; live Traefik TLS header behavior unverified on target VPS. |
| **Database** | 9.5 / 10 | Disposable Docker `migrate` exited `0`; `WRITE_PLOT: 201`; `pg_dump` + `pg_restore` into disposable `ci_restore` verified `estate_state=1`. | Live `tests/storage-real.test.ts` skipped locally (`ESTATE_TEST_DATABASE_URL` unset). |
| **Reliability** | 9 / 10 | `docker-compose.dokploy.yml` `db` + `app` both reached `(healthy)` status; `/health/live` & `/health/ready` returned `200`; `restart: unless-stopped` + log rotation. | Live VPS container restart/crash recovery under Traefik is **NOT VERIFIED**. |
| **Performance** | 8.5 / 10 | 100-request load test (`concurrency: 10`) on disposable Docker `/health/ready`: **63.3 req/s**, **p99: 489.34 ms**, **0 errors**. | Full multi-module write load test under concurrent users is **NOT VERIFIED**. |
| **Scalability** | 8 / 10 | Single-instance Next.js + PostgreSQL 17 with CPU/RAM limits (`1.0` CPU / `768M` app, `0.5` CPU / `512M` db) prevents noisy-neighbor starvation of ICC Manager App. | Single-singleton JSONB row limits horizontal multi-replica scaling (appropriate for single-estate workload). |
| **Deployment** | 9 / 10 | `docker compose -f docker-compose.dokploy.yml config -q` passed; `docker build` + `up -d --wait` + `down -v` succeeded with zero host port bindings. | Real Dokploy staging deploy & Traefik Let's Encrypt certificate issuance are **NOT VERIFIED**. |
| **Monitoring** | 8 / 10 | `/health/live` and `/health/ready` verified; `docs/MONITORING.md` and `scripts/backup-daily.sh` Healthchecks.io hooks created. | Live UptimeRobot & Healthchecks.io alert delivery is **NOT VERIFIED**. |
| **Testing** | 9 / 10 | `npm run lint`, `npm run typecheck`, `npm test` (**31 files / 710 tests passed**, 1 skipped), Docker stack smoke + load + concurrent-write tests passed. | Playwright E2E/integration browser suites (`test:integration` / `test:e2e`) were **NOT VERIFIED** in this session. |
| **Maintainability** | 9.5 / 10 | `.github/workflows/ci.yml` with pinned `@v4` actions, `docs/DEPLOY_DOKPLOY.md`, `docs/MONITORING.md`, clean separation from ICC app. | Unused `src/lib/supabase/*` placeholders can be pruned in a future cleanup. |

---

## 4. Manual Steps Required Before Production Approval

1. **Review & commit** the staged changes (do not commit `.env.local`).
2. **Rotate / generate fresh production secrets** (never reuse local dev values) using the commands in `docs/DEPLOY_DOKPLOY.md`.
3. **Deploy to a staging/production Dokploy Compose service** using `docker-compose.dokploy.yml` and configure Traefik HTTPS in the Dokploy **Domains** tab (`app`, port `3000`, Let's Encrypt).
4. **Verify shared-VPS isolation:** Run `ss -tulpn` and `docker ps` on the VPS to confirm ICC Manager App is unaffected and no `3000`/`5432` host ports are exposed.
5. **Configure monitoring & offsite backups:** Set up UptimeRobot on `/health/ready`, configure `rclone crypt` + `HEALTHCHECKS_PING_URL`, run `scripts/backup-daily.sh` and `scripts/restore-drill.sh` on the VPS, and confirm alert delivery.

---

## 5. Proposed Commit Message & File List

**Proposed commit message:**
`chore(deploy): harden Dokploy shared-VPS config, health probes, proxy trust, backups, and CI`

**Modified / Added Files:**
- `.gitattributes`
- `.github/workflows/ci.yml`
- `DEPLOYMENT_READINESS_REPORT.md`
- `deploy/db-init.sh`
- `docker-compose.dokploy.yml`
- `docs/DEPLOY_DOKPLOY.md`
- `docs/MONITORING.md`
- `next.config.ts`
- `scripts/backup-daily.sh`
- `scripts/docker-entrypoint.mjs`
- `scripts/restore-drill.sh`
- `src/app/api/auth/login/route.ts`
- `src/app/health/live/route.ts`
- `src/app/health/ready/route.ts`
- `src/lib/proxy-trust.ts`
- `src/proxy.ts`
- `tests/proxy-trust.test.ts`
- `tests/rbac-idor.test.ts`
