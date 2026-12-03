import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUserId } from "@/lib/auth/session";
import { AppError } from "@/lib/data/repository";
import { getBillingRepository } from "@/lib/billing/repository";

const BillingProfileSchema = z.object({
  companyName: z.string().trim().max(150).default(""),
  kvkNumber: z
    .string()
    .trim()
    .max(20)
    .refine(
      (v) => v === "" || /^[0-9]{8}$/.test(v.replace(/\s+/g, "")),
      "Voer een geldig 8-cijferig KvK-nummer in"
    )
    .default(""),
  vatNumber: z
    .string()
    .trim()
    .max(30)
    .refine(
      (v) =>
        v === "" ||
        /^[A-Z]{2}[A-Z0-9]{6,14}$/i.test(v.replace(/[\s.-]+/g, "")),
      "Voer een geldig BTW-nummer in (bijv. NL123456789B01)"
    )
    .default(""),
  streetAddress: z.string().trim().max(150).default(""),
  postalCode: z.string().trim().max(20).default(""),
  city: z.string().trim().max(100).default(""),
  country: z.string().trim().min(2).max(40).default("NL"),
  billingEmail: z
    .string()
    .trim()
    .email("Voer een geldig factuur e-mailadres in"),
});

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const repo = await getBillingRepository();
    const [profile, subscription] = await Promise.all([
      repo.getBillingProfile(userId),
      repo.getSubscriptionSummary(userId),
    ]);
    return NextResponse.json({ profile, subscription });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Kon facturatieprofiel niet ophalen" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = BillingProfileSchema.safeParse(json);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? "Ongeldige invoer";
      return NextResponse.json(
        { error: firstIssue, details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const normalized = {
      ...parsed.data,
      kvkNumber: parsed.data.kvkNumber.replace(/\s+/g, ""),
      vatNumber: parsed.data.vatNumber.replace(/[\s.-]+/g, "").toUpperCase(),
      country: parsed.data.country.toUpperCase(),
    };

    const userId = await getCurrentUserId();
    const repo = await getBillingRepository();
    const profile = await repo.upsertBillingProfile(userId, normalized);
    return NextResponse.json({ profile });
  } catch (err) {
    if (err instanceof AppError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Opslaan van facturatieprofiel mislukt" },
      { status: 500 }
    );
  }
}
