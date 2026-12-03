import type { Metadata } from "next";
import { PortfolioDashboard } from "@/components/dashboard/portfolio-dashboard";

export const metadata: Metadata = {
  title: "Mijn Omgeving & Portefeuillekaart — KoopsomRadar",
  description:
    "Bekijk gevolgde percelen in een razendsnel splitscherm met GPU-prijsintensiteit, mutatie-alerts, 1-klik koopsom-ontgrendeling en CSV-export.",
};

export default function DashboardPage() {
  return (
    <main className="relative w-full">
      <PortfolioDashboard />
    </main>
  );
}
