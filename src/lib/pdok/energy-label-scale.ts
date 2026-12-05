/**
 * Officiële Nederlandse RVO-energielabelkleuren (G rood t/m A++++ diepgroen).
 * Score 1 = G, 2 = F, 3 = E, 4 = D, 5 = C, 6 = B, 7 = A, 8 = A+, 9 = A++, 10 = A+++, 11 = A++++.
 */
export interface EnergyLabelColorStop {
  euro: number;
  color: string;
}

export const ENERGY_LABEL_ORDER = [
  "G",
  "F",
  "E",
  "D",
  "C",
  "B",
  "A",
  "A+",
  "A++",
  "A+++",
  "A++++",
] as const;

export const ENERGY_LABEL_COLORS: Record<string, string> = {
  G: "#dc2626",
  F: "#f97316",
  E: "#f59e0b",
  D: "#facc15",
  C: "#b4d42b",
  B: "#52b73b",
  A: "#16a34a",
  "A+": "#15803d",
  "A++": "#047857",
  "A+++": "#065f46",
  "A++++": "#064e3b",
};

export const ENERGY_LABEL_COLOR_STOPS: EnergyLabelColorStop[] =
  ENERGY_LABEL_ORDER.map((label, idx) => ({
    euro: idx + 1,
    color: ENERGY_LABEL_COLORS[label],
  }));

export const ENERGY_LABEL_LEGEND_GRADIENT =
  "linear-gradient(90deg, #dc2626 0%, #f97316 14%, #f59e0b 28%, #facc15 42%, #b4d42b 57%, #52b73b 71%, #16a34a 85%, #064e3b 100%)";

export function energyLabelToScore(
  label: string | null | undefined
): number | null {
  if (!label) return null;
  const cleaned = label.trim().toUpperCase().replace(/\s+/g, "");
  if (cleaned === "A+++++") return 11;
  const idx = (ENERGY_LABEL_ORDER as readonly string[]).indexOf(cleaned);
  return idx >= 0 ? idx + 1 : null;
}

export function scoreToEnergyLabel(score: number): string {
  const clamped = Math.max(
    1,
    Math.min(ENERGY_LABEL_ORDER.length, Math.round(score))
  );
  return ENERGY_LABEL_ORDER[clamped - 1];
}
