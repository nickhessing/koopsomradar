import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError } from "@/lib/data/repository";
import { BILLING_PRODUCTS, type ProductId } from "@/lib/billing/products";
import { MollieService } from "@/lib/billing/mollie";
import { getBillingRepository } from "@/lib/billing/repository";
import { fulfillPaidPayment } from "@/lib/billing/webhook-processor";

const CheckoutBodySchema = z.object({
  productId: z.enum(["bundle_10", "bundle_50", "bundle_100", "pro_monthly"]),
});

export async function POST(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = CheckoutBodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Ongeldig product geselecteerd" },
        { status: 400 }
      );
    }

    const productId: ProductId = parsed.data.productId;
    const product = BILLING_PRODUCTS[productId];
    const userId = await getCurrentUserId();
    const repo = await getBillingRepository();
    const origin = request.nextUrl.origin;

    // Live / Test Mollie-modus wanneer `MOLLIE_API_KEY` is geconfigureerd
    if (MollieService.isConfigured()) {
      const customerInfo = await repo.getOrCreateMollieCustomerInfo(userId);
      let customerId = customerInfo.mollieCustomerId ?? undefined;

      if (!customerId) {
        const created = await MollieService.createCustomer({
          userId,
          name: customerInfo.name,
          email: customerInfo.email,
        });
        customerId = created.id;
        await repo.setMollieCustomerId(userId, customerId);
      }

      const payment = await MollieService.createCheckoutPayment({
        userId,
        productId,
        customerId,
        origin,
      });

      const checkoutUrl = payment._links?.checkout?.href;
      if (!checkoutUrl) {
        throw new Error("Mollie gaf geen checkout-URL terug");
      }

      return NextResponse.json({
        mode: MollieService.getMode(),
        paymentId: payment.id,
        checkoutUrl,
      });
    }

    // Demo-modus (zonder MOLLIE_API_KEY): doorloopt exact dezelfde idempotente webhook- en factuurpipeline
    const demoPaymentId = `tr_demo_${crypto.randomBytes(6).toString("hex")}`;
    const fulfilled = await fulfillPaidPayment({
      userId,
      molliePaymentId: demoPaymentId,
      productId,
      kind: product.kind === "subscription" ? "pro_initial" : "bundle",
      origin,
    });

    return NextResponse.json({
      mode: "demo",
      paymentId: demoPaymentId,
      checkoutUrl: null,
      invoice: fulfilled.invoice,
      creditsAdded: fulfilled.creditsAdded,
      newCreditsBalance: fulfilled.newCreditsBalance,
      subscriptionTier: fulfilled.subscriptionTier,
      emailResult: fulfilled.emailResult,
    });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: (err as Error).message || "Checkout starten mislukt" },
      { status: 500 }
    );
  }
}
