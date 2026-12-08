import { spawnSync } from "node:child_process";

function run(command) {
  console.log(`\n==> ${command}`);
  const res = spawnSync(command, {
    stdio: "inherit",
    shell: true,
    env: process.env,
  });
  if (res.error) {
    console.error(res.error);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}

function mask(url) {
  if (!url) return "(MISSING — set in Vercel Production env)";
  return url.replace(/:\/\/([^:]+):([^@]+)@/, "://$1:****@");
}

console.log("========== Vercel build env check ==========");
console.log("DATABASE_URL:", mask(process.env.DATABASE_URL));
console.log("DIRECT_URL  :", mask(process.env.DIRECT_URL));
console.log("SESSION_SECRET:", process.env.SESSION_SECRET ? "set" : "(MISSING)");
console.log("APP_TZ      :", process.env.APP_TZ || "(MISSING)");
console.log("============================================");

// Prisma Client generation does not need a live DB connection.
run("npx prisma generate");

/**
 * Vercel build machines often cannot reach Supabase DIRECT :5432 (IPv6 / network).
 * Migrations are applied from a developer machine:
 *   DATABASE_URL=... DIRECT_URL=... npm run db:migrate:deploy
 *
 * Set MIGRATE_ON_BUILD=1 in Vercel only if DIRECT_URL is reachable (Session pooler IPv4).
 */
if (process.env.MIGRATE_ON_BUILD === "1") {
  run("npx prisma migrate deploy");
} else {
  console.log(
    "\nSkipping prisma migrate deploy on Vercel (MIGRATE_ON_BUILD!=1)."
  );
  console.log(
    "Reason: Supabase direct :5432 is often unreachable from Vercel (P1001)."
  );
}

run("npx next build");
console.log("\nVercel build completed successfully.");
