import { formatDutchDate } from "@/lib/utils";

function formatGebruiksdoelNl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower === "woonfunctie") return "woonfunctie";
  return lower;
}

/**
 * Verwijdert een eventueel verouderde "Laatste geregistreerde verkoopdatum: ..." zin
 * uit een gecachete omschrijving wanneer een oude mock-datum wordt opgeschoond.
 */
export function stripSaleDateSentence(
  omschrijving: string | null | undefined
): string | null {
  if (!omschrijving) return null;
  const cleaned = omschrijving
    .replace(/\s*Laatste geregistreerde verkoopdatum:\s*[^.]+\./gi, "")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Genereert een feitelijke, heldere Nederlandse perceel- en objectomschrijving op basis
 * van officiële openbare registers (PDOK BRK, BAG, RVO EP-Online, WOZ) en laatste transactiedatum.
 * Puur client- en server-geschikt zonder externe afhankelijkheden.
 */
export function buildParcelSummaryText(facts: {
  kadastraleAanduiding: string;
  bagAdres?: string | null;
  woningtype?: string | null;
  gebruiksdoel?: string | null;
  bouwjaar?: number | null;
  woonOppervlakteM2?: number | null;
  perceelOppervlakteM2?: number | null;
  energielabel?: string | null;
  energielabelGeldigTot?: string | null;
  wozWaardeEuro?: number | null;
  wozPeildatum?: string | null;
  latestTransactiedatum?: string | null;
}): string | null {
  const shortAdres = facts.bagAdres?.split(",")[0]?.trim() || null;
  const subject = shortAdres
    ? `${shortAdres} (${facts.kadastraleAanduiding})`
    : `Perceel ${facts.kadastraleAanduiding}`;

  const sentences: string[] = [];

  // Zin 1: type / functie + bouwjaar + oppervlakten
  const objectLabel = facts.woningtype
    ? `een ${facts.woningtype.toLowerCase()}`
    : facts.gebruiksdoel
      ? `een object met ${formatGebruiksdoelNl(facts.gebruiksdoel)}`
      : "een kadastraal perceel";

  const bouwjaarPart =
    facts.bouwjaar != null && facts.bouwjaar >= 1500
      ? ` uit ${facts.bouwjaar}`
      : "";

  const sizeParts: string[] = [];
  if (facts.woonOppervlakteM2 != null && facts.woonOppervlakteM2 > 0) {
    sizeParts.push(
      `${facts.woonOppervlakteM2.toLocaleString("nl-NL")} m² binnenruimte`
    );
  }
  if (facts.perceelOppervlakteM2 != null && facts.perceelOppervlakteM2 > 0) {
    sizeParts.push(
      `een perceel van ${facts.perceelOppervlakteM2.toLocaleString("nl-NL")} m²`
    );
  }

  const hasDetail =
    Boolean(facts.woningtype) ||
    Boolean(facts.gebruiksdoel) ||
    facts.bouwjaar != null ||
    sizeParts.length > 0;

  if (hasDetail) {
    const sizeText =
      sizeParts.length === 2
        ? ` met ${sizeParts[0]} en ${sizeParts[1]}`
        : sizeParts.length === 1
          ? ` met ${sizeParts[0]}`
          : "";
    sentences.push(`${subject} is ${objectLabel}${bouwjaarPart}${sizeText}.`);
  }

  // Zin 2: officieel RVO energielabel
  if (facts.energielabel) {
    const validText = facts.energielabelGeldigTot
      ? ` (geldig t/m ${formatDutchDate(facts.energielabelGeldigTot)})`
      : "";
    sentences.push(`Geregistreerd energielabel: ${facts.energielabel}${validText}.`);
  }

  // Zin 3: officiële WOZ-waarde (indien bekend voor gevolgde/gekochte woningen)
  if (facts.wozWaardeEuro != null && facts.wozWaardeEuro > 0) {
    const formattedWoz = new Intl.NumberFormat("nl-NL", {
      style: "currency",
      currency: "EUR",
      maximumFractionDigits: 0,
    }).format(facts.wozWaardeEuro);
    const peilText = facts.wozPeildatum
      ? ` (peildatum ${formatDutchDate(facts.wozPeildatum)})`
      : "";
    sentences.push(`Actuele WOZ-waarde: ${formattedWoz}${peilText}.`);
  }

  // Zin 4: laatst bekende transactiedatum
  if (facts.latestTransactiedatum) {
    sentences.push(
      `Laatste geregistreerde verkoopdatum: ${formatDutchDate(facts.latestTransactiedatum)}.`
    );
  }

  return sentences.length > 0 ? sentences.join(" ") : null;
}
