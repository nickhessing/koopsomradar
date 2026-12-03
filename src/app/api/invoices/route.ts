import { NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError } from "@/lib/data/repository";
import { getBillingRepository } from "@/lib/billing/repository";

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getBillingRepository();
    const [invoices, transactions, subscription] = await Promise.all([
      repo.listInvoices(userId),
      repo.listCreditTransactions(userId),
      repo.getSubscriptionSummary(userId),
    ]);

    return NextResponse.json({ invoices, transactions, subscription });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Kon facturen niet ophalen" },
      { status: 500 }
    );
  }
}
