import type { Metadata } from "next";
import { BillingSettingsView } from "@/components/billing/billing-settings";

export const metadata: Metadata = {
  title: "Facturatieprofiel & Instellingen — KoopsomRadar",
  description:
    "Stel je zakelijke factuurgegevens (Bedrijfsnaam, KvK, BTW-nummer, adres) in en beheer je KoopsomRadar Pro-abonnement.",
};

export default function InstellingenPage() {
  return (
    <main>
      <BillingSettingsView />
    </main>
  );
}
