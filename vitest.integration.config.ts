import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import path from "path";

/** DB-backed calculation audit (local Postgres only — see tests/integration). */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.int.test.ts"],
    env: loadEnv("", process.cwd(), ""),
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
