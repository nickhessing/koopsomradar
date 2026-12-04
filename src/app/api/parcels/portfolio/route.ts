import { after, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import {
  AppError,
  enrichFollowedParcelsInBackground,
  getPortfolioRepository,
} from "@/lib/data/repository";

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const [parcels, account] = await Promise.all([
      repo.getAllFollowedParcels(userId),
      repo.getAccountSummary(userId),
    ]);

    // Vul ontbrekende WOZ-waarden of verouderde transactiedatum-pings voor reeds
    // gevolgde/gekochte woningen geruisloos op de achtergrond aan (0ms vertraging).
    const candidatesForBackfill = parcels
      .filter(
        (p) =>
          p.wozWaardeEuro == null ||
          p.omschrijving == null ||
          (p.unlockedKoopsomCents == null && p.latestTransactiedatum == null)
      )
      .slice(0, 25);

    if (candidatesForBackfill.length > 0) {
      after(async () => {
        await enrichFollowedParcelsInBackground(
          candidatesForBackfill.map((p) => ({
            kadastraleAanduiding: p.kadastraleAanduiding,
            bagAdres: p.bagAdres,
            postcode: p.postcode,
            huisnummer: p.huisnummer,
            bagVerblijfsobjectId: p.bagVerblijfsobjectId,
            perceelOppervlakteM2: p.perceelOppervlakteM2,
            woonOppervlakteM2: p.woonOppervlakteM2,
            centroidMercator: p.centroidMercator,
            centroidLngLat: p.centroidLngLat,
          }))
        );
      });
    }

    return NextResponse.json(
      { parcels, account },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Kon portefeuille niet ophalen" },
      { status: 500 }
    );
  }
}
