# Monitoring & Alerting — Ranga Estates

## 1. Uptime Monitoring (UptimeRobot)
- **Monitor Type:** HTTP(s)
- **URL:** `https://app2.yourdomain.com/health/ready`
- **Interval:** 1 to 5 minutes
- **Expected Status:** `HTTP 200` with keyword `"status":"ready"`
- **Liveness vs Readiness:**
  - `/health/live` (`200 {"ok":true,"status":"live"}`) — confirms the Next.js container process is responsive.
  - `/health/ready` (`200 {"ok":true,"status":"ready"}` or `503 {"ok":false,"status":"unavailable"}`) — confirms PostgreSQL connectivity, required tables (`estate_state`, `estate_reset_history`, `estate_login_attempts`), and initialized singleton storage.

## 2. Backup Monitoring (Healthchecks.io)
- Create a check in Healthchecks.io with a **24-hour period** and **2-hour grace**.
- Set `HEALTHCHECKS_PING_URL` in the backup cron environment.
- `scripts/backup-daily.sh` pings `$HEALTHCHECKS_PING_URL` after `pg_dump` + `pg_restore --list` integrity check + optional `rclone` upload succeed, and pings `$HEALTHCHECKS_PING_URL/fail` on any error.

## 3. Error Tracking (Optional Sentry)
- If desired, add `@sentry/nextjs` in a future release and set `SENTRY_DSN` via Dokploy environment variables (never commit DSNs or tokens to Git).
- In the meantime, inspect container logs via Dokploy UI or `docker compose -f docker-compose.dokploy.yml logs --tail=200 app`.

## 4. What Each Alert Means & First Response
| Alert | Meaning | Immediate Action |
| --- | --- | --- |
| UptimeRobot `/health/ready` `503` | App is up, but PostgreSQL is down, unreachable, or uninitialized. | Check `db` container health and logs (`docker compose logs db app`). |
| UptimeRobot timeout / `502` | `app` container stopped, crashed, or Traefik cannot reach port `3000`. | Check `app` container status in Dokploy and verify resource limits (`768M`). |
| Healthchecks.io missed/fail ping | Daily backup failed `pg_dump`, integrity check, or `rclone` offsite upload. | Run `scripts/backup-daily.sh` manually, inspect disk space (`df -h`), and verify `rclone` remote. |
