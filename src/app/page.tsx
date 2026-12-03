import { KaartExplorer } from "@/components/map/kaart-explorer";

export default function HomePage() {
  return (
    <main className="relative w-full">
      <h1 className="sr-only">
        KoopsomRadar — Interactieve Kadastrale Kaart en Perceelselectie
      </h1>
      <KaartExplorer />
    </main>
  );
}
