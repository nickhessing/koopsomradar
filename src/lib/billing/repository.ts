import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  checkDatabaseHealth,
  AppError,
  getDemoStore,
} from "@/lib/data/repository";
import { getMollieConfig, getResendConfig } from "@/lib/env";
import { BILLING_PRODUCTS, type ProductId } from "./products";
import type {
  BillingProfileData,
  BillingSnapshot,
  CreditTransactionRecord,
  InvoiceRecord,
  ProcessPaymentResult,
  SubscriptionSummary,
} from "./types";
import type { SubscriptionTier } from "@/lib/data/types";

export interface BillingRepository {
  getBillingProfile(userId: string): Promise<BillingProfileData>;
  upsertBillingProfile(
    userId: string,
    data: BillingProfileData
  ): Promise<BillingProfileData>;
  getSubscriptionSummary(userId: string): Promise<SubscriptionSummary>;
  getOrCreateMollieCustomerInfo(userId: string): Promise<{
    email: string;
    name: string;
    mollieCustomerId: string | null;
  }>;
  setMollieCustomerId(userId: string, customerId: string): Promise<void>;
  setMollieSubscription(
    userId: string,
    subscriptionId: string,
    status: string,
    currentPeriodEnd: Date
  ): Promise<void>;
  cancelSubscriptionRecord(userId: string): Promise<SubscriptionSummary>;
  listInvoices(userId: string): Promise<InvoiceRecord[]>;
  getInvoiceById(userId: string, invoiceId: string): Promise<InvoiceRecord | null>;
  listCreditTransactions(userId: string): Promise<CreditTransactionRecord[]>;
  processPaidPaymentIdempotent(params: {
    userId: string;
    molliePaymentId: string;
    productId: ProductId;
    mollieSubscriptionId?: string;
    mollieCustomerId?: string;
  }): Promise<ProcessPaymentResult>;
}

function formatInvoiceNumber(seq: number, date = new Date()): string {
  const year = date.getFullYear();
  return `INV-${year}-${String(seq).padStart(4, "0")}`;
}

function addOneMonth(base = new Date()): Date {
  const next = new Date(base);
  next.setMonth(next.getMonth() + 1);
  return next;
}

function mapPrismaInvoice(row: {
  id: string;
  invoiceNumber: string;
  userId: string;
  molliePaymentId: string;
  description: string;
  amountExclVat: number;
  vatAmount: number;
  amountInclVat: number;
  billingSnapshot: unknown;
  pdfUrl: string | null;
  createdAt: Date;
}): InvoiceRecord {
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    userId: row.userId,
    molliePaymentId: row.molliePaymentId,
    description: row.description,
    amountExclVat: row.amountExclVat,
    vatAmount: row.vatAmount,
    amountInclVat: row.amountInclVat,
    billingSnapshot: row.billingSnapshot as BillingSnapshot,
    pdfUrl: row.pdfUrl ?? `/api/invoices/${row.id}/pdf`,
    createdAt: row.createdAt.toISOString(),
  };
}

// =============================================================================
// 1. Productie-implementatie: PostgreSQL + Prisma ACID (`FOR UPDATE`)
// =============================================================================

class PrismaBillingRepository implements BillingRepository {
  private async ensureUserExists(userId: string) {
    await prisma.$executeRaw`
      INSERT INTO users (id, email, name, credits_balance, subscription_tier)
      VALUES (${userId}::uuid, ${`demo-${userId.slice(0, 8)}@koopsomradar.nl`}, 'Demo Gebruiker', 15, 'pro'::subscription_tier)
      ON CONFLICT (id) DO NOTHING
    `;
  }

  async getBillingProfile(userId: string): Promise<BillingProfileData> {
    await this.ensureUserExists(userId);
    const [user, profile] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      prisma.billingProfile.findUnique({ where: { userId } }),
    ]);

    return {
      companyName: profile?.companyName ?? "",
      kvkNumber: profile?.kvkNumber ?? "",
      vatNumber: profile?.vatNumber ?? "",
      streetAddress: profile?.streetAddress ?? "",
      postalCode: profile?.postalCode ?? "",
      city: profile?.city ?? "",
      country: profile?.country ?? "NL",
      billingEmail: profile?.billingEmail ?? user.email,
    };
  }

  async upsertBillingProfile(
    userId: string,
    data: BillingProfileData
  ): Promise<BillingProfileData> {
    await this.ensureUserExists(userId);
    const saved = await prisma.billingProfile.upsert({
      where: { userId },
      create: {
        userId,
        companyName: data.companyName || null,
        kvkNumber: data.kvkNumber || null,
        vatNumber: data.vatNumber || null,
        streetAddress: data.streetAddress || null,
        postalCode: data.postalCode || null,
        city: data.city || null,
        country: data.country || "NL",
        billingEmail: data.billingEmail || null,
      },
      update: {
        companyName: data.companyName || null,
        kvkNumber: data.kvkNumber || null,
        vatNumber: data.vatNumber || null,
        streetAddress: data.streetAddress || null,
        postalCode: data.postalCode || null,
        city: data.city || null,
        country: data.country || "NL",
        billingEmail: data.billingEmail || null,
      },
    });

    return {
      companyName: saved.companyName ?? "",
      kvkNumber: saved.kvkNumber ?? "",
      vatNumber: saved.vatNumber ?? "",
      streetAddress: saved.streetAddress ?? "",
      postalCode: saved.postalCode ?? "",
      city: saved.city ?? "",
      country: saved.country,
      billingEmail: saved.billingEmail ?? "",
    };
  }

  async getSubscriptionSummary(userId: string): Promise<SubscriptionSummary> {
    await this.ensureUserExists(userId);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return {
      tier: user.subscriptionTier as SubscriptionTier,
      status: user.subscriptionStatus,
      mollieCustomerId: user.mollieCustomerId,
      mollieSubscriptionId: user.mollieSubscriptionId,
      currentPeriodEnd: user.currentPeriodEnd?.toISOString() ?? null,
      creditsBalance: user.creditsBalance,
      mollieMode: getMollieConfig().mode,
      resendConfigured: getResendConfig().configured,
    };
  }

  async getOrCreateMollieCustomerInfo(userId: string) {
    await this.ensureUserExists(userId);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return {
      email: user.email,
      name: user.name ?? user.email,
      mollieCustomerId: user.mollieCustomerId,
    };
  }

  async setMollieCustomerId(userId: string, customerId: string): Promise<void> {
    await this.ensureUserExists(userId);
    await prisma.user.update({
      where: { id: userId },
      data: { mollieCustomerId: customerId },
    });
  }

  async setMollieSubscription(
    userId: string,
    subscriptionId: string,
    status: string,
    currentPeriodEnd: Date
  ): Promise<void> {
    await this.ensureUserExists(userId);
    await prisma.user.update({
      where: { id: userId },
      data: {
        subscriptionTier: "pro",
        mollieSubscriptionId: subscriptionId,
        subscriptionStatus: status,
        currentPeriodEnd,
      },
    });
  }

  async cancelSubscriptionRecord(userId: string): Promise<SubscriptionSummary> {
    await this.ensureUserExists(userId);
    await prisma.user.update({
      where: { id: userId },
      data: {
        subscriptionStatus: "canceled",
      },
    });
    return this.getSubscriptionSummary(userId);
  }

  async listInvoices(userId: string): Promise<InvoiceRecord[]> {
    await this.ensureUserExists(userId);
    const rows = await prisma.invoice.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPrismaInvoice);
  }

  async getInvoiceById(
    userId: string,
    invoiceId: string
  ): Promise<InvoiceRecord | null> {
    await this.ensureUserExists(userId);
    const row = await prisma.invoice.findFirst({
      where: { id: invoiceId, userId },
    });
    return row ? mapPrismaInvoice(row) : null;
  }

  async listCreditTransactions(userId: string): Promise<CreditTransactionRecord[]> {
    await this.ensureUserExists(userId);
    const rows = await prisma.creditTransaction.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return rows.map((r) => ({
      id: r.id,
      amount: r.amount,
      type: r.type,
      invoiceId: r.invoiceId,
      description: r.description,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /**
   * Idempotente ACID-verwerking van een betaalde Mollie-transactie:
   * - `UNIQUE(mollie_payment_id)` voorkomt dubbele bijschrijving of dubbele factuur.
   * - `SELECT ... FOR UPDATE` op `users` garandeert atomische credit-bijschrijving.
   * - `nextval('invoice_number_seq')` garandeert oplopende factuurnummers (`INV-YYYY-XXXX`).
   * - Slaat een onveranderlijke JSONB `billing_snapshot` op bij de factuur.
   */
  async processPaidPaymentIdempotent(params: {
    userId: string;
    molliePaymentId: string;
    productId: ProductId;
    mollieSubscriptionId?: string;
    mollieCustomerId?: string;
  }): Promise<ProcessPaymentResult> {
    await this.ensureUserExists(params.userId);
    const product = BILLING_PRODUCTS[params.productId];
    if (!product) {
      throw new AppError("Onbekend product in betaalmetadata", 400, "UNKNOWN_PRODUCT");
    }

    return prisma.$transaction(async (tx) => {
      // Lock gebruikersrij zodat gelijktijdige webhooks netjes serialiseren
      const lockedUsers = await tx.$queryRaw<
        {
          id: string;
          email: string;
          name: string | null;
          credits_balance: number;
          subscription_tier: SubscriptionTier;
        }[]
      >`
        SELECT id::text, email, name, credits_balance, subscription_tier::text
        FROM users
        WHERE id = ${params.userId}::uuid
        FOR UPDATE
      `;
      const user = lockedUsers[0];
      if (!user) {
        throw new AppError("Gebruiker niet gevonden", 404, "USER_NOT_FOUND");
      }

      // Idempotency-check op `mollie_payment_id`
      const existing = await tx.invoice.findUnique({
        where: { molliePaymentId: params.molliePaymentId },
      });

      if (existing) {
        return {
          alreadyProcessed: true,
          invoice: mapPrismaInvoice(existing),
          creditsAdded: 0,
          newCreditsBalance: user.credits_balance,
          subscriptionTier: user.subscription_tier,
        };
      }

      // Oplopend factuurnummer via PostgreSQL sequence
      const seqRows = await tx.$queryRaw<{ seq: bigint }[]>`
        SELECT nextval('invoice_number_seq') AS seq
      `;
      const seq = Number(seqRows[0].seq);
      const invoiceNumber = formatInvoiceNumber(seq);

      // Onveranderlijke JSONB billing snapshot
      const profile = await tx.billingProfile.findUnique({
        where: { userId: params.userId },
      });
      const snapshot: BillingSnapshot = {
        companyName: profile?.companyName ?? null,
        kvkNumber: profile?.kvkNumber ?? null,
        vatNumber: profile?.vatNumber ?? null,
        streetAddress: profile?.streetAddress ?? null,
        postalCode: profile?.postalCode ?? null,
        city: profile?.city ?? null,
        country: profile?.country ?? "NL",
        billingEmail: profile?.billingEmail ?? user.email,
        customerName: user.name,
        capturedAt: new Date().toISOString(),
      };

      const invoiceId = crypto.randomUUID();
      const createdInvoice = await tx.invoice.create({
        data: {
          id: invoiceId,
          invoiceNumber,
          userId: params.userId,
          molliePaymentId: params.molliePaymentId,
          description: product.description,
          amountExclVat: product.amountExclVatCents,
          vatAmount: product.vatAmountCents,
          amountInclVat: product.amountInclVatCents,
          billingSnapshot: snapshot as unknown as Prisma.InputJsonValue,
          pdfUrl: `/api/invoices/${invoiceId}/pdf`,
        },
      });

      const isSubscription = product.kind === "subscription";
      const nextPeriodEnd = addOneMonth();
      const updatedUser = await tx.user.update({
        where: { id: params.userId },
        data: {
          creditsBalance: { increment: product.credits },
          ...(params.mollieCustomerId
            ? { mollieCustomerId: params.mollieCustomerId }
            : {}),
          ...(isSubscription
            ? {
                subscriptionTier: "pro",
                subscriptionStatus: "active",
                currentPeriodEnd: nextPeriodEnd,
                ...(params.mollieSubscriptionId
                  ? { mollieSubscriptionId: params.mollieSubscriptionId }
                  : {}),
              }
            : {}),
        },
      });

      await tx.creditTransaction.create({
        data: {
          userId: params.userId,
          amount: product.credits,
          type: isSubscription ? "subscription_grant" : "bundle_purchase",
          invoiceId: createdInvoice.id,
          description: `${product.name} (${invoiceNumber})`,
        },
      });

      return {
        alreadyProcessed: false,
        invoice: mapPrismaInvoice(createdInvoice),
        creditsAdded: product.credits,
        newCreditsBalance: updatedUser.creditsBalance,
        subscriptionTier: updatedUser.subscriptionTier as SubscriptionTier,
      };
    });
  }
}

// =============================================================================
// 2. In-Memory Demo Fallback (gesynchroniseerd met Fase 2 demo-store)
// =============================================================================

interface SharedDemoUser {
  id: string;
  email: string;
  name: string;
  creditsBalance: number;
  subscriptionTier: SubscriptionTier;
}

interface DemoBillingState {
  invoiceSeq: number;
  profilesByUser: Map<string, BillingProfileData>;
  invoicesById: Map<string, InvoiceRecord>;
  invoiceIdByPaymentId: Map<string, string>;
  transactionsByUser: Map<string, CreditTransactionRecord[]>;
  subscriptionMetaByUser: Map<
    string,
    {
      status: string;
      mollieCustomerId: string | null;
      mollieSubscriptionId: string | null;
      currentPeriodEnd: string | null;
    }
  >;
}

const globalForDemoBilling = globalThis as unknown as {
  koopsomDemoStore?: { usersById: Map<string, SharedDemoUser> };
  koopsomDemoBilling?: DemoBillingState;
};

function getDemoBillingState(): DemoBillingState {
  if (!globalForDemoBilling.koopsomDemoBilling) {
    const defaultUserId = "00000000-0000-4000-8000-000000000001";
    const seedInvoiceId = "11111111-1111-4111-8111-111111111101";
    const seedCreatedAt = new Date(Date.now() - 4 * 86_400_000).toISOString();
    const pro = BILLING_PRODUCTS.pro_monthly;

    const seedProfile: BillingProfileData = {
      companyName: "Hessing Vastgoed Advies B.V.",
      kvkNumber: "81234567",
      vatNumber: "NL862145901B01",
      streetAddress: "Keizersgracht 482",
      postalCode: "1017 EG",
      city: "Amsterdam",
      country: "NL",
      billingEmail: "administratie@koopsomradar.nl",
    };

    const seedInvoice: InvoiceRecord = {
      id: seedInvoiceId,
      invoiceNumber: formatInvoiceNumber(1, new Date(seedCreatedAt)),
      userId: defaultUserId,
      molliePaymentId: "tr_demo_seed_0001",
      description: pro.description,
      amountExclVat: pro.amountExclVatCents,
      vatAmount: pro.vatAmountCents,
      amountInclVat: pro.amountInclVatCents,
      billingSnapshot: {
        ...seedProfile,
        customerName: "Demo Portefeuille",
        capturedAt: seedCreatedAt,
      },
      pdfUrl: `/api/invoices/${seedInvoiceId}/pdf`,
      createdAt: seedCreatedAt,
    };

    const profilesByUser = new Map<string, BillingProfileData>([
      [defaultUserId, seedProfile],
    ]);
    const invoicesById = new Map<string, InvoiceRecord>([
      [seedInvoiceId, seedInvoice],
    ]);
    const invoiceIdByPaymentId = new Map<string, string>([
      [seedInvoice.molliePaymentId, seedInvoiceId],
    ]);
    const transactionsByUser = new Map<string, CreditTransactionRecord[]>([
      [
        defaultUserId,
        [
          {
            id: crypto.randomUUID(),
            amount: 30,
            type: "subscription_grant",
            invoiceId: seedInvoiceId,
            description: `KoopsomRadar Pro (Maandelijks) (${seedInvoice.invoiceNumber})`,
            createdAt: seedCreatedAt,
          },
          {
            id: crypto.randomUUID(),
            amount: -15,
            type: "lookup",
            invoiceId: null,
            description: "Eerdere kadastrale koopsom-opvragingen (demo-historie)",
            createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
          },
        ],
      ],
    ]);

    const subscriptionMetaByUser = new Map([
      [
        defaultUserId,
        {
          status: "active",
          mollieCustomerId: "cst_demo_koopsomradar",
          mollieSubscriptionId: "sub_demo_pro_monthly",
          currentPeriodEnd: addOneMonth(new Date(seedCreatedAt)).toISOString(),
        },
      ],
    ]);

    globalForDemoBilling.koopsomDemoBilling = {
      invoiceSeq: 2,
      profilesByUser,
      invoicesById,
      invoiceIdByPaymentId,
      transactionsByUser,
      subscriptionMetaByUser,
    };
  }
  return globalForDemoBilling.koopsomDemoBilling;
}

function getSharedDemoUser(userId: string): SharedDemoUser {
  const store = getDemoStore();
  let user = store.usersById.get(userId);
  if (!user) {
    user = {
      id: userId,
      email: `user-${userId.slice(0, 8)}@koopsomradar.nl`,
      name: "Demo Gebruiker",
      creditsBalance: 15,
      subscriptionTier: "pro",
      followed: new Map(),
      unlocked: new Map(),
    };
    store.usersById.set(userId, user);
  }
  return user;
}

class InMemoryDemoBillingRepository implements BillingRepository {
  async getBillingProfile(userId: string): Promise<BillingProfileData> {
    const state = getDemoBillingState();
    const user = getSharedDemoUser(userId);
    return (
      state.profilesByUser.get(userId) ?? {
        companyName: "",
        kvkNumber: "",
        vatNumber: "",
        streetAddress: "",
        postalCode: "",
        city: "",
        country: "NL",
        billingEmail: user.email,
      }
    );
  }

  async upsertBillingProfile(
    userId: string,
    data: BillingProfileData
  ): Promise<BillingProfileData> {
    const state = getDemoBillingState();
    state.profilesByUser.set(userId, { ...data, country: data.country || "NL" });
    return state.profilesByUser.get(userId)!;
  }

  async getSubscriptionSummary(userId: string): Promise<SubscriptionSummary> {
    const state = getDemoBillingState();
    const user = getSharedDemoUser(userId);
    const meta = state.subscriptionMetaByUser.get(userId);
    return {
      tier: user.subscriptionTier,
      status: meta?.status ?? (user.subscriptionTier === "pro" ? "active" : null),
      mollieCustomerId: meta?.mollieCustomerId ?? null,
      mollieSubscriptionId: meta?.mollieSubscriptionId ?? null,
      currentPeriodEnd: meta?.currentPeriodEnd ?? null,
      creditsBalance: user.creditsBalance,
      mollieMode: getMollieConfig().mode,
      resendConfigured: getResendConfig().configured,
    };
  }

  async getOrCreateMollieCustomerInfo(userId: string) {
    const state = getDemoBillingState();
    const user = getSharedDemoUser(userId);
    const meta = state.subscriptionMetaByUser.get(userId);
    return {
      email: user.email,
      name: user.name,
      mollieCustomerId: meta?.mollieCustomerId ?? null,
    };
  }

  async setMollieCustomerId(userId: string, customerId: string): Promise<void> {
    const state = getDemoBillingState();
    const prev = state.subscriptionMetaByUser.get(userId) ?? {
      status: "inactive",
      mollieCustomerId: null,
      mollieSubscriptionId: null,
      currentPeriodEnd: null,
    };
    state.subscriptionMetaByUser.set(userId, {
      ...prev,
      mollieCustomerId: customerId,
    });
  }

  async setMollieSubscription(
    userId: string,
    subscriptionId: string,
    status: string,
    currentPeriodEnd: Date
  ): Promise<void> {
    const state = getDemoBillingState();
    const user = getSharedDemoUser(userId);
    user.subscriptionTier = "pro";
    const prev = state.subscriptionMetaByUser.get(userId) ?? {
      status,
      mollieCustomerId: null,
      mollieSubscriptionId: null,
      currentPeriodEnd: null,
    };
    state.subscriptionMetaByUser.set(userId, {
      ...prev,
      status,
      mollieSubscriptionId: subscriptionId,
      currentPeriodEnd: currentPeriodEnd.toISOString(),
    });
  }

  async cancelSubscriptionRecord(userId: string): Promise<SubscriptionSummary> {
    const state = getDemoBillingState();
    const prev = state.subscriptionMetaByUser.get(userId);
    if (prev) {
      state.subscriptionMetaByUser.set(userId, {
        ...prev,
        status: "canceled",
      });
    }
    return this.getSubscriptionSummary(userId);
  }

  async listInvoices(userId: string): Promise<InvoiceRecord[]> {
    const state = getDemoBillingState();
    return Array.from(state.invoicesById.values())
      .filter((inv) => inv.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getInvoiceById(
    userId: string,
    invoiceId: string
  ): Promise<InvoiceRecord | null> {
    const state = getDemoBillingState();
    const inv = state.invoicesById.get(invoiceId);
    if (!inv || inv.userId !== userId) return null;
    return inv;
  }

  async listCreditTransactions(userId: string): Promise<CreditTransactionRecord[]> {
    const state = getDemoBillingState();
    return [...(state.transactionsByUser.get(userId) ?? [])].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }

  async processPaidPaymentIdempotent(params: {
    userId: string;
    molliePaymentId: string;
    productId: ProductId;
    mollieSubscriptionId?: string;
    mollieCustomerId?: string;
  }): Promise<ProcessPaymentResult> {
    const state = getDemoBillingState();
    const user = getSharedDemoUser(params.userId);
    const product = BILLING_PRODUCTS[params.productId];
    if (!product) {
      throw new AppError("Onbekend product", 400, "UNKNOWN_PRODUCT");
    }

    const existingId = state.invoiceIdByPaymentId.get(params.molliePaymentId);
    if (existingId) {
      const existing = state.invoicesById.get(existingId)!;
      return {
        alreadyProcessed: true,
        invoice: existing,
        creditsAdded: 0,
        newCreditsBalance: user.creditsBalance,
        subscriptionTier: user.subscriptionTier,
      };
    }

    const profile = await this.getBillingProfile(params.userId);
    const nowIso = new Date().toISOString();
    const invoiceId = crypto.randomUUID();
    const invoiceNumber = formatInvoiceNumber(state.invoiceSeq++);

    const snapshot: BillingSnapshot = {
      companyName: profile.companyName || null,
      kvkNumber: profile.kvkNumber || null,
      vatNumber: profile.vatNumber || null,
      streetAddress: profile.streetAddress || null,
      postalCode: profile.postalCode || null,
      city: profile.city || null,
      country: profile.country || "NL",
      billingEmail: profile.billingEmail || user.email,
      customerName: user.name,
      capturedAt: nowIso,
    };

    const invoice: InvoiceRecord = {
      id: invoiceId,
      invoiceNumber,
      userId: params.userId,
      molliePaymentId: params.molliePaymentId,
      description: product.description,
      amountExclVat: product.amountExclVatCents,
      vatAmount: product.vatAmountCents,
      amountInclVat: product.amountInclVatCents,
      billingSnapshot: snapshot,
      pdfUrl: `/api/invoices/${invoiceId}/pdf`,
      createdAt: nowIso,
    };

    state.invoicesById.set(invoiceId, invoice);
    state.invoiceIdByPaymentId.set(params.molliePaymentId, invoiceId);

    user.creditsBalance += product.credits;

    const isSubscription = product.kind === "subscription";
    if (isSubscription) {
      user.subscriptionTier = "pro";
      const prevMeta = state.subscriptionMetaByUser.get(params.userId);
      state.subscriptionMetaByUser.set(params.userId, {
        status: "active",
        mollieCustomerId:
          params.mollieCustomerId ?? prevMeta?.mollieCustomerId ?? "cst_demo_koopsomradar",
        mollieSubscriptionId:
          params.mollieSubscriptionId ??
          prevMeta?.mollieSubscriptionId ??
          `sub_demo_${Date.now()}`,
        currentPeriodEnd: addOneMonth().toISOString(),
      });
    }

    const txList = state.transactionsByUser.get(params.userId) ?? [];
    txList.unshift({
      id: crypto.randomUUID(),
      amount: product.credits,
      type: isSubscription ? "subscription_grant" : "bundle_purchase",
      invoiceId,
      description: `${product.name} (${invoiceNumber})`,
      createdAt: nowIso,
    });
    state.transactionsByUser.set(params.userId, txList);

    return {
      alreadyProcessed: false,
      invoice,
      creditsAdded: product.credits,
      newCreditsBalance: user.creditsBalance,
      subscriptionTier: user.subscriptionTier,
    };
  }
}

const prismaBillingRepo = new PrismaBillingRepository();
const demoBillingRepo = new InMemoryDemoBillingRepository();

export async function getBillingRepository(): Promise<BillingRepository> {
  const health = await checkDatabaseHealth(false);
  return health.status === "postgis_ready" ? prismaBillingRepo : demoBillingRepo;
}
