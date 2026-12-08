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
  if (!url) return "(missing)";
  return url.replace(/:\/\/([^:]+):([^@]+)@/, "://$1:****@");
}

console.log("Vercel build env check:");
console.log("  DATABASE_URL:", mask(process.env.DATABASE_URL));
console.log("  DIRECT_URL  :", mask(process.env.DIRECT_URL));
console.log("  APP_TZ      :", process.env.APP_TZ || "(missing)");
console.log(
  "  SESSION_SECRET:",
  process.env.SESSION_SECRET ? `(set, ${process.env.SESSION_SECRET.length} chars)` : "(missing)"
);
console.log("  VERCEL      :", process.env.VERCEL || "(not set)");
console.log("  NODE_VERSION:", process.version);

if (!process.env.DATABASE_URL || !process.env.DIRECT_URL) {
  console.error(
    "\nFATAL: DATABASE_URL and DIRECT_URL must be set in Vercel → Settings → Environment Variables (Production)."
  );
  console.error(
    "Use db.PROJECT.supabase.co hosts (not aws-0-*-pooler). Encode @ in password as %40."
  );
  process.exit(1);
}

// Migrations already applied from local; still run deploy so future migrations apply.
// If migrate fails, fail the build with a clear message.
run("npx prisma generate");
run("npx prisma migrate deploy");
run("npx next build");

console.log("\nVercel build completed successfully.");
