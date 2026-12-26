import assert from "node:assert/strict";
import test from "node:test";
import { mergeReadings, parseReadings, readingGaps } from "../src/readings.js";
import { renderReport } from "../src/report.js";

const header = "timestamp,dba,band63,band125";
const file = (name, times) => ({
  name,
  readings: parseReadings(
    `${header}\n${times.map((time) => `2026-10-23T${time}+00:00,35,43,40`).join("\n")}\n`,
  ),
});

test("with files given, each gap names the file before and after it; without, gaps are unchanged", () => {
  const a = file("a.csv", ["19:00:00", "19:00:01", "19:00:05"]);
  const b = file("b.csv", ["19:01:00", "19:01:01"]);
  const readings = mergeReadings([b, a]);
  assert.deepEqual(readingGaps(readings, [b, a]), [
    {
      before: "2026-10-23T19:00:01+00:00",
      after: "2026-10-23T19:00:05+00:00",
      missingSeconds: 3,
      beforeFile: "a.csv",
      afterFile: "a.csv",
    },
    {
      before: "2026-10-23T19:00:05+00:00",
      after: "2026-10-23T19:01:00+00:00",
      missingSeconds: 54,
      beforeFile: "a.csv",
      afterFile: "b.csv",
    },
  ]);
  assert.deepEqual(
    readingGaps(readings).map((gap) => Object.keys(gap)),
    [
      ["before", "after", "missingSeconds"],
      ["before", "after", "missingSeconds"],
    ],
  );
  // Files that join with no gap add no row.
  assert.equal(readingGaps(mergeReadings([a, file("c.csv", ["19:00:06"])]), [a]).length, 1);
});

test("the report adds a Files column only when gaps carry file names, escaped and path-free", () => {
  const gap = {
    before: "2026-10-23T19:00:05+00:00",
    after: "2026-10-23T19:01:00+00:00",
    missingSeconds: 54,
  };
  const render = (gaps) =>
    renderReport({ sessions: [], windows: [], gaps, source: ["a.csv", "b.csv"] });
  const plain = render([gap]);
  assert.doesNotMatch(plain, /<th scope="col">Files<\/th>/);
  assert.match(plain, /<td>0 min 54 s<\/td><\/tr>/);
  const html = render([
    { ...gap, beforeFile: "a.csv", afterFile: "b.csv" },
    { ...gap, beforeFile: "/private/night/a.csv", afterFile: "a.csv" },
    { ...gap, beforeFile: "<b>&.csv", afterFile: "<b>&.csv" },
  ]);
  assert.match(html, /<th scope="col">Missing<\/th><th scope="col">Files<\/th>/);
  assert.match(html, /<td>0 min 54 s<\/td><td>a\.csv → b\.csv<\/td>/);
  assert.match(html, /<td>0 min 54 s<\/td><td>a\.csv<\/td>/);
  assert.match(html, /<td>0 min 54 s<\/td><td>&lt;b&gt;&amp;\.csv<\/td>/);
  assert.doesNotMatch(html, /private\/night|<b>/);
});
