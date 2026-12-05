#!/usr/bin/env node
/**
 * KoopsomRadar — Streaming Bulk Importer voor RVO EP-Online Energielabels.
 *
 * Laadt het officiële maandelijkse RVO totaalbestand (`vYYYYMM01_v4_csv.zip`, ~235 MB gezipt)
 * streaming en geheugenzuinig (~40 MB RAM) in de compacte `ep_energy_labels`-tabel (~65 bytes/rij).
 *
 * Voorbeelden:
 *   # Regionaal pre-loaden (aanbevolen voor kleine/starter Postgres DB — bijv. Den Haag / Wassenaar / Amsterdam):
 *   npm run data:sync:eponline -- --postcode-prefix=22,25,10
 *
 *   # Volledig Nederland inladen (~5,5 mln labels, ~450-550 MB in Postgres; aanbevolen vanaf >= 2 GB DB-plan):
 *   npm run data:sync:eponline -- --all
 *
 *   # Lokaal gedownload RVO ZIP- of CSV-bestand inlezen:
 *   npm run data:sync:eponline -- --file=/pad/naar/v20261201_v4_csv.zip --postcode-prefix=22
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PrismaClient } from "@prisma/client";
import {
  buildCsvHeaderIndex,
  parseEpOnlineCsvRow,
} from "../src/lib/ep-online/bulk-parser.ts";

const EP_ONLINE_BASE_URL =
  process.env.EP_ONLINE_API_BASE_URL?.replace(/\/+$/, "") ||
  "https://public.ep-online.nl/api/v5";

function parseArgs(argv) {
  const args = {
    postcodePrefixes: [],
    all: false,
    file: null,
    limit: null,
    batchSize: 2500,
  };
  for (const arg of argv) {
    if (arg === "--all") {
      args.all = true;
    } else if (arg.startsWith("--postcode-prefix=")) {
      args.postcodePrefixes = arg
        .slice("--postcode-prefix=".length)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    } else if (arg.startsWith("--file=")) {
      args.file = arg.slice("--file=".length).trim();
    } else if (arg.startsWith("--limit=")) {
      const n = Number.parseInt(arg.slice("--limit=".length), 10);
      if (Number.isFinite(n) && n > 0) args.limit = n;
    } else if (arg.startsWith("--batch-size=")) {
      const n = Number.parseInt(arg.slice("--batch-size=".length), 10);
      if (Number.isFinite(n) && n >= 100 && n <= 10000) args.batchSize = n;
    }
  }
  return args;
}

async function flushBatch(prisma, batchMap) {
  const items = Array.from(batchMap.values());
  batchMap.clear();
  if (items.length === 0) return 0;

  const keys = items.map((c) => c.lookupKey);
  const vbos = items.map((c) => c.bagVerblijfsobjectId ?? null);
  const pcs = items.map((c) => c.postcode ?? null);
  const hnrs = items.map((c) => c.huisnummer ?? null);
  const labels = items.map((c) => c.energielabel);
  const validTils = items.map((c) => c.geldigTot ?? null);
  const types = items.map((c) => c.woningtype ?? null);
  const regDates = items.map((c) => c.registratiedatum ?? null);

  await prisma.$executeRaw`
    INSERT INTO ep_energy_labels (
      lookup_key,
      bag_verblijfsobject_id,
      postcode,
      huisnummer,
      energielabel,
      geldig_tot,
      woningtype,
      registratiedatum,
      updated_at
    )
    SELECT
      u.lookup_key,
      u.vbo_id,
      u.postcode,
      u.huisnummer,
      u.energielabel,
      u.geldig_tot::date,
      u.woningtype,
      u.registratiedatum::date,
      NOW()
    FROM UNNEST(
      ${keys}::text[],
      ${vbos}::text[],
      ${pcs}::text[],
      ${hnrs}::text[],
      ${labels}::text[],
      ${validTils}::text[],
      ${types}::text[],
      ${regDates}::text[]
    ) AS u(
      lookup_key,
      vbo_id,
      postcode,
      huisnummer,
      energielabel,
      geldig_tot,
      woningtype,
      registratiedatum
    )
    ON CONFLICT (lookup_key) DO UPDATE SET
      bag_verblijfsobject_id = COALESCE(EXCLUDED.bag_verblijfsobject_id, ep_energy_labels.bag_verblijfsobject_id),
      postcode = COALESCE(EXCLUDED.postcode, ep_energy_labels.postcode),
      huisnummer = COALESCE(EXCLUDED.huisnummer, ep_energy_labels.huisnummer),
      energielabel = EXCLUDED.energielabel,
      geldig_tot = COALESCE(EXCLUDED.geldig_tot, ep_energy_labels.geldig_tot),
      woningtype = COALESCE(EXCLUDED.woningtype, ep_energy_labels.woningtype),
      registratiedatum = COALESCE(EXCLUDED.registratiedatum, ep_energy_labels.registratiedatum),
      updated_at = NOW()
  `;
  return items.length;
}

async function resolveInputFile(args) {
  if (args.file) {
    if (!fs.existsSync(args.file)) {
      throw new Error(`Bestand niet gevonden: ${args.file}`);
    }
    return { filePath: args.file, fileName: path.basename(args.file), tempFile: null };
  }

  const apiKey = process.env.EP_ONLINE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "EP_ONLINE_API_KEY ontbreekt. Stel EP_ONLINE_API_KEY in of geef --file=/pad/naar/csv.zip mee."
    );
  }

  console.log("[ep-bulk] Opvragen downloadinfo van laatste RVO totaalbestand (CSV)...");
  const infoRes = await fetch(
    `${EP_ONLINE_BASE_URL}/Mutatiebestand/DownloadInfo?fileType=csv`,
    {
      headers: { Authorization: apiKey, Accept: "application/json" },
    }
  );
  if (!infoRes.ok) {
    throw new Error(`RVO DownloadInfo HTTP ${infoRes.status}`);
  }
  const info = await infoRes.json();
  if (!info.downloadUrl) {
    throw new Error("Geen downloadUrl ontvangen van RVO EP-Online.");
  }

  const fileName = info.bestandsnaam || "ep_online_total_csv.zip";
  const tempFile = path.join(os.tmpdir(), `koopsomradar-${Date.now()}-${fileName}`);
  console.log(`[ep-bulk] Downloaden ${fileName} naar tijdelijk bestand...`);
  const dlRes = await fetch(info.downloadUrl);
  if (!dlRes.ok || !dlRes.body) {
    throw new Error(`Download mislukt (HTTP ${dlRes.status})`);
  }

  await pipeline(
    Readable.fromWeb(dlRes.body),
    fs.createWriteStream(tempFile)
  );
  return { filePath: tempFile, fileName, tempFile };
}

function createCsvLineStream(filePath) {
  if (filePath.toLowerCase().endsWith(".zip")) {
    // Gebruik `unzip -p` of `python3 -m zipfile` streaming voor grote 235 MB ZIP-bestanden
    const proc = spawn("unzip", ["-p", filePath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { stream: proc.stdout, cleanup: () => proc.kill() };
  }
  return { stream: fs.createReadStream(filePath, { encoding: "utf8" }), cleanup: () => {} };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.all && args.postcodePrefixes.length === 0) {
    console.log(
      "[ep-bulk] Veiligheidscheck: geef óf --postcode-prefix=22,25 (regionaal, ~15 MB) " +
        "óf --all (heel NL, ~5,5 mln rijen / ~500 MB) mee."
    );
    process.exit(1);
  }

  const dbUrl =
    process.env.DIRECT_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error("Geen DIRECT_URL / DATABASE_URL gevonden.");
  }

  const { filePath, fileName, tempFile } = await resolveInputFile(args);
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  const { stream, cleanup } = createCsvLineStream(filePath);

  let header = null;
  let scanned = 0;
  let written = 0;
  const batchMap = new Map();
  const startedAt = Date.now();

  try {
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!header) {
        header = buildCsvHeaderIndex(line);
        continue;
      }
      scanned++;
      const parsed = parseEpOnlineCsvRow(line, header, {
        postcodePrefixes: args.postcodePrefixes,
      });
      if (!parsed) continue;

      batchMap.set(parsed.lookupKey, parsed);
      if (batchMap.size >= args.batchSize) {
        written += await flushBatch(prisma, batchMap);
        if (written % 25000 === 0) {
          const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
          console.log(
            `[ep-bulk] Voortgang: ${written.toLocaleString("nl-NL")} labels opgeslagen (${scanned.toLocaleString("nl-NL")} gescand, ${sec}s)`
          );
        }
      }

      if (args.limit && written + batchMap.size >= args.limit) {
        break;
      }
    }

    if (batchMap.size > 0) {
      written += await flushBatch(prisma, batchMap);
    }

    await prisma.$executeRaw`
      INSERT INTO ep_sync_state (id, last_total_file, rows_indexed, updated_at)
      VALUES ('default', ${fileName}, (SELECT COUNT(*)::bigint FROM ep_energy_labels), NOW())
      ON CONFLICT (id) DO UPDATE SET
        last_total_file = EXCLUDED.last_total_file,
        rows_indexed = (SELECT COUNT(*)::bigint FROM ep_energy_labels),
        updated_at = NOW()
    `;

    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[ep-bulk] ✓ Klaar in ${elapsed}s: ${written.toLocaleString("nl-NL")} labels geïndexeerd uit ${fileName} (${scanned.toLocaleString("nl-NL")} rijen gescand).`
    );
  } finally {
    cleanup();
    await prisma.$disconnect();
    if (tempFile && fs.existsSync(tempFile)) {
      fs.unlinkSync(tempFile);
    }
  }
}

main().catch((err) => {
  console.error("[ep-bulk] Fout:", err.message || err);
  process.exit(1);
});
