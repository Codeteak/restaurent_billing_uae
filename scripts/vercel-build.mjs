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
console.log("NEXT_PUBLIC_SUPABASE_URL:", process.env.NEXT_PUBLIC_SUPABASE_URL || "(MISSING)");
console.log("============================================");

// Generate client (does not need DB network)
run("npx prisma generate");

// Apply migrations only when DIRECT_URL is present.
// Schema was already applied from local; this keeps future deploys in sync.
if (process.env.DIRECT_URL && process.env.DATABASE_URL) {
  run("npx prisma migrate deploy");
} else {
  console.warn(
    "\nWARNING: DATABASE_URL / DIRECT_URL missing on this Vercel environment."
  );
  console.warn(
    "Skipping migrate deploy. Set both under Vercel → Settings → Environment Variables → Production, then redeploy."
  );
}

run("npx next build");
console.log("\nVercel build completed successfully.");
