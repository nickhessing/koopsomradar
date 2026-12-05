#!/usr/bin/env node
/**
 * KoopsomRadar — Integratietest voor SQL-migraties & Prisma-schema tegen échte kale PostgreSQL 16.
 *
 * Waarom dit bestaat (industrie-standaard "Ephemeral Postgres Migration Test"):
 * - Draait exact dezelfde kale PostgreSQL 16-engine als Vercel / Prisma Postgres (zonder PostGIS!).
 * - Voert alle `supabase/migrations/*.sql` twee keer uit (fresh install + idempotentie-herhaling).
 * - Controleert elk Prisma-model (`prisma/schema.prisma`) tegen de werkelijke DB-tabellen & kolommen.
 * - Verifieert functioneel dat 0008_cleanup_ping_dates.sql alleen vervuilde ping-datums opruimt
 *   en ontgrendelde koopsommen onaangeroerd laat.
 *
 * Gebruik:
 * - In CI (GitHub Actions): geef `TEST_DATABASE_URL` mee (postgres:16-alpine service container).
 * - Lokaal (met Docker): laat `TEST_DATABASE_URL` leeg; het script start en verwijdert automatisch
 *   een tijdelijke `postgres:16-alpine` Docker-container.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(ROOT_DIR, "supabase", "migrations");

function getPrismaBinPath() {
  const localBin = path.join(
    ROOT_DIR,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "prisma.cmd" : "prisma"
  );
  return fs.existsSync(localBin) ? localBin : "npx";
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 55432;
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForPostgres(dbUrl, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    const client = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    try {
      await client.$queryRawUnsafe("SELECT 1");
      await client.$disconnect();
      return;
    } catch (err) {
      lastErr = err;
      await client.$disconnect().catch(() => {});
      await sleep(500);
    }
  }
  throw new Error(
    `PostgreSQL niet bereikbaar binnen ${timeoutMs}ms: ${lastErr?.message ?? lastErr}`
  );
}

function startEphemeralPostgres(port) {
  const containerName = `koopsomradar-pg-test-${Date.now()}`;
  console.log(
    `[db-test] Start tijdelijke kale PostgreSQL 16 container (${containerName} op poort ${port})...`
  );
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "-d",
      "--name",
      containerName,
      "-e",
      "POSTGRES_USER=postgres",
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-e",
      "POSTGRES_DB=koopsomradar_test",
      "-p",
      `127.0.0.1:${port}:5432`,
      "postgres:16-alpine",
    ],
    { cwd: ROOT_DIR, stdio: "inherit" }
  );
  return {
    containerName,
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/koopsomradar_test?schema=public`,
  };
}

function stopContainer(containerName) {
  if (!containerName) return;
  try {
    execFileSync("docker", ["rm", "-f", containerName], {
      cwd: ROOT_DIR,
      stdio: "ignore",
    });
    console.log(`[db-test] Tijdelijke container ${containerName} opgeruimd.`);
  } catch {
    // Container was mogelijk al gestopt
  }
}

function runMigrationRunner(dbUrl) {
  execFileSync(process.execPath, [path.join(ROOT_DIR, "scripts", "run-migrations.mjs")], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    env: {
      ...process.env,
      DIRECT_URL: dbUrl,
      POSTGRES_URL: dbUrl,
      DATABASE_URL: dbUrl,
      SKIP_DB_MIGRATIONS: "0",
    },
  });
}

function executeSqlDirect(filePath, dbUrl) {
  const bin = getPrismaBinPath();
  const args =
    bin === "npx"
      ? ["prisma", "db", "execute", "--file", filePath, "--url", dbUrl]
      : ["db", "execute", "--file", filePath, "--url", dbUrl];
  execFileSync(bin, args, { cwd: ROOT_DIR, stdio: "inherit", env: process.env });
}

async function runSchemaAndBehaviorChecks(dbUrl) {
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    console.log("[db-test] 3/4 Controleren van alle Prisma-modellen & kolommen...");

    // Lees elk Prisma-model uit — faalt direct bij ontbrekende tabel/kolom of type-mismatch
    await Promise.all([
      prisma.user.findMany({ take: 1 }),
      prisma.billingProfile.findMany({ take: 1 }),
      prisma.invoice.findMany({ take: 1 }),
      prisma.parcel.findMany({ take: 1 }),
      prisma.parcelWozHistory.findMany({ take: 1 }),
      prisma.parcelSourceState.findMany({ take: 1 }),
      prisma.parcelEvent.findMany({ take: 1 }),
      prisma.parcelPriceHistory.findMany({ take: 1 }),
      prisma.userParcelUnlock.findMany({ take: 1 }),
      prisma.followedParcel.findMany({ take: 1 }),
      prisma.followedArea.findMany({ take: 1 }),
      prisma.creditTransaction.findMany({ take: 1 }),
      prisma.notification.findMany({ take: 1 }),
      prisma.notificationPreference.findMany({ take: 1 }),
      prisma.notificationDelivery.findMany({ take: 1 }),
      prisma.pipelineRun.findMany({ take: 1 }),
      prisma.epEnergyLabel.findMany({ take: 1 }),
      prisma.epSyncState.findMany({ take: 1 }),
    ]);

    console.log("[db-test] 4/4 Functionele rooktest (centroids, straat-gebied & 0008 cleanup)...");

    // Maak testgebruiker aan
    const user = await prisma.user.create({
      data: {
        email: "ci-smoke@koopsomradar.nl",
        name: "CI Smoke Test",
        creditsBalance: 25,
        subscriptionTier: "pro",
      },
    });

    // Test 0007_street_area_level.sql: 'straat' moet geaccepteerd worden in followed_areas
    const streetArea = await prisma.followedArea.create({
      data: {
        userId: user.id,
        areaCode: "STR-1012JS-DAM",
        areaLevel: "straat",
        name: "Dam",
        subtitle: "Amsterdam",
        centroidLng: 4.8937,
        centroidLat: 52.3733,
        bboxJson: [4.89, 52.37, 4.9, 52.38],
        statsJson: { woningvoorraad: 12 },
      },
    });
    assert.equal(streetArea.areaLevel, "straat");

    const now = new Date();
    const todayDate = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );

    // Perceel A: NIET ontgrendeld, met vervuilde ping-datum (= vandaag)
    const poisonedParcel = await prisma.parcel.create({
      data: {
        kadastraleAanduiding: "TST01-A-100",
        bagAdres: "Teststraat 1, 1012JS Amsterdam",
        centroidX: 544764.2,
        centroidY: 6867782.4,
        latestTransactiedatum: todayDate,
        lastCheckedAt: now,
        omschrijving:
          "Teststraat 1 (TST01-A-100) is een tussenwoning uit 1930. Laatste geregistreerde verkoopdatum: 4 dec 2026.",
      },
    });

    // Perceel B: WEL ontgrendeld (user_parcel_unlocks + parcel_price_history) met dezelfde datum
    const unlockedParcel = await prisma.parcel.create({
      data: {
        kadastraleAanduiding: "TST01-A-200",
        bagAdres: "Teststraat 2, 1012JS Amsterdam",
        centroidX: 544780.0,
        centroidY: 6867790.0,
        latestKoopsom: BigInt(45000000),
        latestTransactiedatum: todayDate,
        lastCheckedAt: now,
        omschrijving:
          "Teststraat 2 (TST01-A-200) is een hoekwoning uit 1930. Laatste geregistreerde verkoopdatum: 4 dec 2026.",
      },
    });

    const priceHistory = await prisma.parcelPriceHistory.create({
      data: {
        parcelId: unlockedParcel.id,
        koopsom: BigInt(45000000),
        transactiedatum: todayDate,
        rechtensituatieDatum: todayDate,
      },
    });

    await prisma.userParcelUnlock.create({
      data: {
        userId: user.id,
        parcelId: unlockedParcel.id,
        priceHistoryId: priceHistory.id,
      },
    });

    // Voer 0008_cleanup_ping_dates.sql expliciet uit op de testdata
    executeSqlDirect(
      path.join(MIGRATIONS_DIR, "0008_cleanup_ping_dates.sql"),
      dbUrl
    );

    const afterPoisoned = await prisma.parcel.findUniqueOrThrow({
      where: { id: poisonedParcel.id },
    });
    const afterUnlocked = await prisma.parcel.findUniqueOrThrow({
      where: { id: unlockedParcel.id },
    });

    assert.equal(
      afterPoisoned.latestTransactiedatum,
      null,
      "Niet-ontgrendelde ping-datum moet opgeschoond zijn naar NULL"
    );
    assert.equal(
      afterPoisoned.omschrijving,
      "Teststraat 1 (TST01-A-100) is een tussenwoning uit 1930.",
      "Verouderde verkoopdatum-zin in omschrijving moet opgeschoond zijn"
    );
    assert.notEqual(
      afterUnlocked.latestTransactiedatum,
      null,
      "Ontgrendelde transactiedatum mag NIET verwijderd worden door 0008"
    );

    // Test 0011_parcel_woz_history.sql: meerjarige WOZ-historie + ophaaldatum opslaan & uitlezen
    await prisma.parcelWozHistory.createMany({
      data: [
        {
          parcelId: unlockedParcel.id,
          peildatum: new Date("2023-01-01T00:00:00Z"),
          wozWaardeEuro: 455000,
          fetchedAt: now,
        },
        {
          parcelId: unlockedParcel.id,
          peildatum: new Date("2024-01-01T00:00:00Z"),
          wozWaardeEuro: 478000,
          fetchedAt: now,
        },
        {
          parcelId: unlockedParcel.id,
          peildatum: new Date("2025-01-01T00:00:00Z"),
          wozWaardeEuro: 501000,
          fetchedAt: now,
        },
      ],
    });
    const wozRows = await prisma.parcelWozHistory.findMany({
      where: { parcelId: unlockedParcel.id },
      orderBy: { peildatum: "asc" },
    });
    assert.equal(wozRows.length, 3, "Alle 3 WOZ-peiljaren moeten opgeslagen zijn");
    assert.equal(wozRows[0].wozWaardeEuro, 455000);
    assert.equal(wozRows[2].wozWaardeEuro, 501000);
    assert.ok(wozRows[2].fetchedAt instanceof Date, "WOZ fetchedAt moet opgeslagen zijn");

    console.log("[db-test] ✓ Alle schema-, migratie- en rooktests geslaagd!");
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  let dbUrl = process.env.TEST_DATABASE_URL || process.env.CI_DATABASE_URL || "";
  let startedContainer = null;

  try {
    if (!dbUrl) {
      const port = await getFreePort();
      const started = startEphemeralPostgres(port);
      startedContainer = started.containerName;
      dbUrl = started.url;
    }

    await waitForPostgres(dbUrl);

    console.log("[db-test] 1/4 Uitvoeren van alle SQL-migraties op een lege kale PostgreSQL 16 DB...");
    runMigrationRunner(dbUrl);

    console.log("[db-test] 2/4 Idempotentie-test (tweede run + directe heruitvoering per .sql-bestand)...");
    runMigrationRunner(dbUrl);
    const sqlFiles = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));
    for (const file of sqlFiles) {
      executeSqlDirect(path.join(MIGRATIONS_DIR, file), dbUrl);
    }

    await runSchemaAndBehaviorChecks(dbUrl);
  } finally {
    stopContainer(startedContainer);
  }
}

main().catch((err) => {
  console.error("[db-test] MISLUKT:", err);
  process.exit(1);
});
