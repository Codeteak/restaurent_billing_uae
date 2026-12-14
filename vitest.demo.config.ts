import { defineConfig, mergeConfig } from "vitest/config";
import integration from "./vitest.integration.config";

/** Local demo scenarios (local Postgres only): npm run demo:forgot-close */
export default mergeConfig(
  integration,
  defineConfig({ test: { include: ["tests/demo/**/*.demo.ts"] } })
);
