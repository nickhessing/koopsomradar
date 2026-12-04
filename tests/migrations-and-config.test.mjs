import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(ROOT_DIR, "supabase", "migrations");
const PRISMA_SCHEMA_PATH = path.join(ROOT_DIR, "prisma", "schema.prisma");

function getPrismaMappedTables() {
  const schema = fs.readFileSync(PRISMA_SCHEMA_PATH, "utf8");
  const tables = new Set();
  for (const match of schema.matchAll(/@@map\("([^"]+)"\)/g)) {
    tables.add(match[1]);
  }
  return tables;
}

function getMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
}

test("SQL-migraties zijn oplopend genummerd (0001_, 0002_, ...) zonder dubbele prefix", () => {
  const files = getMigrationFiles();
  assert.ok(files.length > 0, "Geen migratiebestanden gevonden");

  const prefixes = new Set();
  for (const file of files) {
    const match = file.match(/^(\d{4})_[a-z0-9_]+\.sql$/);
    assert.ok(
      match,
      `Ongeldige bestandsnaam '${file}' — gebruik formaat NNNN_beschrijving.sql`
    );
    assert.ok(!prefixes.has(match[1]), `Dubbele migratieprefix: ${match[1]}`);
    prefixes.add(match[1]);
  }
});

test("SQL-migraties vereisen nergens de niet-beschikbare PostGIS-extensie", () => {
  const files = getMigrationFiles();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    assert.ok(
      !/CREATE\s+EXTENSION[\s\S]{0,40}\bpostgis\b/i.test(sql),
      `${file} bevat 'CREATE EXTENSION postgis', wat niet werkt op Prisma Postgres`
    );
  }
});

test("Alle tabellen in UPDATE/FROM/JOIN van SQL-migraties bestaan in het schema", () => {
  const knownTables = getPrismaMappedTables();
  // Systeem-/metadata-tabellen die in SQL of Postgres zelf bestaan
  knownTables.add("_koopsomradar_migrations");
  knownTables.add("information_schema.columns");
  knownTables.add("information_schema.tables");
  knownTables.add("pg_constraint");
  knownTables.add("pg_enum");
  knownTables.add("pg_type");
  knownTables.add("pg_extension");

  const files = getMigrationFiles();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    // Strip SQL-comments zodat voorbeelden in commentaar geen false positives geven
    const stripped = sql
      .replace(/--[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");

    // Registreer tabellen die in eerdere of huidige migraties worden aangemaakt
    for (const m of stripped.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi
    )) {
      knownTables.add(m[1].toLowerCase());
    }

    // Controleer expliciete UPDATE / FROM / JOIN tabelreferenties (negeer `FOR UPDATE USING` in RLS policies)
    const withoutRlsFor = stripped.replace(/\bFOR\s+UPDATE\b/gi, "");
    for (const m of withoutRlsFor.matchAll(
      /\b(?:UPDATE|FROM|JOIN)\s+(?:public\.)?([a-z_][a-z0-9_.]*)/gi
    )) {
      const target = m[1].toLowerCase();
      // Negeer SQL-keywords en Postgres-systeemtabellen
      if (
        target === "public" ||
        target === "lateral" ||
        target === "only" ||
        target === "set" ||
        target === "using" ||
        target.startsWith("pg_")
      ) {
        continue;
      }
      assert.ok(
        knownTables.has(target),
        `${file} verwijst naar onbekende tabel '${target}'. Bekende tabellen: ${Array.from(knownTables).join(", ")}`
      );
    }
  }
});
