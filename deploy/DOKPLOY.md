# Dokploy Deployment (Hostinger VPS)

Dokploy already runs **Traefik** on ports `80` and `443`, so do **not** use `compose.yaml` (which binds Caddy to `80`/`443`). Use either **Option A** (recommended) or **Option B** below.

---

## Option A: Dokploy Application (Dockerfile) + Dokploy PostgreSQL (Recommended)

1. **Create a PostgreSQL 17 Database** in your Dokploy project (e.g. `estate-db`), and copy its **Internal Connection URL**.
2. **Create an Application** in the same Dokploy project:
   - **Provider:** GitHub → `suressvar/Estate-PWCW-Project` → branch `main`
   - **Build Type:** `Dockerfile` (path: `Dockerfile`)
3. **Configure Domains:**
   - Add your domain (e.g. `estate.yourdomain.com`)
   - **Container Port:** `3000`
   - **HTTPS:** Enabled (Let's Encrypt)
4. **Configure Environment Variables:**
   - `DATABASE_URL` = *(Internal PostgreSQL URL from step 1)*
   - `ESTATE_PUBLIC_ORIGIN` = `https://estate.yourdomain.com` *(exact HTTPS origin, no trailing slash)*
   - `ESTATE_ADMIN_USERNAME` = `Admin`
   - `ESTATE_ADMIN_PASSWORD_HASH` = *(scrypt `salt:hash` — generate with the command below)*
   - `ESTATE_SESSION_SECRET` = *(random 96-char hex string — generate with the command below)*

   Generate `ESTATE_ADMIN_PASSWORD_HASH` and `ESTATE_SESSION_SECRET` locally with Node:
   ```bash
   node -e "const c=require('crypto'),s=c.randomBytes(16).toString('hex');console.log('ESTATE_ADMIN_PASSWORD_HASH='+s+':'+c.scryptSync('CHANGE_ME_STRONG_PASSWORD',s,64).toString('hex'));console.log('ESTATE_SESSION_SECRET='+c.randomBytes(48).toString('hex'));"
   ```
5. **Deploy:**
   - Click **Deploy**. On startup, [scripts/docker-entrypoint.mjs](../scripts/docker-entrypoint.mjs) automatically initializes the PostgreSQL tables (`prisma/estate-storage.sql`) if they do not exist yet, without overwriting existing records.
   - *(Optional)* To import an existing JSON snapshot, open the app's terminal in Dokploy and run:
     ```bash
     npm run db:migrate -- /path/to/final-estate.json
     ```
6. **Backups:**
   - Enable scheduled **Backups** on your Dokploy PostgreSQL service.

---

## Option B: Dokploy Docker Compose (`compose.dokploy.yaml`)

1. In Dokploy, create a **Compose** service pointing to GitHub `suressvar/Estate-PWCW-Project` (`main`) with **Compose Path:** `compose.dokploy.yaml`.
2. Set in **Environment**:
   - `ESTATE_DOMAIN=estate.yourdomain.com`
   - `POSTGRES_PASSWORD=<random-hex>`
   - `ESTATE_DB_PASSWORD=<random-hex>`
   - `ESTATE_ADMIN_USERNAME=Admin`
   - `ESTATE_ADMIN_PASSWORD_HASH=<salt:scrypt_hash>`
   - `ESTATE_SESSION_SECRET=<random-96-char-hex>`
3. Under **Domains**, route `https://estate.yourdomain.com` to service **`app`**, port **`3000`**.
4. Deploy.
