import { spawnSync } from "node:child_process";

if (process.env.VERCEL) {
  console.log("skip prisma generate on Vercel postinstall (runs in vercel-build)");
  process.exit(0);
}

const res = spawnSync("npx prisma generate", {
  stdio: "inherit",
  shell: true,
  env: process.env,
});
process.exit(res.status || (res.error ? 1 : 0));
