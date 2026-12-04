import { NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError, getPortfolioRepository } from "@/lib/data/repository";

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.includes(";") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Bulk CSV-export voor gevolgde percelen en ontgrendelde koopsommen (Pro-feature).
 * Gebruikt UTF-8 BOM + puntkomma-scheiding zodat Microsoft Excel (NL) direct de
 * kolommen en eurotekens correct opent.
 */
export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const [account, parcels] = await Promise.all([
      repo.getAccountSummary(userId),
      repo.getAllFollowedParcels(userId),
    ]);

    if (!account.canExportCsv) {
      return NextResponse.json(
        {
          error:
            "Bulk CSV/Excel-export is beschikbaar met een KoopsomRadar Pro-abonnement.",
          code: "PRO_REQUIRED",
        },
        { status: 403 }
      );
    }

    const header = [
      "Kadastrale aanduiding",
      "BAG adres",
      "Postcode",
      "Huisnummer",
      "Energielabel",
      "Label geldig tot",
      "Bouwjaar",
      "Woningtype",
      "Gebruiksdoel",
      "Perceel (m²)",
      "Binnenruimte (m²)",
      "WOZ-waarde (EUR)",
      "WOZ-peildatum",
      "WOZ opgehaald op",
      "Koopsom (EUR)",
      "Prijs per m² perceel (EUR)",
      "Prijs per m² binnenruimte (EUR)",
      "Laatste transactiedatum",
      "Ontgrendelde transactiedatum",
      "Rechtensituatie datum",
      "Nieuwe mutatie",
      "Gevolgd sinds",
      "Omschrijving",
    ];

    const rows = parcels.map((p) => {
      const euros =
        p.unlockedKoopsomCents != null ? p.unlockedKoopsomCents / 100 : null;
      const euroPerPerceelM2 =
        euros != null && p.perceelOppervlakteM2 && p.perceelOppervlakteM2 > 0
          ? Math.round(euros / p.perceelOppervlakteM2)
          : "";
      const euroPerWoonM2 =
        euros != null && p.woonOppervlakteM2 && p.woonOppervlakteM2 > 0
          ? Math.round(euros / p.woonOppervlakteM2)
          : "";

      return [
        p.kadastraleAanduiding,
        p.bagAdres ?? "",
        p.postcode ?? "",
        p.huisnummer ?? "",
        p.energielabel ?? "",
        p.energielabelGeldigTot ?? "",
        p.bouwjaar ?? "",
        p.woningtype ?? "",
        p.gebruiksdoel ?? "",
        p.perceelOppervlakteM2 ?? "",
        p.woonOppervlakteM2 ?? "",
        p.wozWaardeEuro ?? "",
        p.wozPeildatum ?? "",
        p.wozFetchedAt ? p.wozFetchedAt.slice(0, 10) : "",
        euros != null ? euros.toFixed(2).replace(".", ",") : "",
        euroPerPerceelM2,
        euroPerWoonM2,
        p.latestTransactiedatum ?? p.unlockedTransactiedatum ?? "",
        p.unlockedTransactiedatum ?? "",
        p.unlockedRechtensituatieDatum ?? "",
        p.hasUnreadMutation ? "Ja (nieuwe transactie/mutatie)" : "Nee",
        p.followedAt ? p.followedAt.slice(0, 10) : "",
        p.omschrijving ?? "",
      ];
    });

    const csvBody = [header, ...rows]
      .map((line) => line.map(escapeCsvCell).join(";"))
      .join("\r\n");

    const utf8Bom = "\uFEFF";
    const filename = `koopsomradar-portefeuille-${new Date().toISOString().slice(0, 10)}.csv`;

    return new NextResponse(utf8Bom + csvBody, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "CSV-export mislukt" },
      { status: 500 }
    );
  }
}
