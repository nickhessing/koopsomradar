import { NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError, getPortfolioRepository } from "@/lib/data/repository";

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getPortfolioRepository();
    const summary = await repo.getAccountSummary(userId);
    return NextResponse.json(summary, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Kon accountgegevens niet ophalen" },
      { status: 500 }
    );
  }
}
