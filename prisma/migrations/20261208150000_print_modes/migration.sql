-- AlterEnum: add USB + NETWORK print modes (Supabase / Postgres)
ALTER TYPE "PrintMode" ADD VALUE IF NOT EXISTS 'USB';
ALTER TYPE "PrintMode" ADD VALUE IF NOT EXISTS 'NETWORK';
