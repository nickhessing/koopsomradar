import type { Metadata } from "next";
import { InvoicesView } from "@/components/billing/invoices-view";

export const metadata: Metadata = {
  title: "Facturen & Credits — KoopsomRadar",
  description:
    "Download zakelijke B2B PDF-facturen (INV-2026-XXXX) en bekijk het volledige credit-mutatieoverzicht.",
};

export default function FacturenPage() {
  return (
    <main>
      <InvoicesView />
    </main>
  );
}
