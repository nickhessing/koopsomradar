import assert from "node:assert/strict";
import test from "node:test";
import {
  computeNextAllowedSendTime,
  computeNextRefreshAt,
  computeSourcePayloadHash,
  getExpectedLatestWozYear,
  isWithinQuietHours,
  shouldNotifyUserForEvent,
} from "../src/lib/pipeline/refresh-policy.ts";
import { detectParcelEvents } from "../src/lib/pipeline/event-detector.ts";

test("WOZ-kalender verwacht in maart 2026 peiljaar 2025 en in januari 2026 peiljaar 2024", () => {
  assert.equal(getExpectedLatestWozYear(new Date("2026-01-15T10:00:00Z")), 2024);
  assert.equal(getExpectedLatestWozYear(new Date("2026-03-10T10:00:00Z")), 2025);
});

test("WOZ refresh-policy springt direct naar 15 feb volgend jaar zodra actueel peiljaar binnen is", () => {
  const now = new Date("2026-04-10T08:00:00Z");
  const next = computeNextRefreshAt({
    source: "altum_woz",
    status: "ok",
    now,
    latestWozPeildatum: "2025-01-01",
  });
  assert.equal(next.toISOString(), "2027-02-15T07:00:00.000Z");
});

test("WOZ refresh-policy pollt elke 14 dagen binnen feb–mei venster zolang nieuw peiljaar nog ontbreekt", () => {
  const now = new Date("2026-03-01T08:00:00Z");
  const next = computeNextRefreshAt({
    source: "altum_woz",
    status: "ok",
    now,
    latestWozPeildatum: "2024-01-01",
  });
  assert.equal(
    Math.round((next.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)),
    14
  );
});

test("Altum ping refresh-policy versnelt naar 12u bij >= 3 volgers of recente verkoop en doet backoff bij error", () => {
  const now = new Date("2026-06-01T08:00:00Z");
  const highPriority = computeNextRefreshAt({
    source: "altum_ping",
    status: "ok",
    now,
    followerCount: 5,
  });
  const normal = computeNextRefreshAt({
    source: "altum_ping",
    status: "ok",
    now,
    followerCount: 1,
  });
  const errored = computeNextRefreshAt({
    source: "altum_ping",
    status: "error",
    now,
    consecutiveFailures: 3,
  });
  assert.equal((highPriority.getTime() - now.getTime()) / 3_600_000, 12);
  assert.equal((normal.getTime() - now.getTime()) / 3_600_000, 24);
  assert.equal((errored.getTime() - now.getTime()) / 3_600_000, 8);
});

test("EP-Online plant versnelde check (+30d) direct na een recente verkoop", () => {
  const now = new Date("2026-06-20T08:00:00Z");
  const postSale = computeNextRefreshAt({
    source: "ep_online",
    status: "ok",
    now,
    latestTransactiedatum: "2026-06-01",
    energielabelGeldigTot: "2032-01-01",
  });
  assert.equal(
    Math.round((postSale.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)),
    30
  );
});

test("CDC content-hash is deterministisch onafhankelijk van key-volgorde", () => {
  const h1 = computeSourcePayloadHash("altum_woz", {
    wozPeildatum: "2025-01-01",
    wozWaardeEuro: 501000,
  });
  const h2 = computeSourcePayloadHash("altum_woz", {
    wozWaardeEuro: 501000,
    wozPeildatum: "2025-01-01",
  });
  const h3 = computeSourcePayloadHash("altum_woz", {
    wozWaardeEuro: 525000,
    wozPeildatum: "2025-01-01",
  });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test("CDC event-detector genereert geen ruis bij eerste baseline-lading en wel exacte events bij wijzigingen", () => {
  // Baseline (before = null) -> 0 events
  const baseline = detectParcelEvents(null, {
    kadastraleAanduiding: "WSN01-F-1234",
    latestTransactiedatum: "2026-08-01",
    wozWaardeEuro: 501000,
    wozPeildatum: "2025-01-01",
    energielabel: "C",
  });
  assert.equal(baseline.length, 0);

  // Echte wijzigingen (nieuwe verkoop + nieuw WOZ-jaar + label upgrade) -> 3 deterministische events
  const changes = detectParcelEvents(
    {
      kadastraleAanduiding: "WSN01-F-1234",
      latestTransactiedatum: "2020-05-10",
      wozWaardeEuro: 470000,
      wozPeildatum: "2024-01-01",
      energielabel: "C",
    },
    {
      kadastraleAanduiding: "WSN01-F-1234",
      latestTransactiedatum: "2026-08-01",
      wozWaardeEuro: 501000,
      wozPeildatum: "2025-01-01",
      energielabel: "A",
      energielabelGeldigTot: "2036-08-01",
    }
  );
  assert.equal(changes.length, 3);
  const tx = changes.find((e) => e.eventType === "transaction_detected");
  const woz = changes.find((e) => e.eventType === "woz_updated");
  const ep = changes.find((e) => e.eventType === "energielabel_changed");
  assert.equal(tx?.dedupeKey, "tx:WSN01-F-1234:2026-08-01");
  assert.equal(woz?.dedupeKey, "woz:WSN01-F-1234:2025-01-01:501000");
  assert.equal(woz?.newValue.deltaEuro, 31000);
  assert.equal(woz?.newValue.deltaPct, 6.6);
  assert.equal(ep?.dedupeKey, "ep:WSN01-F-1234:C->A:2036-08-01");
});

test("Stille uren (22:00 – 07:00 Europe/Amsterdam) schuiven directe meldingen netjes door naar 07:00", () => {
  // 2026-01-15T22:30:00Z = 23:30 CET (binnen stille uren 22..7)
  const lateNight = new Date("2026-01-15T22:30:00Z");
  assert.equal(isWithinQuietHours(lateNight, 22, 7), true);
  const allowed = computeNextAllowedSendTime(lateNight, {
    quietHoursStart: 22,
    quietHoursEnd: 7,
  });
  // 07:00 CET in januari = 06:00 UTC op 16 jan
  assert.equal(allowed.toISOString(), "2026-01-16T06:00:00.000Z");

  // 2026-01-15T12:00:00Z = 13:00 CET (buiten stille uren)
  const midday = new Date("2026-01-15T12:00:00Z");
  assert.equal(isWithinQuietHours(midday, 22, 7), false);
  assert.equal(
    computeNextAllowedSendTime(midday, {
      quietHoursStart: 22,
      quietHoursEnd: 7,
    }).toISOString(),
    midday.toISOString()
  );
});

test("WOZ-ruisfilter onderdrukt kleine WOZ-wijzigingen onder minWozChangePct", () => {
  const smallChange = {
    eventType: "woz_updated",
    newValue: { wozWaardeEuro: 505000, deltaEuro: 5000, deltaPct: 1.0 },
  };
  const bigChange = {
    eventType: "woz_updated",
    newValue: { wozWaardeEuro: 540000, deltaEuro: 40000, deltaPct: 8.0 },
  };
  const prefs = {
    notifyTransactions: true,
    notifyWozUpdates: true,
    notifyEnergielabelChanges: false,
    minWozChangePct: 5,
  };
  assert.equal(shouldNotifyUserForEvent(smallChange, prefs), false);
  assert.equal(shouldNotifyUserForEvent(bigChange, prefs), true);
});
