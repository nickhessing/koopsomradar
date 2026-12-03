import { NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError } from "@/lib/data/repository";
import { getBillingRepository } from "@/lib/billing/repository";
import { MollieService } from "@/lib/billing/mollie";

export async function POST() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getBillingRepository();
    const current = await repo.getSubscriptionSummary(userId);

    if (
      MollieService.isConfigured() &&
      current.mollieCustomerId &&
      current.mollieSubscriptionId
    ) {
      await MollieService.cancelSubscription({
        customerId: current.mollieCustomerId,
        subscriptionId: current.mollieSubscriptionId,
      });
    }

    const updated = await repo.cancelSubscriptionRecord(userId);
    return NextResponse.json({ subscription: updated });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: (err as Error).message || "Opzeggen van abonnement mislukt" },
      { status: 500 }
    );
  }
}
