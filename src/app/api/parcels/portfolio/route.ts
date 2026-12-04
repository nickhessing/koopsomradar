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

    // Warm maximaal 8 ontbrekende percelen stil op de achtergrond op (0ms vertraging);
    // grotere aantallen worden door de client-batchwachtrij (`/api/parcels/enrich-batch`)
    // rustig en met voortgangsindicator verwerkt.
    const candidatesForBackfill = parcels
      .filter(
        (p) =>
          p.wozFetchedAt == null ||
          p.omschrijving == null ||
          (p.wozWaardeEuro != null &&
            (!p.wozHistory || p.wozHistory.length === 0))
      )
      .slice(0, 8);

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
