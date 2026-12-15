# Deploying Ranga Estates on a Shared Dokploy VPS

This guide is for deploying **Ranga Estates** on a Hostinger VPS that already runs **Dokploy** (Traefik on ports `80`/`443`) and another production app (such as **ICC Manager App**).

---

## 1. DNS Setup
1. Open your domain DNS panel.
2. Add an **A** record for your planned subdomain (e.g., `app2.yourdomain.com`) pointing to your Hostinger VPS public IPv4 address.

---

## 2. Create a Dedicated Project & Compose Service in Dokploy
1. Log in to **Dokploy**.
2. Click **Create Project** → name it `ranga-estates` (keep it completely separate from the ICC Manager App project).
3. Inside `ranga-estates`, click **Create Service** → **Docker Compose**.
4. Connect your **Private** GitHub repository (`suressvar/Estate-PWCW-Project`), branch `main`.
5. Set **Compose Path** to `docker-compose.dokploy.yml`.

---

## 3. Environment Variables (Names Only — Generate Fresh Values)
In the Dokploy service **Environment** tab, add these variables (never reuse secrets from any other app):

| Variable | Required | How to Generate / Value |
| --- | --- | --- |
| `ESTATE_DOMAIN` | Yes | Your domain, e.g. `app2.yourdomain.com` |
| `POSTGRES_PASSWORD` | Yes | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `ESTATE_DB_PASSWORD` | Yes | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `ESTATE_SESSION_SECRET` | Yes | `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `ESTATE_ADMIN_USERNAME` | Yes | `Admin` |
| `ESTATE_ADMIN_PASSWORD_HASH` | Yes | `node -e "const c=require('crypto'),s=c.randomBytes(16).toString('hex');console.log(s+':'+c.scryptSync('YOUR_STRONG_PASSWORD',s,64).toString('hex'))"` |
| `ESTATE_TRUST_PROXY_HOPS` | Optional | `1` (1 hop: Client → Traefik → App) |

> **Tip:** Notice that only the scrypt hash (`ESTATE_ADMIN_PASSWORD_HASH`) is stored in the environment—never put your plaintext password in Dokploy env vars.

---

## 4. Dokploy Domains Tab Settings
In your Compose service → **Domains** → **Add Domain**:
- **Service Name:** `app`
- **Host:** `app2.yourdomain.com`
- **Path:** `/`
- **Container Port:** `3000`
- **HTTPS:** Enabled
- **Certificate Provider:** Let's Encrypt

---

## 5. First Deploy & Smoke Test
1. Click **Deploy** in Dokploy.
   - `db` starts on the private internal network (`ranga_private`).
   - `migrate` runs once (`node scripts/docker-entrypoint.mjs --migrate-only`) to create tables and an empty singleton if needed, then exits.
   - `app` starts and passes its `/health/ready` healthcheck.
2. Verify from your workstation:
   ```bash
   curl -fsS https://app2.yourdomain.com/health/live
   curl -fsS https://app2.yourdomain.com/health/ready
   ```
   Both should return `HTTP 200` (`"status":"live"` and `"status":"ready"`).
3. Open `https://app2.yourdomain.com/login` and sign in with `ESTATE_ADMIN_USERNAME` and the password you hashed.

---

## 6. Rollback & Troubleshooting

### Rollback
1. In Dokploy → **Deployments**, redeploy the previous working commit.
2. PostgreSQL data lives in the persistent volume `ranga_estates_postgres_data`, so app rollbacks preserve database records.

### Troubleshooting
| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| `502 Bad Gateway` | `app` still starting or failed healthcheck | Check `app` logs in Dokploy; wait ~30s for `migrate` + `app` boot. |
| `503` on `/health/ready` | DB unreachable or tables missing | Check `db` and `migrate` logs; verify `ESTATE_DB_PASSWORD` matches. |
| `403 Cross-site changes` | `ESTATE_DOMAIN` mismatch | Ensure `ESTATE_DOMAIN` matches the exact browser hostname. |
| `429 Too many sign-in attempts` | 10 failed logins locked account/IP | Wait 15 minutes or clear `estate_login_attempts` row. |

---

## 7. Shared VPS Safety Check (Confirming ICC Manager App Is Untouched)
`docker-compose.dokploy.yml` publishes **zero host ports**, sets **no `container_name`**, uses a dedicated volume (`ranga_estates_postgres_data`), and caps CPU/RAM per container. After deploying, verify on the VPS:
```bash
# Confirm ports 80/443 belong only to Traefik and no 3000/5432 ports were bound on host
ss -tulpn | grep -E ':(80|443|3000|5432)\b'
# Confirm ICC Manager App containers are still healthy and running
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
```
