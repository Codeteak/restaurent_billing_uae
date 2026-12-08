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

// Always reuse across warm serverless invocations (not only in development).
globalForPrisma.prisma = prisma;
