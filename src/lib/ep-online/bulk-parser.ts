import { inflateRawSync } from "node:zlib";

export interface EpBulkLabelRecord {
  lookupKey: string;
  bagVerblijfsobjectId: string | null;
  postcode: string | null;
  huisnummer: string | null;
  energielabel: string;
  geldigTot: string | null;
  woningtype: string | null;
  registratiedatum: string | null;
}

export interface EpDailyMutationRecord {
  action: "upsert" | "delete";
  seqNumber: number | null;
  lookupKey: string;
  bagVerblijfsobjectId: string | null;
  postcode: string | null;
  huisnummer: string | null;
  energielabel: string | null;
  geldigTot: string | null;
  woningtype: string | null;
  registratiedatum: string | null;
}

export function normalizeEpPostcode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  return /^[1-9]\d{3}[A-Z]{2}$/.test(cleaned) ? cleaned : null;
}

export function normalizeEpHuisnummer(
  huisnummer: string | null | undefined,
  huisletter?: string | null,
  toevoeging?: string | null
): string | null {
  const num = (huisnummer ?? "").trim().replace(/\s+/g, "");
  if (!num || !/^\d{1,5}[A-Za-z0-9-]*$/.test(num)) return null;
  const letter = (huisletter ?? "").trim().toUpperCase().replace(/\s+/g, "");
  const toev = (toevoeging ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return `${num}${letter}${toev}`.toUpperCase();
}

export function normalizeEpEnergyClass(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  return /^(A\+{0,5}|[B-G])$/.test(cleaned) ? cleaned : null;
}

export function normalizeEpIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const nl = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (nl) return `${nl[3]}-${nl[2]}-${nl[1]}`;
  return null;
}

export function normalizeEpWoningtype(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower.includes("vrijstaand")) return "Vrijstaande woning";
  if (lower.includes("twee") && lower.includes("kap")) {
    return "Twee-onder-een-kapwoning";
  }
  if (lower.includes("hoek")) return "Hoekwoning";
  if (lower.includes("tussen") || lower.includes("rij")) return "Tussenwoning";
  if (
    lower.includes("appartement") ||
    lower.includes("flat") ||
    lower.includes("galerij") ||
    lower.includes("portiek") ||
    lower.includes("maisonnette")
  ) {
    return "Appartement";
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function buildEpLookupKey(params: {
  bagVerblijfsobjectId: string | null;
  postcode: string | null;
  huisnummer: string | null;
}): string | null {
  if (params.bagVerblijfsobjectId && /^\d{16}$/.test(params.bagVerblijfsobjectId)) {
    return `vbo:${params.bagVerblijfsobjectId}`;
  }
  if (params.postcode && params.huisnummer) {
    return `addr:${params.postcode}-${params.huisnummer}`;
  }
  return null;
}

/**
 * Lichtgewicht, zero-dependency PKZIP-extractor voor de kleine dagelijkse
 * RVO EP-Online mutatiebestanden (`dYYYYMMDD_v4.zip`, ~350 KB).
 * Gebruikt de Central Directory (EOCD) zodat ook ZIP-bestanden met data-descriptor
 * (bit 3) betrouwbaar worden uitgepakt via Node's ingebouwde `zlib.inflateRawSync`.
 */
export function extractFirstTextEntryFromZipBuffer(zipBuffer: Buffer): {
  fileName: string;
  content: string;
} {
  if (zipBuffer.length < 22) {
    throw new Error("Ongeldig ZIP-bestand (te klein)");
  }

  // Zoek End of Central Directory (signature 0x06054b50) achteraan het bestand
  const searchStart = Math.max(0, zipBuffer.length - 65_557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= searchStart; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("ZIP End-of-Central-Directory niet gevonden");
  }

  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const cdEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  if (cdEntries === 0 || cdOffset >= zipBuffer.length) {
    throw new Error("ZIP-archief bevat geen bestanden");
  }

  // Lees eerste niet-directory entry uit Central Directory (signature 0x02014b50)
  let ptr = cdOffset;
  for (let idx = 0; idx < cdEntries && ptr + 46 <= zipBuffer.length; idx++) {
    if (zipBuffer.readUInt32LE(ptr) !== 0x02014b50) break;

    const compressionMethod = zipBuffer.readUInt16LE(ptr + 10);
    const compressedSize = zipBuffer.readUInt32LE(ptr + 20);
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);
    const fileName = zipBuffer.toString("utf8", ptr + 46, ptr + 46 + nameLen);

    ptr += 46 + nameLen + extraLen + commentLen;
    if (fileName.endsWith("/")) continue;

    if (
      localHeaderOffset + 30 > zipBuffer.length ||
      zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error("Ongeldige lokale ZIP-header");
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    let uncompressed: Buffer;
    if (compressionMethod === 0) {
      uncompressed = slice;
    } else if (compressionMethod === 8) {
      uncompressed = inflateRawSync(slice);
    } else {
      throw new Error(`Niet-ondersteunde ZIP-compressie: ${compressionMethod}`);
    }

    return {
      fileName,
      content: uncompressed.toString("utf8").replace(/^\uFEFF/, ""),
    };
  }

  throw new Error("Geen leesbaar databestand gevonden in ZIP-archief");
}

function readXmlTag(block: string, tagNames: string[]): string | null {
  for (const tag of tagNames) {
    const regex = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, "i");
    const m = block.match(regex);
    if (m && m[1].trim().length > 0) {
      return decodeXmlEntities(m[1].trim());
    }
  }
  return null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Parst het officiële dagelijkse RVO EP-Online mutatiebestand (`dYYYYMMDD.dx` XML).
 * Ondersteunt zowel v4-tagnamen (`Pand_energieklasse`, `Pand_bagverblijfsobjectid`,
 * `Meting_geldig_tot`) als v5/camelCase varianten, en filtert privé-labels (`is_prive=1`).
 */
export function parseEpOnlineMutationXml(xmlText: string): {
  mutations: EpDailyMutationRecord[];
  maxSeqNumber: number | null;
} {
  const mutations: EpDailyMutationRecord[] = [];
  let maxSeqNumber: number | null = null;

  // Match elk <Pandcertificaat>...</Pandcertificaat> of <Mutatie>...</Mutatie> blok
  const blockRegex =
    /<(?:Pandcertificaat|Mutatie|PandEnergielabel)\b[^>]*>([\s\S]*?)<\/(?:Pandcertificaat|Mutatie|PandEnergielabel)>/gi;

  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(xmlText)) !== null) {
    const block = match[1];

    // Respecteer RVO privacy-indicator (1 = privé, mag niet publiek getoond worden)
    const isPrivate = readXmlTag(block, [
      "Pand_energielabel_is_prive",
      "IsPrive",
    ]);
    if (isPrivate === "1" || isPrivate?.toLowerCase() === "true") {
      continue;
    }

    const seqRaw = readXmlTag(block, [
      "Mutatievolgnummer",
      "Volgnummer",
      "Mutatie_volgnummer",
    ]);
    const seqNumber = seqRaw ? Number.parseInt(seqRaw, 10) : null;
    if (seqNumber != null && Number.isFinite(seqNumber)) {
      maxSeqNumber =
        maxSeqNumber == null ? seqNumber : Math.max(maxSeqNumber, seqNumber);
    }

    const stuurcode = readXmlTag(block, ["Stuurcode", "Mutatie_stuurcode"]);
    const action: "upsert" | "delete" = stuurcode === "2" ? "delete" : "upsert";

    const vboRaw = readXmlTag(block, [
      "Pand_bagverblijfsobjectid",
      "BAGVerblijfsobjectID",
      "Pand_bagligplaatsid",
      "Pand_bagstandplaatsid",
    ]);
    const bagVerblijfsobjectId =
      vboRaw && /^\d{16}$/.test(vboRaw) ? vboRaw : null;

    const postcode = normalizeEpPostcode(
      readXmlTag(block, ["Pand_postcode", "Postcode"])
    );
    const huisnummer = normalizeEpHuisnummer(
      readXmlTag(block, ["Pand_huisnummer", "Huisnummer"]),
      readXmlTag(block, ["Pand_huisletter", "Huisletter"]),
      readXmlTag(block, [
        "Pand_huisnummer_toev",
        "Pand_huisnummertoevoeging",
        "Huisnummertoevoeging",
      ])
    );

    const lookupKey = buildEpLookupKey({
      bagVerblijfsobjectId,
      postcode,
      huisnummer,
    });
    if (!lookupKey) continue;

    const energielabel = normalizeEpEnergyClass(
      readXmlTag(block, [
        "Pand_energieklasse",
        "PandVanMeting_energieklasse",
        "Energieklasse",
      ])
    );

    if (action === "upsert" && !energielabel) {
      continue;
    }

    const geldigTot = normalizeEpIsoDate(
      readXmlTag(block, [
        "Meting_geldig_tot",
        "Pand_geldig_tot",
        "Geldig_tot",
      ])
    );
    const registratiedatum = normalizeEpIsoDate(
      readXmlTag(block, [
        "Pand_registratiedatum",
        "Registratiedatum",
        "Pand_opnamedatum",
      ])
    );
    const woningtype = normalizeEpWoningtype(
      readXmlTag(block, ["Pand_gebouwtype", "Gebouwtype"])
    );

    mutations.push({
      action,
      seqNumber: seqNumber != null && Number.isFinite(seqNumber) ? seqNumber : null,
      lookupKey,
      bagVerblijfsobjectId,
      postcode,
      huisnummer,
      energielabel,
      geldigTot,
      woningtype,
      registratiedatum,
    });
  }

  return { mutations, maxSeqNumber };
}

/**
 * Splitst één CSV-regel (ondersteunt zowel `;` als `,` en dubbele aanhalingstekens).
 */
export function splitCsvLine(line: string, delimiter: ";" | ","): string[] {
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

export function buildCsvHeaderIndex(headerLine: string): {
  delimiter: ";" | ",";
  indexByCol: Map<string, number>;
} {
  const cleanHeader = headerLine.replace(/^\uFEFF/, "").trim();
  const semiCount = (cleanHeader.match(/;/g) ?? []).length;
  const commaCount = (cleanHeader.match(/,/g) ?? []).length;
  const delimiter: ";" | "," = semiCount >= commaCount ? ";" : ",";

  const cols = splitCsvLine(cleanHeader, delimiter);
  const indexByCol = new Map<string, number>();
  cols.forEach((col, i) => {
    indexByCol.set(col.toLowerCase(), i);
  });
  return { delimiter, indexByCol };
}

function pickCsvValue(
  cols: string[],
  indexByCol: Map<string, number>,
  candidates: string[]
): string | null {
  for (const name of candidates) {
    const idx = indexByCol.get(name.toLowerCase());
    if (idx !== undefined && cols[idx] && cols[idx].length > 0) {
      return cols[idx];
    }
  }
  return null;
}

/**
 * Parst één rij uit het maandelijkse RVO EP-Online CSV-totaalbestand (`vYYYYMM01_v4_csv.zip`)
 * naar een compact `EpBulkLabelRecord` (alleen de 7 kernvelden, ~65 bytes/rij).
 */
export function parseEpOnlineCsvRow(
  line: string,
  header: { delimiter: ";" | ","; indexByCol: Map<string, number> },
  options?: { postcodePrefixes?: string[] }
): EpBulkLabelRecord | null {
  if (!line || line.trim().length === 0) return null;
  const cols = splitCsvLine(line, header.delimiter);

  const isPrivate = pickCsvValue(cols, header.indexByCol, [
    "pand_energielabel_is_prive",
    "is_prive",
  ]);
  if (isPrivate === "1" || isPrivate?.toLowerCase() === "true") {
    return null;
  }

  const postcode = normalizeEpPostcode(
    pickCsvValue(cols, header.indexByCol, ["pand_postcode", "postcode"])
  );

  // Optioneel regionaal filter (bijv. --postcode-prefix=22,25) zodat zelfs een kleine DB direct gevuld kan worden
  if (
    options?.postcodePrefixes &&
    options.postcodePrefixes.length > 0 &&
    (!postcode ||
      !options.postcodePrefixes.some((prefix) => postcode.startsWith(prefix)))
  ) {
    return null;
  }

  const energielabel = normalizeEpEnergyClass(
    pickCsvValue(cols, header.indexByCol, [
      "pand_energieklasse",
      "energieklasse",
      "pandvanmeting_energieklasse",
    ])
  );
  if (!energielabel) return null;

  const vboRaw = pickCsvValue(cols, header.indexByCol, [
    "pand_bagverblijfsobjectid",
    "bagverblijfsobjectid",
    "pand_bagligplaatsid",
    "pand_bagstandplaatsid",
  ]);
  const bagVerblijfsobjectId =
    vboRaw && /^\d{16}$/.test(vboRaw) ? vboRaw : null;

  const huisnummer = normalizeEpHuisnummer(
    pickCsvValue(cols, header.indexByCol, ["pand_huisnummer", "huisnummer"]),
    pickCsvValue(cols, header.indexByCol, ["pand_huisletter", "huisletter"]),
    pickCsvValue(cols, header.indexByCol, [
      "pand_huisnummer_toev",
      "pand_huisnummertoevoeging",
      "huisnummertoevoeging",
    ])
  );

  const lookupKey = buildEpLookupKey({
    bagVerblijfsobjectId,
    postcode,
    huisnummer,
  });
  if (!lookupKey) return null;

  return {
    lookupKey,
    bagVerblijfsobjectId,
    postcode,
    huisnummer,
    energielabel,
    geldigTot: normalizeEpIsoDate(
      pickCsvValue(cols, header.indexByCol, [
        "meting_geldig_tot",
        "pand_geldig_tot",
        "geldig_tot",
      ])
    ),
    woningtype: normalizeEpWoningtype(
      pickCsvValue(cols, header.indexByCol, ["pand_gebouwtype", "gebouwtype"])
    ),
    registratiedatum: normalizeEpIsoDate(
      pickCsvValue(cols, header.indexByCol, [
        "pand_registratiedatum",
        "registratiedatum",
        "pand_opnamedatum",
      ])
    ),
  };
}
