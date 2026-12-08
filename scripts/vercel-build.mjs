import { spawnSync } from "node:child_process";

function run(cmd, args) {
  console.log(`\n==> ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, { stdio: "inherit", shell: true });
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

if (!process.env.DATABASE_URL || !process.env.DIRECT_URL) {
  console.error("\nFATAL: DATABASE_URL and DIRECT_URL must be set in Vercel → Settings → Environment Variables (Production).");
  console.error("Use:");
  console.error("  DATABASE_URL=postgresql://postgres:PASSWORD@db.PROJECT.supabase.co:6543/postgres?pgbouncer=true&connection_limit=1");
  console.error("  DIRECT_URL=postgresql://postgres:PASSWORD@db.PROJECT.supabase.co:5432/postgres");
  console.error("Encode @ in password as %40");
  process.exit(1);
}

console.log("\n==> prisma generate (start)", new Date().toISOString());
run("npx", ["prisma", "generate"]);
console.log("==> prisma generate (done)", new Date().toISOString());

console.log("\n==> prisma migrate deploy (start)", new Date().toISOString());
run("npx", ["prisma", "migrate", "deploy"]);
console.log("==> prisma migrate deploy (done)", new Date().toISOString());

console.log("\n==> next build (start)", new Date().toISOString());
run("npx", ["next", "build"]);
console.log("==> next build (done)", new Date().toISOString());
