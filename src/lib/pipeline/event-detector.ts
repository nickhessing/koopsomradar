import type { DetectedParcelEvent } from "./types";

export interface ParcelDiffSnapshot {
  parcelId?: string;
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  latestTransactiedatum?: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  woonOppervlakteM2?: number | null;
  perceelOppervlakteM2?: number | null;
}

/**
 * Pure Change-Data-Capture (CDC) diff-engine:
 * Vergelijkt de oude database-toestand (`before`) met de vers opgehaalde toestand (`after`)
 * en produceert uitsluitend echte domeinwijzigingen met deterministische `dedupeKey`.
 *
 * Belangrijk:
 * - Een eerste baseline-lading (`before` had nog geen eerdere waarde) genereert GEEN
 *   valse mutatie- of WOZ-meldingen.
 * - Identieke herhalingen of retries produceren óf 0 events óf exact dezelfde `dedupeKey`,
 *   waardoor PostgreSQL `ON CONFLICT (dedupe_key) DO NOTHING` duplicaten 100% uitsluit.
 */
export function detectParcelEvents(
  before: ParcelDiffSnapshot | null | undefined,
  after: ParcelDiffSnapshot,
  options?: {
    /** Expliciete test-vlag om in mock-modus een transactie-event af te dwingen */
    forceTransactionEvent?: boolean;
  }
): DetectedParcelEvent[] {
  const code = after.kadastraleAanduiding.trim().toUpperCase();
  const bagAdres = after.bagAdres ?? before?.bagAdres ?? null;
  const parcelId = after.parcelId ?? before?.parcelId;
  const events: DetectedParcelEvent[] = [];

  // 1. Nieuwe verkooptransactie (`transaction_detected`)
  const prevTx = normalizeIsoDate(before?.latestTransactiedatum);
  const nextTx = normalizeIsoDate(after.latestTransactiedatum);
  const txAdvanced = Boolean(prevTx && nextTx && nextTx > prevTx);

  if (nextTx && (txAdvanced || options?.forceTransactionEvent)) {
    events.push({
      parcelId,
      kadastraleAanduiding: code,
      bagAdres,
      eventType: "transaction_detected",
      eventDate: nextTx,
      dedupeKey: `tx:${code}:${nextTx}`,
      previousValue: prevTx ? { latestTransactiedatum: prevTx } : null,
      newValue: { latestTransactiedatum: nextTx },
      source: "altum_ping",
    });
  }

  // 2. Nieuwe WOZ-beschikking of gewijzigde WOZ-waarde (`woz_updated`)
  const prevWoz = before?.wozWaardeEuro ?? null;
  const nextWoz = after.wozWaardeEuro ?? null;
  const prevPeil = normalizeIsoDate(before?.wozPeildatum);
  const nextPeil = normalizeIsoDate(after.wozPeildatum);

  if (
    prevWoz != null &&
    prevWoz > 0 &&
    nextWoz != null &&
    nextWoz > 0 &&
    ((nextPeil && prevPeil && nextPeil > prevPeil) || nextWoz !== prevWoz)
  ) {
    const deltaEuro = nextWoz - prevWoz;
    const deltaPct = Math.round((deltaEuro / prevWoz) * 1000) / 10;
    const eventDate = nextPeil ?? new Date().toISOString().slice(0, 10);

    events.push({
      parcelId,
      kadastraleAanduiding: code,
      bagAdres,
      eventType: "woz_updated",
      eventDate,
      dedupeKey: `woz:${code}:${eventDate}:${Math.round(nextWoz)}`,
      previousValue: {
        wozWaardeEuro: prevWoz,
        wozPeildatum: prevPeil,
      },
      newValue: {
        wozWaardeEuro: Math.round(nextWoz),
        wozPeildatum: nextPeil,
        deltaEuro,
        deltaPct,
      },
      source: "altum_woz",
    });
  }

  // 3. Gewijzigd energielabel (`energielabel_changed`)
  const prevLabel = normalizeLabel(before?.energielabel);
  const nextLabel = normalizeLabel(after.energielabel);
  if (prevLabel && nextLabel && prevLabel !== nextLabel) {
    const geldigTot = normalizeIsoDate(after.energielabelGeldigTot);
    const eventDate = new Date().toISOString().slice(0, 10);
    events.push({
      parcelId,
      kadastraleAanduiding: code,
      bagAdres,
      eventType: "energielabel_changed",
      eventDate,
      dedupeKey: `ep:${code}:${prevLabel}->${nextLabel}:${geldigTot ?? eventDate}`,
      previousValue: {
        energielabel: prevLabel,
        energielabelGeldigTot: normalizeIsoDate(before?.energielabelGeldigTot),
      },
      newValue: {
        energielabel: nextLabel,
        energielabelGeldigTot: geldigTot,
      },
      source: "ep_online",
    });
  }

  // 4. Gewijzigde woon- of perceeloppervlakte (`surface_area_changed`, audit-historie)
  const prevWoon = before?.woonOppervlakteM2 ?? null;
  const nextWoon = after.woonOppervlakteM2 ?? null;
  const prevPerc = before?.perceelOppervlakteM2 ?? null;
  const nextPerc = after.perceelOppervlakteM2 ?? null;
  const woonChanged =
    prevWoon != null && nextWoon != null && Math.abs(nextWoon - prevWoon) >= 3;
  const percChanged =
    prevPerc != null && nextPerc != null && Math.abs(nextPerc - prevPerc) >= 5;

  if (woonChanged || percChanged) {
    const eventDate = new Date().toISOString().slice(0, 10);
    events.push({
      parcelId,
      kadastraleAanduiding: code,
      bagAdres,
      eventType: "surface_area_changed",
      eventDate,
      dedupeKey: `bag_area:${code}:${nextWoon ?? 0}:${nextPerc ?? 0}`,
      previousValue: {
        woonOppervlakteM2: prevWoon,
        perceelOppervlakteM2: prevPerc,
      },
      newValue: {
        woonOppervlakteM2: nextWoon,
        perceelOppervlakteM2: nextPerc,
      },
      source: "pdok_bag",
    });
  }

  return events;
}

function normalizeIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function normalizeLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}
