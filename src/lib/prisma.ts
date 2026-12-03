import { PrismaClient } from "@prisma/client";
import { getRuntimeDatabaseUrl } from "@/lib/env";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient() {
  const runtimeUrl = getRuntimeDatabaseUrl();
  return new PrismaClient({
    ...(runtimeUrl ? { datasources: { db: { url: runtimeUrl } } } : {}),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

/**
 * Serverless-safe PrismaClient singleton.
 * Kiest automatisch `DATABASE_URL_POOLED` (PgBouncer / Supavisor Transaction Mode)
 * met fallback op `DATABASE_URL` / `POSTGRES_URL`.
 */
export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
