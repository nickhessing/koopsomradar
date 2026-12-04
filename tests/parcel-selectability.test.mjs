import assert from "node:assert/strict";
import test from "node:test";
import {
  extractPreparedPolygons,
  isParcelBuiltWithPand,
} from "../src/lib/pdok/parcel-selectability.ts";

// Helper: maakt een rechthoekige GeoJSON Polygon in [lng, lat] op breedtegraad 52.14 (Wassenaar)
// Op lat ~52.14: 1m lat ≈ 1/111320 deg, 1m lng ≈ 1/(111320 * cos(52.14°)) ≈ 1/68328 deg
const BASE_LNG = 4.4;
const BASE_LAT = 52.14;
const DEG_PER_M_LAT = 1 / 111_320;
const DEG_PER_M_LNG = 1 / (111_320 * Math.cos((BASE_LAT * Math.PI) / 180));

function rectRing(x0, y0, x1, y1) {
  const lng0 = BASE_LNG + x0 * DEG_PER_M_LNG;
  const lng1 = BASE_LNG + x1 * DEG_PER_M_LNG;
  const lat0 = BASE_LAT + y0 * DEG_PER_M_LAT;
  const lat1 = BASE_LAT + y1 * DEG_PER_M_LAT;
  return [
    [lng0, lat0],
    [lng1, lat0],
    [lng1, lat1],
    [lng0, lat1],
    [lng0, lat0],
  ];
}

function rectPoly(x0, y0, x1, y1, holes = []) {
  return extractPreparedPolygons({
    type: "Polygon",
    coordinates: [rectRing(x0, y0, x1, y1), ...holes],
  });
}

test("vrijstaande woning met pand binnen perceel is selecteerbaar", () => {
  const perceel = rectPoly(0, 0, 20, 30); // 600 m²
  const pand = rectPoly(4, 5, 14, 15); // 100 m² woning
  assert.equal(isParcelBuiltWithPand(perceel, pand, 600), true);
});

test("rijtjeswoning/appartement waarbij 1 groot pand over meerdere percelen loopt is selecteerbaar", () => {
  const perceel = rectPoly(10, 0, 16, 20); // 6m x 20m tussenwoning-perceel
  const rowPand = rectPoly(0, 4, 48, 14); // 48m x 10m bouwblok over 8 huizen
  assert.equal(isParcelBuiltWithPand(perceel, rowPand, 120), true);
});

test("straatperceel dat grenst aan voorgevels (incl. 30cm geveloverstek) is NIET selecteerbaar", () => {
  const street = rectPoly(0, 0, 100, 8); // 800 m² straat
  const houseWithOverhang = rectPoly(10, 7.7, 20, 17.7); // 30 cm overstek over straatgrens
  assert.equal(isParcelBuiltWithPand(street, houseWithOverhang, 800), false);
});

test("omsluitend straatperceel met bebouwing in binnengat (hole) is NIET selecteerbaar", () => {
  const outerStreet = rectPoly(0, 0, 60, 60, [rectRing(8, 8, 52, 52)]);
  const innerHouse = rectPoly(15, 15, 27, 25); // 120 m² huis binnen het omsloten huizenblok
  assert.equal(isParcelBuiltWithPand(outerStreet, innerHouse, 1664), false);
});

test("leeg water- of parkperceel zonder panden is NIET selecteerbaar", () => {
  const canal = rectPoly(0, 0, 120, 15);
  const distantHouse = rectPoly(0, 30, 12, 40);
  assert.equal(isParcelBuiltWithPand(canal, distantHouse, 1800), false);
});

test("groot openbaar park/straat (>= 2.500 m²) met klein transformatorhuisje (10 m²) is NIET selecteerbaar", () => {
  const park = rectPoly(0, 0, 100, 50); // 5.000 m² park
  const transformerBox = rectPoly(10, 10, 13.2, 13.1); // ~10 m² nutshuisje
  assert.equal(isParcelBuiltWithPand(park, transformerBox, 5000), false);
});

test("groot landgoed/boerderij (>= 5.000 m²) met echt woonhuis (140 m²) is WEL selecteerbaar", () => {
  const estate = rectPoly(0, 0, 100, 60); // 6.000 m² perceel
  const farmhouse = rectPoly(20, 20, 34, 30); // 140 m² woonhuis
  assert.equal(isParcelBuiltWithPand(estate, farmhouse, 6000), true);
});

test("perceel gesplitst over twee vector-tegels (voortuin in tegel A, huis in tegel B) is WEL selecteerbaar", () => {
  const frontGardenFragment = rectPoly(0, 0, 12, 10)[0];
  const houseFragment = rectPoly(0, 10, 12, 25)[0];
  const pand = rectPoly(2, 12, 10, 20);
  assert.equal(
    isParcelBuiltWithPand([frontGardenFragment, houseFragment], pand, 300),
    true
  );
});

test("zelfstandige garagebox (18 m² pand op 20 m² perceel) is WEL selecteerbaar", () => {
  const garageParcel = rectPoly(0, 0, 3.5, 6); // 21 m²
  const garagePand = rectPoly(0.2, 0.2, 3.3, 5.8); // ~17.4 m²
  assert.equal(isParcelBuiltWithPand(garageParcel, garagePand, 21), true);
});
