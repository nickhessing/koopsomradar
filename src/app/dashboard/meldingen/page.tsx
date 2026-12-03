import type { Metadata } from "next";
import { NotificationsCenter } from "@/components/monitoring/notifications-center";

export const metadata: Metadata = {
  title: "Mutatie-Monitoring & Meldingen — KoopsomRadar",
  description:
    "Bekijk kadastrale mutatie-meldingen, dagelijkse verzamelmails (digest alerts) en de status van de 2-traps Fan-Out Queue.",
};

export default function MeldingenPage() {
  return (
    <main>
      <NotificationsCenter />
    </main>
  );
}
