import { MollieService } from "./mollie";
import { renderInvoicePdfBuffer } from "./invoice-pdf";
import { getBillingRepository } from "./repository";
import type { ProductId } from "./products";
import type { ProcessPaymentResult } from "./types";
import { sendInvoiceEmail, type EmailDispatchResult } from "@/lib/email/resend";

export interface FulfillPaymentOutput extends ProcessPaymentResult {
  emailResult: EmailDispatchResult | null;
  recurringSubscriptionCreated: boolean;
}

/**
 * Volledig idempotente verwerking van een geslaagde Mollie-betaling:
 * 1. Atomische bijschrijving + factuurcreatie met JSONB-snapshot (`UNIQUE(mollie_payment_id)`).
 * 2. Indien Pro eerste mandaatbetaling: registreert maandelijks Mollie-abonnement.
 * 3. Genereert server-side PDF-factuur via `@react-pdf/renderer` en mailt via Resend.
 */
export async function fulfillPaidPayment(params: {
  userId: string;
  molliePaymentId: string;
  productId: ProductId;
  kind: "bundle" | "pro_initial" | "pro_recurring";
  mollieCustomerId?: string;
  mollieSubscriptionId?: string;
  origin?: string;
}): Promise<FulfillPaymentOutput> {
  const repo = await getBillingRepository();

  const result = await repo.processPaidPaymentIdempotent({
    userId: params.userId,
    molliePaymentId: params.molliePaymentId,
    productId: params.productId,
    mollieCustomerId: params.mollieCustomerId,
    mollieSubscriptionId: params.mollieSubscriptionId,
  });

  // Als deze webhook al eerder is verwerkt -> direct 200 OK zonder dubbele mail of abonnement
  if (result.alreadyProcessed) {
    return {
      ...result,
      emailResult: null,
      recurringSubscriptionCreated: false,
    };
  }

  let recurringSubscriptionCreated = false;
  if (
    params.kind === "pro_initial" &&
    params.mollieCustomerId &&
    MollieService.isConfigured()
  ) {
    try {
      const sub = await MollieService.createMonthlyProSubscription({
        customerId: params.mollieCustomerId,
        userId: params.userId,
        origin: params.origin,
      });
      const periodEnd = sub.nextPaymentDate
        ? new Date(sub.nextPaymentDate)
        : new Date(Date.now() + 30 * 86_400_000);
      await repo.setMollieSubscription(
        params.userId,
        sub.id,
        sub.status,
        periodEnd
      );
      recurringSubscriptionCreated = true;
    } catch (err) {
      console.error("[Mollie] Maandelijks Pro-abonnement aanmaken mislukt:", err);
    }
  }

  // Genereer PDF-factuur & verstuur via Resend (fout in e-mail mag credit-bijschrijving niet terugdraaien)
  let emailResult: EmailDispatchResult | null = null;
  try {
    const pdfBuffer = await renderInvoicePdfBuffer(result.invoice);
    const recipient = result.invoice.billingSnapshot.billingEmail;
    if (recipient) {
      emailResult = await sendInvoiceEmail({
        to: recipient,
        invoice: result.invoice,
        pdfBuffer,
      });
    }
  } catch (err) {
    console.error("[Factuur PDF/Email] Fout tijdens versturen:", err);
    emailResult = { sent: false, reason: (err as Error).message };
  }

  return {
    ...result,
    emailResult,
    recurringSubscriptionCreated,
  };
}
