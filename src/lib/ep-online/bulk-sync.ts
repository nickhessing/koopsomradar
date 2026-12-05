import { prisma } from "@/lib/prisma";
import { parseDutchAddressForAltum } from "@/lib/altum/service";
import { checkDatabaseHealth } from "@/lib/data/repository";
import { detectParcelEvents } from "@/lib/pipeline/event-detector";
import {
  computeNextRefreshAt,
  computeSourcePayloadHash,
} from "@/lib/pipeline/refresh-policy";
import { getPipelineRepository } from "@/lib/pipeline/repository";
import type {
  DetectedParcelEvent,
  SourceWatermarkUpsert,
} from "@/lib/pipeline/types";
import {
  buildEpLookupKey,
  extractFirstTextEntryFromZipBuffer,
  normalizeEpHuisnummer,
  normalizeEpPostcode,
  parseEpOnlineMutationXml,
  type EpBulkLabelRecord,
} from "./bulk-parser";

const EP_ONLINE_BASE_URL =
  process.env.EP_ONLINE_API_BASE_URL?.replace(/\/+$/, "") ||
  "https://public.ep-online.nl/api/v5";

export interface EpMirrorLookupCandidate {
  kadastraleAanduiding: string;
  bagVerblijfsobjectId?: string | null;
  bagAdres?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
}

export interface EpMirrorHit {
  energielabel: string;
  energielabelGeldigTot: string | null;
  woningtype: string | null;
}

/**
 * 0ms Batch-lookup in onze eigen lokale PostgreSQL `ep_energy_labels` mirror.
 * Voorkomt externe RVO API-calls voor elk pand dat via bulk-import, dagmutatie
 * of eerdere opvraging al lokaal bekend is.
 */
export async function lookupEpLabelsFromMirrorBatch(
  inputs: EpMirrorLookupCandidate[]
): Promise<Map<string, EpMirrorHit>> {
  const result = new Map<string, EpMirrorHit>();
  if (inputs.length === 0) return result;

  const health = await checkDatabaseHealth(false);
  if (health.status !== "postgis_ready") return result;

  const vboIds = new Set<string>();
  const postcodes = new Set<string>();
  const lookupMeta = inputs.map((input) => {
    const code = input.kadastraleAanduiding.trim().toUpperCase();
    const vboId =
      input.bagVerblijfsobjectId && /^\d{16}$/.test(input.bagVerblijfsobjectId.trim())
        ? input.bagVerblijfsobjectId.trim()
        : null;
    if (vboId) vboIds.add(vboId);

    const parsedAddr = parseDutchAddressForAltum(input);
    const postcode = normalizeEpPostcode(
      parsedAddr?.postcode ?? input.postcode ?? null
    );
    const huisnummer = normalizeEpHuisnummer(
      parsedAddr ? String(parsedAddr.housenumber) : input.huisnummer ?? null,
      null,
      parsedAddr?.houseaddition ?? null
    );
    if (postcode) postcodes.add(postcode);

    return { code, vboId, postcode, huisnummer };
  });

  const vboArr = Array.from(vboIds);
  const pcArr = Array.from(postcodes);
  if (vboArr.length === 0 && pcArr.length === 0) return result;

  try {
    const rows = await prisma.$queryRaw<
      {
        bag_verblijfsobject_id: string | null;
        postcode: string | null;
        huisnummer: string | null;
        energielabel: string;
        geldig_tot: Date | null;
        woningtype: string | null;
      }[]
    >`
      SELECT
        bag_verblijfsobject_id,
        postcode,
        huisnummer,
        energielabel,
        geldig_tot,
        woningtype
      FROM ep_energy_labels
      WHERE (
          cardinality(${vboArr}::text[]) > 0
          AND bag_verblijfsobject_id = ANY(${vboArr}::text[])
        )
        OR (
          cardinality(${pcArr}::text[]) > 0
          AND postcode = ANY(${pcArr}::text[])
        )
    `;

    const byVbo = new Map<string, EpMirrorHit>();
    const byAddr = new Map<string, EpMirrorHit>();

    for (const r of rows) {
      const hit: EpMirrorHit = {
        energielabel: r.energielabel,
        energielabelGeldigTot: r.geldig_tot?.toISOString().slice(0, 10) ?? null,
        woningtype: r.woningtype,
      };
      if (r.bag_verblijfsobject_id) {
        byVbo.set(r.bag_verblijfsobject_id, hit);
      }
      if (r.postcode && r.huisnummer) {
        byAddr.set(`${r.postcode}-${r.huisnummer}`, hit);
      }
    }

    for (const m of lookupMeta) {
      const hit =
        (m.vboId ? byVbo.get(m.vboId) : undefined) ??
        (m.postcode && m.huisnummer
          ? byAddr.get(`${m.postcode}-${m.huisnummer}`)
          : undefined);
      if (hit) {
        result.set(m.code, hit);
      }
    }
  } catch {
    // Tabel bestaat mogelijk nog niet vóór migratie 0013; val stil terug op live API
  }

  return result;
}

/**
 * Bulk-upsert van EP-Online energielabels in de compacte lokale `ep_energy_labels` mirror.
 * Dedupliceert binnen elke batch en verwerkt duizenden rijen in 1 enkele `UNNEST`-query.
 */
export async function upsertEpLabelsMirrorBulk(
  records: EpBulkLabelRecord[]
): Promise<number> {
  if (records.length === 0) return 0;
  const health = await checkDatabaseHealth(false);
  if (health.status !== "postgis_ready") return 0;

  const deduped = new Map<string, EpBulkLabelRecord>();
  for (const r of records) {
    if (!r.lookupKey || !r.energielabel) continue;
    deduped.set(r.lookupKey, r);
  }
  const items = Array.from(deduped.values());
  if (items.length === 0) return 0;

  const CHUNK_SIZE = 2000;
  let totalWritten = 0;

  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);
    const keys = chunk.map((c) => c.lookupKey);
    const vbos = chunk.map((c) => c.bagVerblijfsobjectId ?? null);
    const pcs = chunk.map((c) => c.postcode ?? null);
    const hnrs = chunk.map((c) => c.huisnummer ?? null);
    const labels = chunk.map((c) => c.energielabel);
    const validTils = chunk.map((c) => c.geldigTot ?? null);
    const types = chunk.map((c) => c.woningtype ?? null);
    const regDates = chunk.map((c) => c.registratiedatum ?? null);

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
    totalWritten += chunk.length;
  }

  return totalWritten;
}

export interface EpDailySyncSummary {
  status: "synced" | "already_up_to_date" | "skipped_unconfigured" | "not_available" | "failed";
  mutationDate: string;
  fileName?: string;
  mutationsParsed: number;
  mirrorUpserted: number;
  mirrorDeleted: number;
  trackedParcelsUpdated: number;
  eventsEmitted: number;
  reason?: string;
}

function getYesterdayIsoDate(): string {
  const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Serverless-vriendelijke Dagelijkse RVO EP-Online Mutatie-Sync (~350 KB/dag, < 2 sec):
 * 1. Haalt via `GET /api/v5/Mutatiebestand/DownloadInfo/{datum}` de officiële
 *    RVO-downloadlink op met de bestaande `EP_ONLINE_API_KEY`.
 * 2. Pakt de compacte dag-ZIP (`dYYYYMMDD_v4.zip`) in geheugen uit (0 schijf-I/O).
 * 3. Werkt in bulk zowel `ep_energy_labels` (lokale mirror) als alle matchende
 *    gevolgde percelen in `parcels` bij, én emiteert direct `energielabel_changed`
 *    CDC-events + slimme notificaties — zonder per-perceel EP-Online API-calls!
 */
export async function syncEpOnlineDailyMutations(options?: {
  datum?: string;
  force?: boolean;
  /** True om ook niet-gevolgde mutaties in `ep_energy_labels` te spiegelen (standaard true) */
  writeMirror?: boolean;
}): Promise<EpDailySyncSummary> {
  const targetDate = options?.datum ?? getYesterdayIsoDate();
  const apiKey = process.env.EP_ONLINE_API_KEY?.trim();

  if (!apiKey || process.env.EP_ONLINE_API_MODE?.toLowerCase() === "mock") {
    return {
      status: "skipped_unconfigured",
      mutationDate: targetDate,
      mutationsParsed: 0,
      mirrorUpserted: 0,
      mirrorDeleted: 0,
      trackedParcelsUpdated: 0,
      eventsEmitted: 0,
      reason: "EP_ONLINE_API_KEY niet geconfigureerd of mock-modus actief",
    };
  }

  const health = await checkDatabaseHealth(false);
  if (health.status !== "postgis_ready") {
    return {
      status: "skipped_unconfigured",
      mutationDate: targetDate,
      mutationsParsed: 0,
      mirrorUpserted: 0,
      mirrorDeleted: 0,
      trackedParcelsUpdated: 0,
      eventsEmitted: 0,
      reason: "PostgreSQL niet actief",
    };
  }

  // Controleer of deze datum al verwerkt is (voorkomt dubbele downloads)
  if (!options?.force) {
    try {
      const state = await prisma.epSyncState.findUnique({
        where: { id: "default" },
      });
      const lastIso = state?.lastMutationDate?.toISOString().slice(0, 10);
      if (lastIso && lastIso >= targetDate) {
        return {
          status: "already_up_to_date",
          mutationDate: targetDate,
          mutationsParsed: 0,
          mirrorUpserted: 0,
          mirrorDeleted: 0,
          trackedParcelsUpdated: 0,
          eventsEmitted: 0,
        };
      }
    } catch {
      // Negeer als tabel nog niet gemigreerd is
    }
  }

  const pipelineRepo = await getPipelineRepository();
  const runId = await pipelineRepo
    .startPipelineRun({
      pipelineName: "ep_online_daily_mutations",
      triggerSource: "cron",
    })
    .catch(() => null);

  try {
    // 1. Vraag officiële tijdelijke download-URL op bij RVO PublicAPI v5
    const infoRes = await fetch(
      `${EP_ONLINE_BASE_URL}/Mutatiebestand/DownloadInfo/${encodeURIComponent(
        targetDate
      )}`,
      {
        headers: {
          Authorization: apiKey,
          Accept: "application/json",
        },
        cache: "no-store",
      }
    );

    if (infoRes.status === 404) {
      if (runId) {
        await pipelineRepo
          .finishPipelineRun({
            runId,
            status: "completed",
            itemsScanned: 0,
            itemsUpdated: 0,
            eventsEmitted: 0,
            deliveriesSent: 0,
            errorCount: 0,
            metrics: { mutationDate: targetDate, note: "404_not_available_yet" },
          })
          .catch(() => {});
      }
      return {
        status: "not_available",
        mutationDate: targetDate,
        mutationsParsed: 0,
        mirrorUpserted: 0,
        mirrorDeleted: 0,
        trackedParcelsUpdated: 0,
        eventsEmitted: 0,
        reason: `Nog geen RVO dagmutatiebestand beschikbaar voor ${targetDate}`,
      };
    }

    if (!infoRes.ok) {
      throw new Error(`RVO DownloadInfo HTTP ${infoRes.status}`);
    }

    const info = (await infoRes.json()) as {
      bestandsnaam?: string | null;
      downloadUrl?: string | null;
    };
    if (!info.downloadUrl) {
      throw new Error("RVO DownloadInfo bevat geen downloadUrl");
    }

    // 2. Download de kleine dag-ZIP (~350 KB) en pak XML uit in geheugen
    const zipRes = await fetch(info.downloadUrl, { cache: "no-store" });
    if (!zipRes.ok) {
      throw new Error(`RVO ZIP download HTTP ${zipRes.status}`);
    }
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());
    const extracted = extractFirstTextEntryFromZipBuffer(zipBuffer);
    const { mutations, maxSeqNumber } = parseEpOnlineMutationXml(
      extracted.content
    );

    const upsertMap = new Map<string, EpBulkLabelRecord>();
    const deleteKeys = new Set<string>();

    for (const m of mutations) {
      if (m.action === "delete") {
        upsertMap.delete(m.lookupKey);
        deleteKeys.add(m.lookupKey);
      } else if (m.energielabel) {
        deleteKeys.delete(m.lookupKey);
        upsertMap.set(m.lookupKey, {
          lookupKey: m.lookupKey,
          bagVerblijfsobjectId: m.bagVerblijfsobjectId,
          postcode: m.postcode,
          huisnummer: m.huisnummer,
          energielabel: m.energielabel,
          geldigTot: m.geldigTot,
          woningtype: m.woningtype,
          registratiedatum: m.registratiedatum,
        });
      }
    }

    const upsertRecords = Array.from(upsertMap.values());
    const deleteKeyArr = Array.from(deleteKeys);

    // 3. Werk compacte lokale mirror bij (optioneel aan, standaard aan)
    let mirrorUpserted = 0;
    let mirrorDeleted = 0;
    if (options?.writeMirror !== false) {
      if (upsertRecords.length > 0) {
        mirrorUpserted = await upsertEpLabelsMirrorBulk(upsertRecords);
      }
      if (deleteKeyArr.length > 0) {
        const delCount = await prisma.$executeRaw`
          DELETE FROM ep_energy_labels
          WHERE lookup_key = ANY(${deleteKeyArr}::text[])
        `;
        mirrorDeleted = Number(delCount);
      }
    }

    // 4. Match tegen al onze gevolgde/bekende percelen in `parcels` in 1 bulk-query
    let trackedParcelsUpdated = 0;
    let eventsEmitted = 0;

    if (upsertRecords.length > 0) {
      const vboArr = Array.from(
        new Set(
          upsertRecords
            .map((r) => r.bagVerblijfsobjectId)
            .filter((v): v is string => Boolean(v))
        )
      );
      const pcArr = Array.from(
        new Set(
          upsertRecords
            .map((r) => r.postcode)
            .filter((v): v is string => Boolean(v))
        )
      );

      if (vboArr.length > 0 || pcArr.length > 0) {
        const matchedParcels = await prisma.$queryRaw<
          {
            id: string;
            kadastrale_aanduiding: string;
            bag_adres: string | null;
            bag_verblijfsobject_id: string | null;
            postcode: string | null;
            huisnummer: string | null;
            energielabel: string | null;
            energielabel_geldig_tot: Date | null;
            woningtype: string | null;
            latest_transactiedatum: Date | null;
          }[]
        >`
          SELECT
            id::text AS id,
            kadastrale_aanduiding,
            bag_adres,
            bag_verblijfsobject_id,
            postcode,
            huisnummer,
            energielabel,
            energielabel_geldig_tot,
            woningtype,
            latest_transactiedatum
          FROM parcels
          WHERE (
              cardinality(${vboArr}::text[]) > 0
              AND bag_verblijfsobject_id = ANY(${vboArr}::text[])
            )
            OR (
              cardinality(${pcArr}::text[]) > 0
              AND UPPER(REPLACE(COALESCE(postcode, ''), ' ', '')) = ANY(${pcArr}::text[])
            )
        `;

        const byVbo = new Map<string, EpBulkLabelRecord>();
        const byAddr = new Map<string, EpBulkLabelRecord>();
        for (const rec of upsertRecords) {
          if (rec.bagVerblijfsobjectId) byVbo.set(rec.bagVerblijfsobjectId, rec);
          if (rec.postcode && rec.huisnummer) {
            byAddr.set(`${rec.postcode}-${rec.huisnummer}`, rec);
          }
        }

        const now = new Date();
        const nowIso = now.toISOString();
        const updateIds: string[] = [];
        const updateLabels: string[] = [];
        const updateValidTils: (string | null)[] = [];
        const updateTypes: (string | null)[] = [];
        const watermarks: SourceWatermarkUpsert[] = [];
        const events: DetectedParcelEvent[] = [];

        for (const p of matchedParcels) {
          const normPc = normalizeEpPostcode(p.postcode);
          const normHnr = normalizeEpHuisnummer(p.huisnummer);
          const fresh =
            (p.bag_verblijfsobject_id ? byVbo.get(p.bag_verblijfsobject_id) : undefined) ??
            (normPc && normHnr ? byAddr.get(`${normPc}-${normHnr}`) : undefined);
          if (!fresh) continue;

          const prevValid =
            p.energielabel_geldig_tot?.toISOString().slice(0, 10) ?? null;
          const changed =
            p.energielabel !== fresh.energielabel ||
            prevValid !== fresh.geldigTot ||
            (fresh.woningtype && p.woningtype !== fresh.woningtype);

          if (changed) {
            updateIds.push(p.id);
            updateLabels.push(fresh.energielabel);
            updateValidTils.push(fresh.geldigTot);
            updateTypes.push(fresh.woningtype ?? p.woningtype);
          }

          const detected = detectParcelEvents(
            {
              parcelId: p.id,
              kadastraleAanduiding: p.kadastrale_aanduiding,
              bagAdres: p.bag_adres,
              energielabel: p.energielabel,
              energielabelGeldigTot: prevValid,
            },
            {
              parcelId: p.id,
              kadastraleAanduiding: p.kadastrale_aanduiding,
              bagAdres: p.bag_adres,
              energielabel: fresh.energielabel,
              energielabelGeldigTot: fresh.geldigTot,
            }
          );
          for (const ev of detected) events.push(ev);

          watermarks.push({
            parcelId: p.id,
            kadastraleAanduiding: p.kadastrale_aanduiding,
            source: "ep_online",
            lastFetchedAt: nowIso,
            changed: Boolean(changed),
            nextRefreshAt: computeNextRefreshAt({
              source: "ep_online",
              status: "ok",
              now,
              latestTransactiedatum:
                p.latest_transactiedatum?.toISOString().slice(0, 10) ?? null,
              energielabelGeldigTot: fresh.geldigTot,
            }).toISOString(),
            contentHash: computeSourcePayloadHash("ep_online", {
              energielabel: fresh.energielabel,
              energielabelGeldigTot: fresh.geldigTot,
              woningtype: fresh.woningtype ?? p.woningtype,
            }),
            status: "ok",
          });
        }

        if (updateIds.length > 0) {
          await prisma.$executeRaw`
            UPDATE parcels p
            SET
              energielabel = u.label,
              energielabel_geldig_tot = COALESCE(u.geldig_tot::date, p.energielabel_geldig_tot),
              woningtype = COALESCE(u.woningtype, p.woningtype),
              enriched_at = NOW()
            FROM UNNEST(
              ${updateIds}::text[],
              ${updateLabels}::text[],
              ${updateValidTils}::text[],
              ${updateTypes}::text[]
            ) AS u(id, label, geldig_tot, woningtype)
            WHERE p.id = u.id::uuid
          `;
          trackedParcelsUpdated = updateIds.length;
        }

        if (watermarks.length > 0) {
          await pipelineRepo.upsertSourceWatermarksBulk(watermarks);
        }
        if (events.length > 0) {
          const routed =
            await pipelineRepo.emitEventsAndRouteNotifications(events);
          eventsEmitted = routed.eventsInserted;
        }
      }
    }

    // 5. Werk ep_sync_state watermark bij
    await prisma.$executeRaw`
      INSERT INTO ep_sync_state (
        id,
        last_mutation_date,
        last_mutation_seq,
        rows_indexed,
        updated_at
      )
      VALUES (
        'default',
        ${targetDate}::date,
        ${maxSeqNumber != null ? BigInt(maxSeqNumber) : null},
        (SELECT COUNT(*)::bigint FROM ep_energy_labels),
        NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        last_mutation_date = GREATEST(
          COALESCE(ep_sync_state.last_mutation_date, ${targetDate}::date),
          ${targetDate}::date
        ),
        last_mutation_seq = COALESCE(EXCLUDED.last_mutation_seq, ep_sync_state.last_mutation_seq),
        rows_indexed = (SELECT COUNT(*)::bigint FROM ep_energy_labels),
        updated_at = NOW()
    `;

    if (runId) {
      await pipelineRepo
        .finishPipelineRun({
          runId,
          status: "completed",
          itemsScanned: mutations.length,
          itemsUpdated: trackedParcelsUpdated,
          eventsEmitted,
          deliveriesSent: 0,
          errorCount: 0,
          metrics: {
            mutationDate: targetDate,
            fileName: info.bestandsnaam ?? extracted.fileName,
            mirrorUpserted,
            mirrorDeleted,
            trackedParcelsUpdated,
          },
        })
        .catch(() => {});
    }

    return {
      status: "synced",
      mutationDate: targetDate,
      fileName: info.bestandsnaam ?? extracted.fileName,
      mutationsParsed: mutations.length,
      mirrorUpserted,
      mirrorDeleted,
      trackedParcelsUpdated,
      eventsEmitted,
    };
  } catch (err) {
    if (runId) {
      await pipelineRepo
        .finishPipelineRun({
          runId,
          status: "failed",
          itemsScanned: 0,
          itemsUpdated: 0,
          eventsEmitted: 0,
          deliveriesSent: 0,
          errorCount: 1,
          metrics: {
            mutationDate: targetDate,
            error: (err as Error).message,
          },
        })
        .catch(() => {});
    }
    return {
      status: "failed",
      mutationDate: targetDate,
      mutationsParsed: 0,
      mirrorUpserted: 0,
      mirrorDeleted: 0,
      trackedParcelsUpdated: 0,
      eventsEmitted: 0,
      reason: (err as Error).message,
    };
  }
}

/**
 * Helper voor organic write-through caching vanuit `EpOnlineService`:
 * slaat een vers opgehaald live RVO-energielabel direct op in `ep_energy_labels`.
 */
export function buildMirrorRecordFromLookup(params: {
  bagVerblijfsobjectId?: string | null;
  postcode?: string | null;
  huisnummer?: string | null;
  energielabel: string | null;
  energielabelGeldigTot: string | null;
  woningtype: string | null;
}): EpBulkLabelRecord | null {
  if (!params.energielabel) return null;
  const vboId =
    params.bagVerblijfsobjectId && /^\d{16}$/.test(params.bagVerblijfsobjectId.trim())
      ? params.bagVerblijfsobjectId.trim()
      : null;
  const postcode = normalizeEpPostcode(params.postcode);
  const huisnummer = normalizeEpHuisnummer(params.huisnummer);
  const lookupKey = buildEpLookupKey({
    bagVerblijfsobjectId: vboId,
    postcode,
    huisnummer,
  });
  if (!lookupKey) return null;
  return {
    lookupKey,
    bagVerblijfsobjectId: vboId,
    postcode,
    huisnummer,
    energielabel: params.energielabel,
    geldigTot: params.energielabelGeldigTot,
    woningtype: params.woningtype,
    registratiedatum: null,
  };
}
