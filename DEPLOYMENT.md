# Ranga Estates — Production Deployment Guide (Hostinger VPS + Dokploy)

This guide covers deploying **Ranga Estates** on a **Hostinger VPS** using **Dokploy**, **Docker Compose**, **PostgreSQL 17**, and **Traefik** with HTTPS, while keeping client data isolated from other applications (such as Dev Estates) on the same VPS.

---

## 1. Hostinger VPS Prerequisites

- **Plan:** Hostinger KVM VPS (recommended minimum for Ranga Estates alone: **2 vCPU, 4 GB RAM, 40 GB NVMe SSD**; if co-hosting with other apps like Dev Estates, **4 vCPU, 8 GB RAM** is recommended).
- **OS:** Ubuntu 22.04 / 24.04 LTS with Docker Engine and Docker Compose v2.
- **Firewall:** Allow inbound TCP `22` (SSH, restricted to admin IPs if possible), `80` (HTTP redirect), and `443` (HTTPS). Do **not** expose PostgreSQL (`5432`) publicly.
- **Dokploy:** Installed and managing Traefik on ports `80` and `443`.

---

## 2. Private Git Repository Configuration

> **Important:** Because `data/estate-storage.json` is tracked in Git history, the repository **must remain private** and must never be made public or connected to untrusted third-party CI services.

1. In GitHub, verify repository visibility is **Private**.
2. In Dokploy → **Git** / **GitHub App**, authorize access **only** to `suressvar/Estate-PWCW-Project` (branch `main`).

---

## 3. Dokploy Project Creation & Isolation

To guarantee complete isolation from Dev Estates or any other client deployment on the same VPS:

1. Create a **dedicated Dokploy Project** named `ranga-estates` (separate from `dev-estates`).
2. Never share `DATABASE_URL`, `POSTGRES_PASSWORD`, `ESTATE_DB_PASSWORD`, `ESTATE_SESSION_SECRET`, or Docker volumes across projects.
3. Both [compose.dokploy.yaml](compose.dokploy.yaml) and Dokploy's Application mode avoid hardcoded `container_name` values and host port bindings on PostgreSQL.

---

## 4. Deployment Option A: Dokploy Compose (`compose.dokploy.yaml`) — Recommended

1. In the `ranga-estates` Dokploy project, create a **Compose** service:
   - **Repository:** `suressvar/Estate-PWCW-Project`
   - **Branch:** `main`
   - **Compose Path:** `compose.dokploy.yaml`
2. Configure **Environment Variables** in Dokploy (use `.env.example` as a reference; generate fresh secrets with Node):
   ```bash
   node -e "const c=require('crypto'),s=c.randomBytes(16).toString('hex');console.log('POSTGRES_PASSWORD='+c.randomBytes(32).toString('hex'));console.log('ESTATE_DB_PASSWORD='+c.randomBytes(32).toString('hex'));console.log('ESTATE_SESSION_SECRET='+c.randomBytes(48).toString('hex'));console.log('ESTATE_ADMIN_PASSWORD_HASH='+s+':'+c.scryptSync('CHANGE_ME_STRONG_PASSWORD',s,64).toString('hex'));"
   ```
   Set in Dokploy:
   - `ESTATE_DOMAIN=estate.yourdomain.com`
   - `ESTATE_ADMIN_USERNAME=Admin`
   - `POSTGRES_PASSWORD=<generated>`
   - `ESTATE_DB_PASSWORD=<generated>`
   - `ESTATE_ADMIN_PASSWORD_HASH=<generated>`
   - `ESTATE_SESSION_SECRET=<generated>`
3. Configure **Domain & HTTPS**:
   - In Dokploy → **Domains**, add `estate.yourdomain.com`.
   - **Service Name:** `app`
   - **Container Port:** `3000`
   - **HTTPS:** Enabled (**Let's Encrypt** via Traefik).
4. Point your domain's DNS `A` record to the Hostinger VPS public IP.
5. Click **Deploy**.

---

## 5. Deployment Option B: Dokploy Application (`Dockerfile`) + Dokploy PostgreSQL

1. Create a **PostgreSQL 17** database in the `ranga-estates` project and copy its **Internal Connection URL**.
2. Create an **Application** (`Dockerfile`, branch `main`), set **Container Port** to `3000`, and enable **HTTPS (Let's Encrypt)**.
3. Set `DATABASE_URL`, `ESTATE_PUBLIC_ORIGIN=https://estate.yourdomain.com`, `ESTATE_ADMIN_USERNAME`, `ESTATE_ADMIN_PASSWORD_HASH`, and `ESTATE_SESSION_SECRET`.
4. Click **Deploy**.

---

## 6. Database Initialization & Authorized Data Import

- On first container startup, [scripts/docker-entrypoint.mjs](scripts/docker-entrypoint.mjs) connects to PostgreSQL, creates `public.estate_state`, `public.estate_reset_history`, and `public.estate_login_attempts` (using `CREATE TABLE IF NOT EXISTS`), and inserts an empty `{}` singleton row `ON CONFLICT DO NOTHING`. **Existing data is never overwritten.**
- **To import existing authorized Ranga Estates records** into a fresh database:
  1. Transfer the approved JSON snapshot privately to the VPS over SCP/SSH (`chmod 600 /private/ranga-final.json`).
  2. Before or after starting `db` (while `estate_state` has no conflicting records), run:
     ```bash
     docker compose -f compose.dokploy.yaml --env-file .env.dokploy run --rm -T app npm run db:migrate -- /dev/stdin < /private/ranga-final.json
     ```
  3. `migrate-estate-postgres.mjs` verifies an exact JSONB match and aborts if PostgreSQL already contains different records.

---

## 7. Health Verification

After deployment, verify both liveness and readiness:

```bash
# Liveness (process up, returns {"ok":true,"status":"live"})
curl -fsS https://estate.yourdomain.com/api/health?probe=live

# Readiness (DB connected, all 3 tables exist, singleton initialized)
curl -fsS https://estate.yourdomain.com/api/health
```

Expected readiness response (`HTTP 200`): `{"ok":true,"status":"ready"}`.

---

## 8. Backup Scheduling & Restore Verification

1. Store your Dokploy compose env file privately on the VPS (e.g., `.env.dokploy` with `chmod 600`).
2. Test an immediate backup and disposable-database restore check:
   ```bash
   umask 077
   mkdir -p "$HOME/ranga-estate-backups"
   bash deploy/backup.sh .env.dokploy "$HOME/ranga-estate-backups/ranga-initial.dump" compose.dokploy.yaml
   bash deploy/restore-check.sh .env.dokploy "$HOME/ranga-estate-backups/ranga-initial.dump" compose.dokploy.yaml
   ```
3. Install the automated daily cron job (2:00 AM UTC, 30-day retention):
   ```bash
   bash deploy/setup-backup-cron.sh .env.dokploy "$HOME/ranga-estate-backups" 30
   ```
4. Copy backups off-VPS to encrypted object storage (e.g., S3/R2/Backblaze) on a schedule.

---

## 9. CI/CD (GitHub Actions → Dokploy)

The workflow in [.github/workflows/ci-cd.yml](.github/workflows/ci-cd.yml) runs automatically on every push and pull request to `main`:

1. **`verify`:** `npm ci`, `npm audit --omit=dev --audit-level=high`, `npm run lint`, `npm run typecheck`, `npm run build`, and `npm test`.
2. **`docker`:** Validates `compose.dokploy.yaml`, builds the production Docker image, boots it against PostgreSQL 17, and verifies `/api/health` returns `{"ok":true,"status":"ready"}`.
3. **`deploy`:** On `push` to `main` (after both `verify` and `docker` pass), triggers Dokploy via `DOKPLOY_WEBHOOK_URL`.

To enable automatic deployment:
1. In Dokploy, open your Ranga Estates service → **Deployments** / **Webhook URL** and copy the webhook URL.
2. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**.
3. Create secret **`DOKPLOY_WEBHOOK_URL`** with that webhook URL.

---

## 10. Updating, Rolling Back & Emergency Recovery

- **Updating the application:**
  1. Take a pre-update backup (`bash deploy/backup.sh .env.dokploy ...`).
  2. Push tested changes to `main` and trigger **Redeploy** in Dokploy.
  3. Verify `https://estate.yourdomain.com/api/health` returns `200` and test HTTPS sign-in.
- **Rolling back a failed deployment:**
  1. In Dokploy, redeploy the previous working Git commit/image tag.
  2. Because PostgreSQL uses a persistent Docker volume (`postgres`), database records remain intact across app rollbacks.
- **Emergency database recovery:**
  1. Stop the `app` service so no writes occur: `docker compose -f compose.dokploy.yaml --env-file .env.dokploy stop app`
  2. Verify the backup archive first with `bash deploy/restore-check.sh ...`.
  3. Restore into a fresh database or clean target database using `pg_restore --clean --if-exists --exit-on-error --dbname=estate < /private/path/ranga-estate.dump`.
  4. Start `app`: `docker compose -f compose.dokploy.yaml --env-file .env.dokploy up -d app`

---

## 11. Troubleshooting

- **`503` on `/api/health`:** PostgreSQL is unreachable, still starting, or `estate_state` is uninitialized. Check `docker compose logs db app`.
- **`503 The application origin is misconfigured.`:** `ESTATE_PUBLIC_ORIGIN` does not match `https://estate.yourdomain.com` or includes a path/trailing slash.
- **Cannot sign in (`403 Cross-site changes are not allowed.`):** `ESTATE_PUBLIC_ORIGIN` protocol/domain mismatch with the browser URL behind Traefik.
- **Login returns `429 Too many sign-in attempts.`:** 10 failed attempts locked the username in `public.estate_login_attempts` for 15 minutes.
