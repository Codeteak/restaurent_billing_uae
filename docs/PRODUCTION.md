# Production Go-Live Runbook (Vercel + PostgreSQL)

Professional single-shop deployment for **Codeteak / restaurant billing UAE**.

Recommended stack:

| Layer | Service | Why |
|---|---|---|
| Git | GitHub org `Codeteak` | Separate from personal demos; PR reviews |
| CI | GitHub Actions (`.github/workflows/ci.yml`) | Lint, typecheck, tests, build on every PR/`main` |
| App host | **Vercel** (Pro if multiple shops later) | Preview + Production; Next.js native |
| Database | **Supabase** or **Neon** Postgres | Managed, pooler for serverless, free → paid path |
| Region | Vercel `bom1` (Mumbai) + Supabase `ap-south-1` | Co-located with UAE traffic; match `vercel.json` + `preferredRegion` |

This app is **one shop per deployment**. A second restaurant = new Vercel project + new database (or later multi-tenant work).

---

## 0) Separate professional Git identity (do this first)

Do **not** mix personal demo emails with company production commits.

On **this machine, for this repo only** (does not change your global git):

```powershell
cd D:\yaadro\uae\Billing
git config user.name "Codeteak"
git config user.email "your-work@codeteak.com"
```

GitHub side:

1. Own the repo under **https://github.com/Codeteak/restaurent_billing_uae** (already pushed).
2. Prefer a **company GitHub user / org SSO**, not a personal demo account for production pushes.
3. Enable branch protection on `main`: require PR + green CI before merge.

---

## 1) Create production Postgres (Supabase — recommended)

1. Sign in at [supabase.com](https://supabase.com) with the **company** GitHub/email.
2. **New project** → region closest to UAE (e.g. Mumbai / Singapore if Dubai not listed).
3. Wait until the project is healthy.
4. **Project Settings → Database**:
   - **Connection string (URI)** → **Transaction / Pooler** (port **6543**)  
     → use as `DATABASE_URL`  
     → append if missing: `?pgbouncer=true&connection_limit=1`
   - **Direct connection** (port **5432**)  
     → use as `DIRECT_URL` (Prisma migrations need this)
5. Save the DB password in a company password manager (1Password / Bitwarden).

**Neon alternative:** create a Neon project → copy pooled + direct URLs the same way.

---

## 2) Strong production secrets

Generate once and store in the password manager:

```powershell
# SESSION_SECRET (32+ random bytes, hex)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Also choose:

- `SEED_ADMIN_PASSWORD` — strong owner password (not `admin123`)
- `SEED_CASHIER_PIN` — unique 4–6 digit PINs per cashier (not `1234`)

---

## 3) Connect Vercel to GitHub

1. [vercel.com](https://vercel.com) → **Add New Project** → import `Codeteak/restaurent_billing_uae`.
2. Framework: **Next.js** (auto).
3. Root directory: `.`
4. Build command is already set in `vercel.json` → `npm run vercel-build`  
   (`prisma generate` + `next build`; **migrate is skipped on Vercel** by default — Supabase `:5432` often returns P1001 from Vercel).
5. **Do not** deploy yet — set env vars first.

### Environment variables (Production + Preview)

| Name | Example / notes | Public? |
|---|---|---|
| `DATABASE_URL` | Pooler URI `…:6543/…?pgbouncer=true&connection_limit=1` | **Secret** |
| `DIRECT_URL` | Same pooler `:6543` URI on Vercel (avoid `:5432` direct from Vercel) | **Secret** |
| `SESSION_SECRET` | 64-char hex from step 2 | **Secret** |
| `APP_TZ` | `Asia/Dubai` | OK |
| `NEXT_PUBLIC_APP_URL` | `https://your-app.vercel.app` (update after first deploy / custom domain) | Public |
| `SEED_ADMIN_PASSWORD` | Strong password (seed only) | **Secret** |
| `SEED_CASHIER_PIN` | e.g. `482913` | **Secret** |

Optional Yaadro bridge (only if used):

- `YAADRO_SHOP_ID`, `YAADRO_ADMIN_API_KEY`, `YAADRO_PYTHON_BASE_URL`, …

Never put DB passwords or `SESSION_SECRET` in `NEXT_PUBLIC_*`.

---

## 4) First deploy + seed

1. From your laptop (can reach Supabase `:5432`): `npm run db:migrate:deploy` then `npm run db:seed`.
2. Deploy from Vercel (push to `main` or **Deploy**).
3. Seed is only needed once; if already seeded, skip:

```powershell
# Temporarily point local .env to PRODUCTION URLs (do not commit)
$env:DATABASE_URL="postgresql://...pooler..."
$env:DIRECT_URL="postgresql://...direct..."
$env:SEED_ADMIN_PASSWORD="YourStrongAdminPass!"
$env:SEED_CASHIER_PIN="482913"
npm run db:seed
```

4. Open the Vercel URL → `/login` with `admin@yaadro.ae` + your strong password.
5. **Settings**: set real shop name, Arabic name, address, phone, **TRN**, paper width.
6. Change demo products / import real catalog (CSV) under **Products**.

---

## 5) Custom domain (professional)

1. Vercel → Project → **Domains** → add `pos.yourdomain.ae` (or similar).
2. Add the DNS records Vercel shows (usually CNAME).
3. Update `NEXT_PUBLIC_APP_URL` to `https://pos.yourdomain.ae` and redeploy.

---

## 6) CI/CD flow (how the team works)

```
feature branch → Pull Request → GitHub Actions CI (must pass)
       ↓
 merge to main → Vercel Production deploy
       + Preview deploy on every PR
```

Local loop:

```powershell
npm run lint
npm test
npm run verify:vat
npm run build
```

After schema changes:

```powershell
npx prisma migrate dev --name describe_change
git add prisma/migrations
# PR → CI → merge → Vercel runs prisma migrate deploy
```

**Do not** use `db push` against production after go-live.

---

## 7) Pages checklist after go-live

| URL | Who | Verify |
|---|---|---|
| `/login` | All | Admin password login works |
| `/pos` | Admin + Cashier | Catalog loads, create bill prints invoice + KOT |
| `/orders` | Admin + Cashier | Edit → revised KOT only; Return → optional receipt |
| `/products` | Admin | Create / bulk CSV / cache refresh |
| `/reports` | Admin | Today Dubai TZ; CARD / CASH / RETURNS |
| `/settings` | Admin | Shop legal name, TRN, 58/80mm |
| `/api/health` | Ops | `{ ok: true, tz: "Asia/Dubai" }` |

Demo logins after seed (change immediately):

| Role | How |
|---|---|
| Admin | `admin@yaadro.ae` + `SEED_ADMIN_PASSWORD` |
| Cashiers | PIN switch with seeded PINs |

---

## 8) Ops hygiene

- Rotate `SESSION_SECRET` only with a planned logout of all devices.
- Weekly DB backup (Supabase/Neon automatic backups on paid plans).
- Keep Preview env pointed at a **staging** database if possible (never share prod DB with previews long-term).
- Staff: no UI yet — add cashiers via seed / Prisma Studio until Staff page is built.

---

## 9) Cost (starting)

| Item | Typical start |
|---|---|
| Supabase / Neon free tier | $0 |
| Vercel Hobby | $0 (or Pro for team) |
| Custom domain | Your registrar |

Upgrade DB when connection limits or storage grow (busy dinner service).
