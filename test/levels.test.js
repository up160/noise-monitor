import assert from "node:assert/strict";
import test from "node:test";
import { energyAverage, roundLevel } from "../src/levels.js";

test("rounds levels to 0.1 dB", () => {
  assert.deepEqual([54.94, 54.95, 55.04, -1.25, 0].map(roundLevel), [54.9, 55, 55, -1.2, 0]);
});

test("energy average of equal levels is that level, and louder levels dominate", () => {
  assert.equal(roundLevel(energyAverage([55, 55, 55])), 55);
  // An energy mean, not an arithmetic one: 50 and 60 dB average to 57.4 dB, not 55.
  assert.equal(roundLevel(energyAverage([50, 60])), 57.4);
  assert.equal(roundLevel(energyAverage([40, 40, 40, 70])), 64);
});

test("energy average stays finite for very large and very negative dB values", () => {
  assert.equal(energyAverage([4000, 4000]), 4000);
  assert.equal(roundLevel(energyAverage([-4000, -4000])), -4000);
  assert.ok(Number.isFinite(energyAverage([1e6, -1e6])));
});

test("order of levels does not change the rounded result", () => {
  const levels = Array.from({ length: 900 }, (_, i) => 35 + 20 * Math.abs(Math.sin(i / 7)));
  const sorted = [...levels].sort((a, b) => a - b);
  assert.equal(roundLevel(energyAverage(levels)), roundLevel(energyAverage(sorted)));
});
