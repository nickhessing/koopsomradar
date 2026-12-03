import type { SubscriptionTier } from "@/lib/data/types";

export interface BillingProfileData {
  companyName: string;
  kvkNumber: string;
  vatNumber: string;
  streetAddress: string;
  postalCode: string;
  city: string;
  country: string;
  billingEmail: string;
}

export interface BillingSnapshot {
  companyName: string | null;
  kvkNumber: string | null;
  vatNumber: string | null;
  streetAddress: string | null;
  postalCode: string | null;
  city: string | null;
  country: string;
  billingEmail: string;
  customerName: string | null;
  capturedAt: string;
}

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  userId: string;
  molliePaymentId: string;
  description: string;
  amountExclVat: number;
  vatAmount: number;
  amountInclVat: number;
  billingSnapshot: BillingSnapshot;
  pdfUrl: string;
  createdAt: string;
}

export interface CreditTransactionRecord {
  id: string;
  amount: number;
  type: "bundle_purchase" | "subscription_grant" | "lookup" | "refund";
  invoiceId: string | null;
  description: string;
  createdAt: string;
}

export interface SubscriptionSummary {
  tier: SubscriptionTier;
  status: string | null;
  mollieCustomerId: string | null;
  mollieSubscriptionId: string | null;
  currentPeriodEnd: string | null;
  creditsBalance: number;
  mollieMode: "live" | "test" | "demo";
  resendConfigured: boolean;
}

export interface ProcessPaymentResult {
  alreadyProcessed: boolean;
  invoice: InvoiceRecord;
  creditsAdded: number;
  newCreditsBalance: number;
  subscriptionTier: SubscriptionTier;
}
