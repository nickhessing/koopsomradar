import assert from "node:assert/strict";
import test from "node:test";
import {
  ENERGY_LABEL_COLOR_STOPS,
  ENERGY_LABEL_COLORS,
  ENERGY_LABEL_ORDER,
  energyLabelToScore,
  scoreToEnergyLabel,
} from "../src/lib/pdok/energy-label-scale.ts";

test("officiële RVO energielabels mappen stabiel van G (1, rood) naar A++++ (11, donkergroen)", () => {
  assert.equal(ENERGY_LABEL_ORDER.length, 11);
  assert.equal(ENERGY_LABEL_COLOR_STOPS.length, 11);

  assert.equal(energyLabelToScore("G"), 1);
  assert.equal(energyLabelToScore("g "), 1);
  assert.equal(energyLabelToScore("D"), 4);
  assert.equal(energyLabelToScore("C"), 5);
  assert.equal(energyLabelToScore("B"), 6);
  assert.equal(energyLabelToScore("A"), 7);
  assert.equal(energyLabelToScore("a++"), 9);
  assert.equal(energyLabelToScore("A++++"), 11);
  assert.equal(energyLabelToScore("A+++++"), 11);
  assert.equal(energyLabelToScore(""), null);
  assert.equal(energyLabelToScore("onbekend"), null);
  assert.equal(energyLabelToScore(null), null);

  assert.equal(scoreToEnergyLabel(1), "G");
  assert.equal(scoreToEnergyLabel(4), "D");
  assert.equal(scoreToEnergyLabel(7), "A");
  assert.equal(scoreToEnergyLabel(11), "A++++");
  assert.equal(scoreToEnergyLabel(0), "G");
  assert.equal(scoreToEnergyLabel(99), "A++++");

  // Officiële kleurcodering controleren: G is rood, D is geel, A is groen, A++++ is diepgroen
  assert.equal(ENERGY_LABEL_COLORS["G"], "#dc2626");
  assert.equal(ENERGY_LABEL_COLORS["D"], "#facc15");
  assert.equal(ENERGY_LABEL_COLORS["A"], "#16a34a");
  assert.equal(ENERGY_LABEL_COLORS["A++++"], "#064e3b");
  assert.equal(ENERGY_LABEL_COLOR_STOPS[0].euro, 1);
  assert.equal(ENERGY_LABEL_COLOR_STOPS[0].color, "#dc2626");
  assert.equal(ENERGY_LABEL_COLOR_STOPS[10].euro, 11);
  assert.equal(ENERGY_LABEL_COLOR_STOPS[10].color, "#064e3b");
});
