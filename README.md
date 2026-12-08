# Yaadro Kitchen POS (UAE)

Production-oriented single-shop restaurant POS for the UAE: AED billing, 5% VAT (inclusive/exclusive), KOT + tax invoice printing, bulk catalog, and daily sales reports.

## Stack

- Next.js App Router + TypeScript + Tailwind + shadcn/ui
- Prisma + PostgreSQL (Supabase / Neon / local Docker)
- Dexie IndexedDB + in-memory catalog for zero-latency POS taps
- Web Bluetooth ESC/POS + system print fallback (58mm / 80mm)

## Quick start

### 1) Environment

Copy `.env.example` → `.env` / `.env.local` and set:

- `DATABASE_URL` / `DIRECT_URL` (Postgres)
- `SESSION_SECRET` (min 16 chars)
- `APP_TZ=Asia/Dubai`

### 2) Local Postgres (Docker)

```bash
docker compose up -d
# Postgres is exposed on localhost:5435 (avoids clashes with other local DBs)
npm run db:setup
```

### 3) Run

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Demo logins

Login page has **Shop / Admin** and **Cashier** modes.

| Mode | Credentials |
|------|-------------|
| Shop / Admin | `admin@yaadro.ae` + `SEED_ADMIN_PASSWORD` (local default `admin123`) |
| Cashier | PIN only (`SEED_CASHIER_PIN`, local default `1234`) |

Sessions: short-lived **access** JWT (15m) + **refresh** JWT (7d), rotated in middleware.

## Features

- Responsive POS (desktop split / tablet drawer / mobile cart bar)
- Customer **name OR phone** required; **CARD** default payment
- Create bill → auto Customer Tax Invoice + KOT
- Edit order → auto revised KOT; optional customer copy
- Return / void with audit logs; optional return receipt
- 80+ UAE restaurant seed products (EN + Arabic)
- Bulk CSV / XLSX / JSON upsert by SKU
- Reports: KPIs, Card vs Cash vs Returns, product ranking, CSV + Z-report

## Scripts

- `npm run dev` — development server
- `npm run build` — prisma generate + next build
- `npm test` — VAT fils engine unit tests
- `npm run db:setup` — db push + seed
- `npm run db:seed` — seed only

## Free-tier notes

- Use Supabase **pooler** URL with `?pgbouncer=true&connection_limit=1`
- Catalog sync is delta (`updatedAt > lastSync`); billing taps never hit Postgres per item
- Orders/history use cursor pagination; reports use aggregated reads

## Production (Vercel + Postgres + CI)

Full company go-live steps (separate Git email, Supabase/Neon, Vercel env, seed, domain, CI/CD):

→ **[docs/PRODUCTION.md](docs/PRODUCTION.md)**

Quick path:

1. Create Supabase/Neon project → copy **pooler** + **direct** URLs  
2. Import `Codeteak/restaurent_billing_uae` into Vercel  
3. Set env vars (`DATABASE_URL`, `DIRECT_URL`, `SESSION_SECRET`, `APP_TZ`, …)  
4. Deploy (`npm run vercel-build` runs migrations) → seed once → configure Settings/TRN  
5. Protect `main` so PRs must pass GitHub Actions CI
