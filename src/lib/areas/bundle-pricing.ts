/**
 * Optie A — Slimme bundelstaffel voor Postcode 6 & Straat koopsom-pakketten.
 *
 * - 0 panden met transactie: 0 credits
 * - 1 t/m 14 panden: werkelijk aantal credits (klant betaalt nooit te veel voor een kleine straat/PC6)
 * - 15 t/m 25 panden: vast bundeltarief van 15 credits (tot 40% korting)
 * - 26 t/m 100 panden: 15 credits + 25% bundelkorting op elk extra pand boven 25
 */

export const BUNDLE_FLAT_PRICE_CREDITS = 15;
export const BUNDLE_FLAT_INCLUDED_CAP = 25;
export const BUNDLE_OVERAGE_DISCOUNT_FACTOR = 0.75;
export const BUNDLE_MAX_PARCELS_PER_ORDER = 100;

export interface AreaBundlePriceQuote {
  /** Aantal nieuw te ontgrendelen panden met verkooptransactie (gemaximeerd op 100) */
  eligibleCount: number;
  /** Bundelprijs in credits */
  bundleCredits: number;
  /** Normale stuksprijs (1 credit per pand) */
  regularCredits: number;
  /** Besparing in credits t.o.v. los ontgrendelen */
  savingsCredits: number;
  /** Korte Nederlandse uitleg van de toegepaste staffel */
  tierLabel: string;
  /** True als het aantal panden op de bovengrens (100) is afgekapt */
  isCapped: boolean;
}

export function calculateAreaBundlePrice(
  rawEligibleCount: number
): AreaBundlePriceQuote {
  const safeCount = Math.max(0, Math.floor(rawEligibleCount));
  const isCapped = safeCount > BUNDLE_MAX_PARCELS_PER_ORDER;
  const eligibleCount = Math.min(safeCount, BUNDLE_MAX_PARCELS_PER_ORDER);

  if (eligibleCount === 0) {
    return {
      eligibleCount: 0,
      bundleCredits: 0,
      regularCredits: 0,
      savingsCredits: 0,
      tierLabel: "Geen nieuwe verkopen te ontgrendelen",
      isCapped: false,
    };
  }

  if (eligibleCount < BUNDLE_FLAT_PRICE_CREDITS) {
    return {
      eligibleCount,
      bundleCredits: eligibleCount,
      regularCredits: eligibleCount,
      savingsCredits: 0,
      tierLabel: "Werkelijk aantal (voordeliger dan 15 cr)",
      isCapped,
    };
  }

  if (eligibleCount <= BUNDLE_FLAT_INCLUDED_CAP) {
    return {
      eligibleCount,
      bundleCredits: BUNDLE_FLAT_PRICE_CREDITS,
      regularCredits: eligibleCount,
      savingsCredits: eligibleCount - BUNDLE_FLAT_PRICE_CREDITS,
      tierLabel: `Vast ${BUNDLE_FLAT_PRICE_CREDITS}-credits bundeltarief (t/m ${BUNDLE_FLAT_INCLUDED_CAP} panden)`,
      isCapped,
    };
  }

  const overage = eligibleCount - BUNDLE_FLAT_INCLUDED_CAP;
  const bundleCredits =
    BUNDLE_FLAT_PRICE_CREDITS + Math.ceil(overage * BUNDLE_OVERAGE_DISCOUNT_FACTOR);

  return {
    eligibleCount,
    bundleCredits,
    regularCredits: eligibleCount,
    savingsCredits: Math.max(0, eligibleCount - bundleCredits),
    tierLabel: `${BUNDLE_FLAT_PRICE_CREDITS} cr (eerste ${BUNDLE_FLAT_INCLUDED_CAP}) + 25% korting op extra panden`,
    isCapped,
  };
}
