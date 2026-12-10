-- AlterEnum: add 56mm paper width
ALTER TYPE "PaperWidth" ADD VALUE IF NOT EXISTS 'MM_56' BEFORE 'MM_58';
