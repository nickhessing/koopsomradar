import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import {
  buildCsvHeaderIndex,
  extractFirstTextEntryFromZipBuffer,
  parseEpOnlineCsvRow,
  parseEpOnlineMutationXml,
} from "../src/lib/ep-online/bulk-parser.ts";

/** Bouwt een geldig minimaal PKZIP-archief (deflate) in geheugen voor unit-tests */
function createMinimalZip(fileName, textContent) {
  const nameBuf = Buffer.from(fileName, "utf8");
  const rawBuf = Buffer.from(textContent, "utf8");
  const compressed = deflateRawSync(rawBuf);

  // Local file header (30 bytes + name)
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4); // version needed
  localHeader.writeUInt16LE(0, 6); // flags
  localHeader.writeUInt16LE(8, 8); // deflate
  localHeader.writeUInt32LE(0, 14); // crc32 (unused by raw inflate)
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(rawBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);

  const localPart = Buffer.concat([localHeader, nameBuf, compressed]);

  // Central directory header (46 bytes + name)
  const cdHeader = Buffer.alloc(46);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(0, 8);
  cdHeader.writeUInt16LE(8, 10); // deflate
  cdHeader.writeUInt32LE(compressed.length, 20);
  cdHeader.writeUInt32LE(rawBuf.length, 24);
  cdHeader.writeUInt16LE(nameBuf.length, 28);
  cdHeader.writeUInt32LE(0, 42); // local header offset = 0

  const cdPart = Buffer.concat([cdHeader, nameBuf]);

  // End of Central Directory (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdPart.length, 12);
  eocd.writeUInt32LE(localPart.length, 16);

  return Buffer.concat([localPart, cdPart, eocd]);
}

test("PKZIP-extractor pakt deflate dagmutatie-XML betrouwbaar uit in geheugen", () => {
  const xml = `<?xml version="1.0"?><Mutaties><Pandcertificaat><Stuurcode>1</Stuurcode></Pandcertificaat></Mutaties>`;
  const zip = createMinimalZip("d20261204.dx", xml);
  const out = extractFirstTextEntryFromZipBuffer(zip);
  assert.equal(out.fileName, "d20261204.dx");
  assert.equal(out.content, xml);
});

test("RVO EP-Online dagmutatie XML-parser verwerkt upsert, delete en filtert privé-labels", () => {
  const xml = `
    <Dagmutaties>
      <Pandcertificaat>
        <Mutatievolgnummer>1001</Mutatievolgnummer>
        <Stuurcode>1</Stuurcode>
        <Pand_bagverblijfsobjectid>0629010000012345</Pand_bagverblijfsobjectid>
        <Pand_postcode>2242 EX</Pand_postcode>
        <Pand_huisnummer>9</Pand_huisnummer>
        <Pand_energieklasse>A+</Pand_energieklasse>
        <Meting_geldig_tot>20360801</Meting_geldig_tot>
        <Pand_gebouwtype>Vrijstaande woning</Pand_gebouwtype>
        <Pand_registratiedatum>20261204</Pand_registratiedatum>
        <Pand_energielabel_is_prive>0</Pand_energielabel_is_prive>
      </Pandcertificaat>
      <Pandcertificaat>
        <Mutatievolgnummer>1002</Mutatievolgnummer>
        <Stuurcode>2</Stuurcode>
        <Pand_bagverblijfsobjectid>0629010000099999</Pand_bagverblijfsobjectid>
        <Pand_postcode>2242EX</Pand_postcode>
        <Pand_huisnummer>11</Pand_huisnummer>
      </Pandcertificaat>
      <Pandcertificaat>
        <Mutatievolgnummer>1003</Mutatievolgnummer>
        <Stuurcode>1</Stuurcode>
        <Pand_postcode>1012JS</Pand_postcode>
        <Pand_huisnummer>1</Pand_huisnummer>
        <Pand_energieklasse>B</Pand_energieklasse>
        <Pand_energielabel_is_prive>1</Pand_energielabel_is_prive>
      </Pandcertificaat>
    </Dagmutaties>
  `;

  const { mutations, maxSeqNumber } = parseEpOnlineMutationXml(xml);
  assert.equal(maxSeqNumber, 1002); // privé record overgeslagen
  assert.equal(mutations.length, 2);
  assert.equal(mutations[0].action, "upsert");
  assert.equal(mutations[0].lookupKey, "vbo:0629010000012345");
  assert.equal(mutations[0].postcode, "2242EX");
  assert.equal(mutations[0].huisnummer, "9");
  assert.equal(mutations[0].energielabel, "A+");
  assert.equal(mutations[0].geldigTot, "2036-08-01");
  assert.equal(mutations[0].woningtype, "Vrijstaande woning");
  assert.equal(mutations[1].action, "delete");
  assert.equal(mutations[1].lookupKey, "vbo:0629010000099999");
});

test("RVO EP-Online CSV totaalbestand-parser normaliseert rijen en ondersteunt postcode-prefix filter", () => {
  const header = buildCsvHeaderIndex(
    "Pand_registratiedatum;Pand_postcode;Pand_huisnummer;Pand_huisletter;Pand_bagverblijfsobjectid;Pand_gebouwtype;Pand_energieklasse;Meting_geldig_tot;Pand_energielabel_is_prive"
  );

  const rowWassenaar = parseEpOnlineCsvRow(
    "20250412;2242EX;9;;0629010000012345;Twee-onder-een-kap;B;20350412;0",
    header,
    { postcodePrefixes: ["22", "25"] }
  );
  assert.ok(rowWassenaar);
  assert.equal(rowWassenaar.lookupKey, "vbo:0629010000012345");
  assert.equal(rowWassenaar.energielabel, "B");
  assert.equal(rowWassenaar.woningtype, "Twee-onder-een-kapwoning");
  assert.equal(rowWassenaar.geldigTot, "2035-04-12");

  const rowAmsterdamFilteredOut = parseEpOnlineCsvRow(
    "20250412;1012JS;1;A;0363010000055555;Appartement;A;20350412;0",
    header,
    { postcodePrefixes: ["22", "25"] }
  );
  assert.equal(rowAmsterdamFilteredOut, null);
});
