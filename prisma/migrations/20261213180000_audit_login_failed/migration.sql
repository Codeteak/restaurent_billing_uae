-- Wrong PIN / password attempts on the Activity page
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'LOGIN_FAILED';
