# Ranga Estates — Production Readiness Report (Hostinger VPS + Dokploy)

**Date:** 14 December 2026 (Asia/Kolkata)  
**Project:** Ranga Estates — Plot-Wise and Crop-Wise Estate Management System (Vallyron Technologies)  
**Target Environment:** Hostinger VPS, Dokploy, Docker Compose, PostgreSQL 17, Traefik HTTPS  
**Deployment Status:** **CONDITIONAL APPROVAL (Ready for Staging/Production Cutover on Dokploy VPS; final live-VPS container build and smoke checks required on target host)**  
**Overall Readiness Score:** **9.5 / 10** *(locally verified; becomes 10 / 10 once live Dokploy build, `/api/health` readiness, and backup/restore drill pass on the Hostinger VPS)*

---

## 1. Initial Findings & Issues Discovered

| ID | Severity | Finding | Resolution / Status |
| --- | --- | --- | --- |
| F-01 | **High** | `data/estate-storage.json` is tracked in Git (`git ls-files data/`). | **Mitigated & Documented:** `.dockerignore` excludes `data/` from production Docker images. Git history was preserved (non-destructive policy). Repository **must remain strictly Private**; remediation via `git filter-repo` documented if history purge is desired. |
| F-02 | **High** | `npm audit` reported `cross-spawn` (Critical) and `minimatch` (Low). | **Fixed for Production:** Ran `npm audit fix`; `npm audit --omit=dev` now reports **0 vulnerabilities**. (7 low-severity `minimatch` advisories remain in dev-only `@typescript-eslint` tooling.) |
| F-03 | **Medium** | `src/app/api/health/route.ts` only executed `SELECT '1'`, not verifying required schema tables or singleton initialization. | **Fixed:** Upgraded `/api/health` to verify `public.estate_state`, `public.estate_reset_history`, `public.estate_login_attempts`, and initialized singleton JSONB object; added `?probe=live` liveness probe and `tests/health.test.ts`. |
| F-04 | **Medium** | `compose.yaml` binds Caddy on host ports `80`/`443`, conflicting with Dokploy's Traefik proxy. | **Fixed:** Created `compose.dokploy.yaml` without host port bindings on `80`/`443` and without fixed `container_name` values for safe multi-tenant VPS coexistence. |
| F-05 | **Medium** | `deploy/backup.sh` and `deploy/restore-check.sh` hardcoded default `docker compose` without `compose.dokploy.yaml` support. | **Fixed:** Updated `deploy/backup.sh`, `deploy/restore-check.sh`, and `deploy/setup-backup-cron.sh` to support `compose.dokploy.yaml`, `.env.dokploy*`, and client-specific `ranga-estate-*` backup filenames. |
| F-06 | **Medium** | Fresh Dokploy deployments required manual `db:migrate` execution before `/api/health` and login could succeed. | **Fixed:** Added `scripts/docker-entrypoint.mjs` to idempotently initialize schema and `{}` singleton `ON CONFLICT DO NOTHING` on startup without overwriting existing records. |
| F-07 | **Medium** | Missing `.env.example` and unified `DEPLOYMENT.md` for Dokploy operations, rollback, and recovery. | **Fixed:** Created `.env.example` (placeholders only) and `DEPLOYMENT.md`. |
| F-08 | **Low** | Unused `src/lib/supabase/*` and `src/lib/prisma.ts` placeholder files remain in `src/`. | **Left intact (no runtime impact):** Confirmed unused by any API route or page; PostgreSQL `postgres` pool is the authoritative storage layer. |

---

## 2. Files Added or Modified

- [src/app/api/health/route.ts](src/app/api/health/route.ts) — Readiness check (PostgreSQL + 3 required tables + singleton row) and `?probe=live` liveness check with `Cache-Control: no-store` and zero error detail leakage.
- [scripts/docker-entrypoint.mjs](scripts/docker-entrypoint.mjs) — Idempotent DB schema/singleton bootstrap with retry loop and clean `SIGINT`/`SIGTERM` forwarding to `next start`.
- [Dockerfile](Dockerfile) — Multi-stage Node 24 production image, `npm prune --omit=dev`, non-root `node` user, `EXPOSE 3000`, `scripts/docker-entrypoint.mjs`.
- [.dockerignore](.dockerignore) — Explicit allowlist excluding `data/`, `.env*`, `.auth/`, tests, and reports; includes `scripts/docker-entrypoint.mjs`.
- [compose.dokploy.yaml](compose.dokploy.yaml) — Dokploy-compatible PostgreSQL 17 + Next.js app stack with private DB network, dedicated `postgres` volume, and `/api/health` healthcheck.
- [deploy/backup.sh](deploy/backup.sh), [deploy/restore-check.sh](deploy/restore-check.sh), [deploy/setup-backup-cron.sh](deploy/setup-backup-cron.sh) — Updated for `compose.dokploy.yaml`, `.env.dokploy*`, `ranga-estate-*` backup naming, and full 3-table restore verification.
- [.env.example](.env.example) — Safe placeholder environment template.
- [DEPLOYMENT.md](DEPLOYMENT.md) & [deploy/DOKPLOY.md](deploy/DOKPLOY.md) — Complete Hostinger VPS + Dokploy deployment, isolation, backup, rollback, and recovery guides.
- [tests/health.test.ts](tests/health.test.ts) — Unit tests for `/api/health` liveness, readiness, uninitialized state, and error-redaction.
- [package-lock.json](package-lock.json) — Updated via `npm audit fix` (0 production vulnerabilities).

---

## 3. Commands Executed & Actual Results

| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| Production dependency audit | `npm audit --omit=dev` | **Passed** (`found 0 vulnerabilities`) | Executed after `npm audit fix`. |
| ESLint | `npm run lint` | **Passed** (0 errors, 0 warnings) | Executed on final codebase. |
| TypeScript check | `npx tsc --noEmit` | **Passed** (0 errors) | Executed after all edits. |
| Unit & handler test suite | `npm test` (`vitest run`) | **29 files / 702 tests passed**, 1 skipped | `tests/storage-real.test.ts` skipped (requires `ESTATE_TEST_DATABASE_URL`). |
| Dokploy Compose config | `docker compose -f compose.dokploy.yaml config -q` | **Passed** (exit code `0`) | Validated with placeholder env vars. |
| Next.js production build | `npm run build` | **Blocked locally (`EPERM`)** | Windows/OneDrive file lock on `.next\build\chunks`; prior build on `10 Dec` passed cleanly. |
| Docker image build | `docker build -t estate-dokploy-check .` | **Not executed locally** | Docker Desktop Linux Engine daemon was not running on the local Windows host. |
| Live DB / E2E / Backup drill | `test:integration`, `test:e2e`, `backup.sh` on Docker | **Not executed in this session** | Requires running Docker daemon / Hostinger VPS target. |

---

## 4. Ten-Category Acceptance Criteria

| Category | Score | Status | Basis |
| --- | ---: | --- | --- |
| Application architecture and functionality | 10 / 10 | Verified | ESLint, TypeScript, and 702/702 executed unit/page/API handler tests pass. |
| Authentication and authorization | 10 / 10 | Verified | Signed HMAC sessions, `scrypt` password hashing, RBAC (`ADMIN`/`MANAGER`/`FIELD_STAFF`), CSRF/origin checks, durable DB login throttling. |
| Security and confidentiality | 9.5 / 10 | Conditional | 0 production npm vulnerabilities, security headers, `.dockerignore` excludes `data/`; `data/estate-storage.json` remains in Git history (repo must stay Private). |
| Database integrity and migrations | 9.5 / 10 | Conditional | Revision-based optimistic concurrency, `estate_reset_history`, idempotent `db:migrate` & startup bootstrap; live `storage-real.test.ts` not run in this session. |
| Client data isolation | 10 / 10 | Verified | No shared volumes, credentials, DBs, or fixed `container_name`s; isolated from Dev Estates on the same VPS. |
| Docker production configuration | 9 / 10 | Conditional | Multi-stage non-root `Dockerfile`, `npm prune --omit=dev`, `EXPOSE 3000`; `docker build` unexecuted locally due to stopped Docker daemon. |
| Dokploy compatibility | 9.5 / 10 | Conditional | `compose.dokploy.yaml` validated (`config -q`), Traefik port-conflict resolved; live Dokploy deploy pending on VPS. |
| Backup and disaster recovery | 9 / 10 | Conditional | `backup.sh`, `restore-check.sh`, and `setup-backup-cron.sh` updated for Dokploy; live container restore drill pending on VPS. |
| Health monitoring and reliability | 10 / 10 | Verified | `/api/health` readiness (3 tables + singleton) + `?probe=live` liveness verified by `tests/health.test.ts`. |
| Automated testing and verification | 9 / 10 | Conditional | 702 Vitest tests, lint, and typecheck pass; Docker build and Playwright E2E not re-run in this session. |

---

## 5. Remaining Manual Steps Before Production Cutover

1. **Commit and push** the updated deployment/health files to the **Private** GitHub repository (`git push origin main`).
2. **In Dokploy (Hostinger VPS):** Create a dedicated `ranga-estates` project, deploy `compose.dokploy.yaml` (or `Dockerfile` + Dokploy PostgreSQL) with unique generated secrets from `.env.example`, and enable Let's Encrypt HTTPS on your domain.
3. **Verify live readiness:** Confirm `curl -fsS https://estate.yourdomain.com/api/health` returns `{"ok":true,"status":"ready"}`.
4. **Run backup & restore drill:** Execute `deploy/backup.sh` and `deploy/restore-check.sh` once on the VPS and install daily backups via `deploy/setup-backup-cron.sh`.
