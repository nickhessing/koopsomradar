export type ProductId = "bundle_10" | "bundle_50" | "bundle_100" | "pro_monthly";

export interface BillingProduct {
  id: ProductId;
  name: string;
  description: string;
  kind: "bundle" | "subscription";
  credits: number;
  /** Bedrag excl. 21% btw in eurocenten */
  amountExclVatCents: number;
  /** 21% Nederlandse btw in eurocenten */
  vatAmountCents: number;
  /** Totaalbedrag incl. 21% btw in eurocenten */
  amountInclVatCents: number;
  /** Mollie decimal string incl. btw (bijv. "9.08") */
  mollieValueInclVat: string;
  unitPriceLabel: string;
  featured?: boolean;
}

export const DUTCH_VAT_RATE = 0.21;

export function calculateVatBreakdown(amountExclVatCents: number): {
  amountExclVatCents: number;
  vatAmountCents: number;
  amountInclVatCents: number;
  mollieValueInclVat: string;
} {
  const vatAmountCents = Math.round(amountExclVatCents * DUTCH_VAT_RATE);
  const amountInclVatCents = amountExclVatCents + vatAmountCents;
  return {
    amountExclVatCents,
    vatAmountCents,
    amountInclVatCents,
    mollieValueInclVat: (amountInclVatCents / 100).toFixed(2),
  };
}

function buildProduct(
  spec: Omit<
    BillingProduct,
    "vatAmountCents" | "amountInclVatCents" | "mollieValueInclVat"
  >
): BillingProduct {
  const vat = calculateVatBreakdown(spec.amountExclVatCents);
  return {
    ...spec,
    ...vat,
  };
}

export const BILLING_PRODUCTS: Record<ProductId, BillingProduct> = {
  bundle_10: buildProduct({
    id: "bundle_10",
    name: "Starter Bundel (10 credits)",
    description: "KoopsomRadar — 10 koopsom-credits (losse bundel)",
    kind: "bundle",
    credits: 10,
    amountExclVatCents: 750, // € 7,50 excl. btw -> € 9,08 incl. btw
    unitPriceLabel: "€ 0,75 / credit",
  }),
  bundle_50: buildProduct({
    id: "bundle_50",
    name: "Portefeuille Bundel (50 credits)",
    description: "KoopsomRadar — 50 koopsom-credits (losse bundel)",
    kind: "bundle",
    credits: 50,
    amountExclVatCents: 3000, // € 30,00 excl. btw -> € 36,30 incl. btw
    unitPriceLabel: "€ 0,60 / credit",
    featured: true,
  }),
  bundle_100: buildProduct({
    id: "bundle_100",
    name: "Kantoor Bundel (100 credits)",
    description: "KoopsomRadar — 100 koopsom-credits (losse bundel)",
    kind: "bundle",
    credits: 100,
    amountExclVatCents: 5500, // € 55,00 excl. btw -> € 66,55 incl. btw
    unitPriceLabel: "€ 0,55 / credit",
  }),
  pro_monthly: buildProduct({
    id: "pro_monthly",
    name: "KoopsomRadar Pro (Maandelijks)",
    description:
      "KoopsomRadar Pro abonnement — 30 maandelijkse credits, 500 percelen & CSV-export",
    kind: "subscription",
    credits: 30,
    amountExclVatCents: 1900, // € 19,00 excl. btw -> € 22,99 incl. btw
    unitPriceLabel: "30 credits / mnd + monitoring",
    featured: true,
  }),
};

export const CREDIT_BUNDLES_LIST: BillingProduct[] = [
  BILLING_PRODUCTS.bundle_10,
  BILLING_PRODUCTS.bundle_50,
  BILLING_PRODUCTS.bundle_100,
];

export function formatEuroExactFromCents(cents: number): string {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}
