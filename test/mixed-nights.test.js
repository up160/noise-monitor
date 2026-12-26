import assert from "node:assert/strict";
import test from "node:test";
import { NIGHT_BREAK_SECONDS, nightBreaks } from "../src/readings.js";
import { renderReport } from "../src/report.js";

const gap = (missingSeconds) => ({
  before: "2026-10-23T23:59:00+01:00",
  after: "2026-10-24T20:00:00+01:00",
  missingSeconds,
});
const render = (gaps) => renderReport({ sessions: [], windows: [], gaps, source: "a.csv" });

test("only gaps of four hours or more count as night breaks", () => {
  assert.equal(NIGHT_BREAK_SECONDS, 14400);
  assert.deepEqual(
    nightBreaks([gap(14399), gap(14400), gap(60000)]).map((g) => g.missingSeconds),
    [14400, 60000],
  );
});

test("the report warns that readings span several nights, naming each break", () => {
  const html = render([gap(60000), gap(100)]);
  assert.match(html, /Warning: these readings look like 2 separate nights/);
  assert.match(html, /16 h 40 min 0 s/);
  assert.equal(html.match(/Warning: these readings/g).length, 1);
});

test("short gaps and continuous recordings give no warning", () => {
  assert.doesNotMatch(render([gap(14399)]), /Warning/);
  assert.doesNotMatch(render([]), /Warning/);
});
