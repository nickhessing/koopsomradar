import { NextRequest, NextResponse } from "next/server";
import { MollieService } from "@/lib/billing/mollie";
import { fulfillPaidPayment } from "@/lib/billing/webhook-processor";
import { BILLING_PRODUCTS, type ProductId } from "@/lib/billing/products";

/**
 * Idempotente Mollie Webhook (`POST /api/webhooks/mollie`).
 * - Leest het `id` uit `application/x-www-form-urlencoded` (standaard Mollie-formaat) of JSON.
 * - Verifieert de betaalstatus altijd server-side bij de Mollie API (`GET /v2/payments/:id`).
 * - Verwerkt betaalde transacties exact één keer (`UNIQUE(mollie_payment_id)` + `FOR UPDATE`).
 */
export async function POST(request: NextRequest) {
  try {
    let paymentId: string | null = null;
    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formData = await request.formData();
      const rawId = formData.get("id");
      paymentId = typeof rawId === "string" ? rawId.trim() : null;
    } else if (contentType.includes("application/json")) {
      const body = (await request.json().catch(() => ({}))) as { id?: string };
      paymentId = typeof body.id === "string" ? body.id.trim() : null;
    } else {
      const text = await request.text();
      const params = new URLSearchParams(text);
      paymentId = params.get("id")?.trim() ?? null;
    }

    if (!paymentId) {
      return NextResponse.json(
        { error: "Mollie payment id ontbreekt" },
        { status: 400 }
      );
    }

    if (!MollieService.isConfigured()) {
      return NextResponse.json(
        { received: true, mode: "demo", message: "MOLLIE_API_KEY niet geconfigureerd" },
        { status: 200 }
      );
    }

    // Haal gezaghebbende betaalstatus op bij Mollie API
    const payment = await MollieService.getPayment(paymentId);

    if (payment.status !== "paid") {
      return NextResponse.json({
        received: true,
        paymentId: payment.id,
        status: payment.status,
        processed: false,
      });
    }

    const meta = payment.metadata;
    const productId = meta?.productId as ProductId | undefined;
    const userId = meta?.userId;

    if (!userId || !productId || !BILLING_PRODUCTS[productId]) {
      console.error("[Mollie Webhook] Ongeldige metadata op betaling:", payment.id);
      return NextResponse.json(
        { received: true, error: "Metadata onvolledig" },
        { status: 200 }
      );
    }

    const kind =
      meta?.kind ??
      (payment.sequenceType === "recurring"
        ? "pro_recurring"
        : payment.sequenceType === "first"
          ? "pro_initial"
          : "bundle");

    const fulfilled = await fulfillPaidPayment({
      userId,
      molliePaymentId: payment.id,
      productId,
      kind,
      mollieCustomerId: payment.customerId,
      mollieSubscriptionId: payment.subscriptionId,
      origin: request.nextUrl.origin,
    });

    return NextResponse.json({
      received: true,
      paymentId: payment.id,
      alreadyProcessed: fulfilled.alreadyProcessed,
      invoiceNumber: fulfilled.invoice.invoiceNumber,
      creditsAdded: fulfilled.creditsAdded,
    });
  } catch (err) {
    console.error("[Mollie Webhook] Fout bij verwerken:", err);
    return NextResponse.json(
      { error: "Webhook verwerking mislukt" },
      { status: 500 }
    );
  }
}
