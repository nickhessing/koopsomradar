import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * Serverless-safe PrismaClient singleton.
 * Geconfigureerd voor Supabase Supavisor / PgBouncer Transaction Mode (poort 6543)
 * via DATABASE_URL met `?pgbouncer=true&connection_limit=1`.
 */
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
