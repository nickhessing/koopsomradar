import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { fetchAreaParcels } from "@/lib/areas/pdok-cbs";
import {
  BUNDLE_MAX_PARCELS_PER_ORDER,
  calculateAreaBundlePrice,
} from "@/lib/areas/bundle-pricing";
import { AltumTransactionService } from "@/lib/altum/service";
import { AppError, getPortfolioRepository } from "@/lib/data/repository";
import { lngLatToWebMercator } from "@/lib/utils";
import type { AreaLinkedParcel } from "@/lib/areas/types";

type BundleAreaLevel = "postcode6" | "straat";

const BundleLevelSchema = z.enum(["postcode6", "straat"]);

const BundleUnlockBodySchema = z.object({
  level: BundleLevelSchema,
  code: z.string().trim().min(2).max(96),
  name: z.string().trim().max(160).optional(),
  autoFollow: z.boolean().optional(),
});

interface EvaluatedAreaBundle {
  level: BundleAreaLevel;
  code: string;
  totalParcelsInArea: number;
  withTransactionCount: number;
  noTransactionCount: number;
  alreadyUnlockedCount: number;
  eligibleParcels: Array<
    AreaLinkedParcel & { latestTransactiedatum: string | null }
  >;
  quote: ReturnType<typeof calculateAreaBundlePrice>;
}

/**
 * 0-credit evaluatie van een Postcode 6 of Straat:
 * 1. Haalt alle unieke kadastrale percelen in het gebied op via PDOK BAG/BRK (gratis)
 * 2. Checkt met Altum AI `/v2/transaction/ping` (0 credits) welke panden een verkoop hebben
 * 3. Filtert panden die deze gebruiker al eerder heeft ontgrendeld eruit (nooit dubbel betalen)
 * 4. Berekent de Optie A bundelprijs (15 cr voor 15–25 panden, <15 werkelijk aantal, >25 met 25% korting)
 */
async function evaluateAreaBundle(
  userId: string,
  level: BundleAreaLevel,
  code: string,
  signal?: AbortSignal
): Promise<EvaluatedAreaBundle> {
  const repo = await getPortfolioRepository();

  const [areaRes, userPortfolio] = await Promise.all([
    fetchAreaParcels({
      level,
      code,
      limit: BUNDLE_MAX_PARCELS_PER_ORDER,
      signal,
    }),
    repo.getAllFollowedParcels(userId),
  ]);

  const parcels = areaRes.parcels;
  const userByCode = new Map(
    userPortfolio.map((p) => [p.kadastraleAanduiding.trim().toUpperCase(), p])
  );

  // Alleen pingen voor percelen die deze gebruiker nog niet actueel ontgrendeld heeft
  const toPing: AreaLinkedParcel[] = [];
  let alreadyUnlockedCount = 0;

  for (const parcel of parcels) {
    const normCode = parcel.kadastraleAanduiding.trim().toUpperCase();
    const existing = userByCode.get(normCode);
    if (existing && existing.unlockedKoopsomCents != null && !existing.hasUnreadMutation) {
      alreadyUnlockedCount++;
    } else {
      toPing.push(parcel);
    }
  }

  const pingMap =
    toPing.length > 0
      ? await AltumTransactionService.pingBatch(
          toPing.map((p) => ({
            kadastraleAanduiding: p.kadastraleAanduiding,
            bagAdres: p.bagAdres,
            postcode: p.postcode ?? null,
            huisnummer: p.huisnummer ?? null,
          })),
          signal
        )
      : new Map();

  const eligibleParcels: Array<
    AreaLinkedParcel & { latestTransactiedatum: string | null }
  > = [];
  let noTransactionCount = 0;

  for (const parcel of toPing) {
    const normCode = parcel.kadastraleAanduiding.trim().toUpperCase();
    const ping = pingMap.get(normCode);
    const existing = userByCode.get(normCode);
    const hasTx = Boolean(
      ping?.hasTransaction ||
        ping?.latestTransactiedatum ||
        existing?.hasUnreadMutation ||
        existing?.latestTransactiedatum
    );

    if (hasTx) {
      eligibleParcels.push({
        ...parcel,
        latestTransactiedatum:
          ping?.latestTransactiedatum ?? existing?.latestTransactiedatum ?? null,
      });
    } else {
      noTransactionCount++;
    }
  }

  const withTransactionCount = alreadyUnlockedCount + eligibleParcels.length;
  const quote = calculateAreaBundlePrice(eligibleParcels.length);

  return {
    level,
    code,
    totalParcelsInArea: parcels.length,
    withTransactionCount,
    noTransactionCount,
    alreadyUnlockedCount,
    eligibleParcels: eligibleParcels.slice(0, BUNDLE_MAX_PARCELS_PER_ORDER),
    quote,
  };
}

/**
 * GET /api/areas/bundle?level=postcode6|straat&code=...
 * 0-credit offerte voor een complete Postcode 6 of Straat koopsom-bundel.
 */
export async function GET(request: NextRequest) {
  const rawLevel = request.nextUrl.searchParams.get("level");
  const code = request.nextUrl.searchParams.get("code")?.trim() ?? "";

  const parsedLevel = BundleLevelSchema.safeParse(rawLevel);
  if (!parsedLevel.success || !code) {
    return NextResponse.json(
      { error: "Ongeldige parameters: alleen 'postcode6' of 'straat' met code ondersteund." },
      { status: 400 }
    );
  }

  try {
    const userId = await getCurrentUserId();
    const evaluated = await evaluateAreaBundle(
      userId,
      parsedLevel.data,
      code,
      request.signal
    );

    return NextResponse.json(
      {
        level: evaluated.level,
        code: evaluated.code,
        totalParcelsInArea: evaluated.totalParcelsInArea,
        withTransactionCount: evaluated.withTransactionCount,
        noTransactionCount: evaluated.noTransactionCount,
        alreadyUnlockedCount: evaluated.alreadyUnlockedCount,
        eligibleCount: evaluated.quote.eligibleCount,
        bundleCredits: evaluated.quote.bundleCredits,
        regularCredits: evaluated.quote.regularCredits,
        savingsCredits: evaluated.quote.savingsCredits,
        tierLabel: evaluated.quote.tierLabel,
        isCapped: evaluated.quote.isCapped,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store, max-age=0" },
      }
    );
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Kon bundelofferte voor dit gebied niet berekenen." },
      { status: 500 }
    );
  }
}

/**
 * POST /api/areas/bundle
 * Ontgrendelt alle verkochte panden in een Postcode 6 of Straat in één ACID-transactie
 * tegen het Optie A bundeltarief (15 cr voor 15–25 panden) en voegt ze direct toe aan Mijn Omgeving.
 */
export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = BundleUnlockBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldige bundelaanvraag", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { level, code, name, autoFollow = true } = parsed.data;
    const userId = await getCurrentUserId();
    const evaluated = await evaluateAreaBundle(userId, level, code, request.signal);

    const repo = await getPortfolioRepository();

    if (evaluated.eligibleParcels.length === 0) {
      const account = await repo.getAccountSummary(userId);
      return NextResponse.json(
        {
          creditsChargedTotal: 0,
          creditsRefundedTotal: 0,
          savingsCredits: 0,
          newCreditsBalance: account.creditsBalance,
          alreadyUnlockedCount: evaluated.alreadyUnlockedCount,
          newlyUnlockedCount: 0,
          failedCount: 0,
          results: [],
          account,
        },
        {
          status: 200,
          headers: { "Cache-Control": "no-store, max-age=0" },
        }
      );
    }

    const label = name?.trim() || code.replace(/^(PC6-|STR-)/i, "");
    const unlockInputs = evaluated.eligibleParcels.map((p) => ({
      kadastraleAanduiding: p.kadastraleAanduiding.trim().toUpperCase(),
      bagAdres: p.bagAdres,
      postcode: p.postcode ?? null,
      huisnummer: p.huisnummer ?? null,
      bagVerblijfsobjectId: p.adresseerbaarobjectId ?? null,
      perceelOppervlakteM2: p.perceelOppervlakteM2 ?? null,
      woonOppervlakteM2: p.woonOppervlakteM2 ?? null,
      centroidMercator: lngLatToWebMercator(
        p.centroidLngLat[0],
        p.centroidLngLat[1]
      ),
      centroidLngLat: p.centroidLngLat,
    }));

    const unlockRes = await repo.unlockParcelsBulk(userId, unlockInputs, {
      overrideCreditsTotal: evaluated.quote.bundleCredits,
      computeCreditsForCount: (count) =>
        calculateAreaBundlePrice(count).bundleCredits,
      transactionDescription: `Koopsom-bundel ${label} (${evaluated.quote.eligibleCount} panden · ${evaluated.quote.bundleCredits} cr)`,
      autoFollow,
    });

    const [portfolioParcels, account] = await Promise.all([
      repo.getAllFollowedParcels(userId),
      repo.getAccountSummary(userId),
    ]);

    return NextResponse.json(
      {
        ...unlockRes,
        savingsCredits: Math.max(
          0,
          unlockRes.newlyUnlockedCount - unlockRes.creditsChargedTotal
        ),
        portfolioParcels,
        account,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store, max-age=0" },
      }
    );
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Kon koopsom-bundel niet ontgrendelen." },
      { status: 500 }
    );
  }
}
