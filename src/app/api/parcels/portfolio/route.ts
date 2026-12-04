import { NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError, getPortfolioRepository } from "@/lib/data/repository";

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const [parcels, account] = await Promise.all([
      repo.getAllFollowedParcels(userId),
      repo.getAccountSummary(userId),
    ]);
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
