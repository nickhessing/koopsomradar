import { getAppUrl, getMollieConfig } from "@/lib/env";
import { BILLING_PRODUCTS, type ProductId } from "./products";

const MOLLIE_API_BASE = "https://api.mollie.com/v2";

export interface MolliePaymentMetadata {
  userId: string;
  productId: ProductId;
  kind: "bundle" | "pro_initial" | "pro_recurring";
}

export interface MolliePaymentObject {
  id: string;
  status: "open" | "canceled" | "pending" | "authorized" | "expired" | "failed" | "paid";
  sequenceType?: "oneoff" | "first" | "recurring";
  customerId?: string;
  subscriptionId?: string;
  amount: { value: string; currency: string };
  description: string;
  metadata?: MolliePaymentMetadata;
  _links?: {
    checkout?: { href: string };
  };
}

export interface MollieSubscriptionObject {
  id: string;
  customerId: string;
  status: "pending" | "active" | "canceled" | "suspended" | "completed";
  interval: string;
  amount: { value: string; currency: string };
  nextPaymentDate?: string;
}

async function mollieFetch<T>(
  path: string,
  options: { method?: string; body?: Record<string, unknown> } = {}
): Promise<T> {
  const cfg = getMollieConfig();
  if (!cfg.apiKey) {
    throw new Error("MOLLIE_API_KEY is niet geconfigureerd.");
  }

  const res = await fetch(`${MOLLIE_API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    cache: "no-store",
  });

  const data = (await res.json().catch(() => ({}))) as {
    detail?: string;
    title?: string;
  } & T;

  if (!res.ok) {
    throw new Error(
      `Mollie API fout (${res.status}): ${data.detail ?? data.title ?? "Onbekende fout"}`
    );
  }

  return data;
}

export const MollieService = {
  getMode() {
    return getMollieConfig().mode;
  },

  isConfigured(): boolean {
    return getMollieConfig().mode !== "demo";
  },

  async createCustomer(params: {
    userId: string;
    name: string;
    email: string;
  }): Promise<{ id: string }> {
    return mollieFetch<{ id: string }>("/customers", {
      method: "POST",
      body: {
        name: params.name,
        email: params.email,
        metadata: { userId: params.userId },
      },
    });
  },

  /**
   * Maakt een Mollie-betaling aan:
   * - Voor bundels: `sequenceType: "oneoff"` (iDEAL | Wero, creditcard)
   * - Voor Pro-abonnement: `sequenceType: "first"` (maakt direct SEPA/kaart-mandaat aan voor terugkerende incasso)
   */
  async createCheckoutPayment(params: {
    userId: string;
    productId: ProductId;
    customerId?: string;
    origin?: string;
  }): Promise<MolliePaymentObject> {
    const product = BILLING_PRODUCTS[params.productId];
    const cfg = getMollieConfig();
    const appUrl = getAppUrl(params.origin);
    const webhookUrl = cfg.webhookUrl ?? `${appUrl}/api/webhooks/mollie`;

    const isPro = product.kind === "subscription";
    const metadata: MolliePaymentMetadata = {
      userId: params.userId,
      productId: params.productId,
      kind: isPro ? "pro_initial" : "bundle",
    };

    const body: Record<string, unknown> = {
      amount: {
        currency: "EUR",
        value: product.mollieValueInclVat,
      },
      description: product.description,
      redirectUrl: `${appUrl}/dashboard/facturen?checkout=success&product=${product.id}`,
      cancelUrl: `${appUrl}/prijzen?checkout=canceled`,
      metadata,
    };

    // Mollie weigert localhost webhook-URLs; stuur alleen mee indien publiek HTTPS
    if (webhookUrl.startsWith("https://")) {
      body.webhookUrl = webhookUrl;
    }

    if (params.customerId) {
      body.customerId = params.customerId;
    }

    if (isPro) {
      body.sequenceType = "first";
    } else {
      body.sequenceType = "oneoff";
    }

    return mollieFetch<MolliePaymentObject>("/payments", {
      method: "POST",
      body,
    });
  },

  /**
   * Registreert het terugkerende maandelijkse Pro-abonnement (€ 22,99 incl. 21% btw)
   * nadat de eerste mandaatbetaling (`sequenceType: "first"`) is geslaagd.
   */
  async createMonthlyProSubscription(params: {
    customerId: string;
    userId: string;
    origin?: string;
  }): Promise<MollieSubscriptionObject> {
    const product = BILLING_PRODUCTS.pro_monthly;
    const cfg = getMollieConfig();
    const appUrl = getAppUrl(params.origin);
    const webhookUrl = cfg.webhookUrl ?? `${appUrl}/api/webhooks/mollie`;

    const startDate = new Date();
    startDate.setMonth(startDate.getMonth() + 1);
    const startDateIso = startDate.toISOString().slice(0, 10);

    const body: Record<string, unknown> = {
      amount: {
        currency: "EUR",
        value: product.mollieValueInclVat,
      },
      interval: "1 month",
      startDate: startDateIso,
      description: product.description,
      metadata: {
        userId: params.userId,
        productId: "pro_monthly",
        kind: "pro_recurring",
      } satisfies MolliePaymentMetadata,
    };

    if (webhookUrl.startsWith("https://")) {
      body.webhookUrl = webhookUrl;
    }

    return mollieFetch<MollieSubscriptionObject>(
      `/customers/${encodeURIComponent(params.customerId)}/subscriptions`,
      { method: "POST", body }
    );
  },

  async cancelSubscription(params: {
    customerId: string;
    subscriptionId: string;
  }): Promise<MollieSubscriptionObject> {
    return mollieFetch<MollieSubscriptionObject>(
      `/customers/${encodeURIComponent(params.customerId)}/subscriptions/${encodeURIComponent(params.subscriptionId)}`,
      { method: "DELETE" }
    );
  },

  async getPayment(paymentId: string): Promise<MolliePaymentObject> {
    return mollieFetch<MolliePaymentObject>(
      `/payments/${encodeURIComponent(paymentId)}`
    );
  },
};
