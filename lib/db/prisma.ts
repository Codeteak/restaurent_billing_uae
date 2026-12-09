import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * Single PrismaClient for serverless (Vercel) + Supabase pooler.
 * Keep interactive transactions short — PgBouncer transaction mode
 * drops long-lived interactive txs (P2028). Prefer no $transaction
 * for bulk/loops (see bulkUpsertProductsAction).
 */
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    transactionOptions: {
      maxWait: 5_000,
      timeout: 15_000,
    },
  });

const firstInit = !globalForPrisma.prisma;

// Always reuse across warm serverless invocations (not only in development).
globalForPrisma.prisma = prisma;

// Start the TCP/TLS + pooler handshake at cold start so it overlaps request parsing / JWT verify.
// Skipped during `next build` (no DB needed to collect page data).
if (
  firstInit &&
  process.env.DATABASE_URL &&
  process.env.NEXT_PHASE !== "phase-production-build"
) {
  void prisma.$connect().catch(() => {
    // First query will retry and surface the real error
  });
}
