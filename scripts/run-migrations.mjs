#!/usr/bin/env node
/**
 * KoopsomRadar — Automatische SQL-migraties voor Vercel / CI / lokale deployments.
 *
 * Voert alle `.sql`-bestanden in `supabase/migrations/` op alfabetische volgorde
 * exact één keer uit en houdt toegepaste migraties bij in `_koopsomradar_migrations`.
 *
 * - Gebruikt bij voorkeur een directe PostgreSQL-verbinding (`DIRECT_URL`,
 *   `POSTGRES_URL_NON_POOLING`, `POSTGRES_URL`, `DATABASE_URL`, `DATABASE_URL_POOLED`).
 * - Slaat veilig over (exit 0) wanneer er geen PostgreSQL-URL geconfigureerd is
 *   (bijv. lokale demo-modus zonder database) of wanneer `SKIP_DB_MIGRATIONS=1`.
 * - Gebruikt `prisma db execute --file` zodat multi-statement SQL-bestanden en
 *   `DO $$ ... END $$;`-blokken zonder extra npm-dependencies foutloos draaien.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(ROOT_DIR, "supabase", "migrations");

function cleanUrl(value) {
  if (!value || typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("[PROJECT-REF]") || trimmed.includes("....")) {
    return undefined;
  }
  if (
    !trimmed.startsWith("postgres://") &&
    !trimmed.startsWith("postgresql://")
  ) {
    return undefined;
  }
  return trimmed;
}

function resolveMigrationDatabaseUrl() {
  const candidates = [
    ["DIRECT_URL", process.env.DIRECT_URL],
    ["POSTGRES_URL_NON_POOLING", process.env.POSTGRES_URL_NON_POOLING],
    ["POSTGRES_URL", process.env.POSTGRES_URL],
    ["DATABASE_URL", process.env.DATABASE_URL],
    ["DATABASE_URL_POOLED", process.env.DATABASE_URL_POOLED],
    ["PRISMA_DATABASE_URL", process.env.PRISMA_DATABASE_URL],
  ];

  for (const [name, raw] of candidates) {
    const valid = cleanUrl(raw);
    if (valid) {
      return { envName: name, url: valid };
    }
  }
  return null;
}

function withConnectTimeout(rawUrl, seconds = 30) {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("connect_timeout")) {
      parsed.searchParams.set("connect_timeout", String(seconds));
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function isTransientConnectionError(err) {
  const msg = String(err?.message ?? err ?? "");
  const code = String(err?.errorCode ?? err?.code ?? "");
  return (
    code === "P1001" ||
    code === "P1002" ||
    /Can't reach database server|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up/i.test(
      msg
    )
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry(label, fn, maxAttempts = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientConnectionError(err) || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = 2000 * Math.pow(2, attempt - 1);
      console.warn(
        `[migrations] ${label} mislukt (poging ${attempt}/${maxAttempts}, serverless DB start mogelijk op) — nieuwe poging over ${delayMs / 1000}s...`
      );
      await sleep(delayMs);
    }
  }
  throw lastErr;
}

function getPrismaBinPath() {
  const localBin = path.join(
    ROOT_DIR,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "prisma.cmd" : "prisma"
  );
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  return "npx";
}

function executeSqlFile(filePath, dbUrl) {
  const bin = getPrismaBinPath();
  const args =
    bin === "npx"
      ? ["prisma", "db", "execute", "--file", filePath, "--url", dbUrl]
      : ["db", "execute", "--file", filePath, "--url", dbUrl];

  execFileSync(bin, args, {
    cwd: ROOT_DIR,
    stdio: "inherit",
    env: process.env,
  });
}

async function main() {
  if (process.env.SKIP_DB_MIGRATIONS === "1") {
    console.log("[migrations] Overgeslagen (SKIP_DB_MIGRATIONS=1).");
    return;
  }

  if (!fs.existsSync(MIGRATIONS_DIR)) {
    console.log("[migrations] Geen map supabase/migrations gevonden.");
    return;
  }

  const resolved = resolveMigrationDatabaseUrl();
  if (!resolved) {
    console.log(
      "[migrations] Geen PostgreSQL-URL geconfigureerd — SQL-migraties overgeslagen (demo-modus)."
    );
    return;
  }

  const dbUrl = withConnectTimeout(resolved.url, 30);

  const sqlFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  if (sqlFiles.length === 0) {
    console.log("[migrations] Geen .sql migratiebestanden gevonden.");
    return;
  }

  console.log(
    `[migrations] Controleren van ${sqlFiles.length} SQL-migraties via ${resolved.envName}...`
  );

  const prisma = new PrismaClient({
    datasources: { db: { url: dbUrl } },
  });

  try {
    // 1. Zorg dat de tracking-tabel bestaat (met retry voor serverless Postgres cold starts)
    await withRetry("Verbinding maken met database", async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS _koopsomradar_migrations (
          filename TEXT PRIMARY KEY,
          checksum TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
    });

    const appliedRows = await prisma.$queryRawUnsafe(`
      SELECT filename, checksum FROM _koopsomradar_migrations ORDER BY filename ASC;
    `);
    const appliedSet = new Set(appliedRows.map((r) => String(r.filename)));

    let appliedNow = 0;

    for (const filename of sqlFiles) {
      if (appliedSet.has(filename)) {
        continue;
      }

      const fullPath = path.join(MIGRATIONS_DIR, filename);
      const content = fs.readFileSync(fullPath, "utf8");
      const checksum = crypto
        .createHash("sha256")
        .update(content)
        .digest("hex");

      console.log(`[migrations] Uitvoeren: ${filename}...`);
      await withRetry(`Migratie ${filename}`, () => executeSqlFile(fullPath, dbUrl));

      await prisma.$executeRaw`
        INSERT INTO _koopsomradar_migrations (filename, checksum)
        VALUES (${filename}, ${checksum})
        ON CONFLICT (filename) DO UPDATE SET checksum = EXCLUDED.checksum
      `;

      appliedNow++;
      console.log(`[migrations] ✓ Toegepast: ${filename}`);
    }

    if (appliedNow === 0) {
      console.log(
        `[migrations] Alle ${sqlFiles.length} migraties zijn al up-to-date.`
      );
    } else {
      console.log(
        `[migrations] Klaar: ${appliedNow} nieuwe migratie(s) toegepast.`
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("[migrations] Fout tijdens uitvoeren van SQL-migraties:", err);
  process.exit(1);
});
