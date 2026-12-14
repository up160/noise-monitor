import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseReadings, readingGaps } from "../src/readings.js";
import { renderReport } from "../src/report.js";
import { detectSessions } from "../src/sessions.js";
import { windowLevels } from "../src/windows.js";

const summaryOf = (html) => {
  const section = html.slice(html.indexOf('<dl class="summary">'), html.indexOf("</dl>"));
  return Object.fromEntries([...section.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, term, value]) => [term, value]));
};

test("the evening fixture report opens with its summary before the session table", () => {
  const readings = parseReadings(readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8"));
  const html = renderReport({
    sessions: detectSessions(readings), windows: windowLevels(readings), gaps: readingGaps(readings),
    source: "evening.csv", calibrated: false,
  });
  assert.ok(html.indexOf("<h2>Summary</h2>") < html.indexOf("<h2>Music sessions</h2>"));
  assert.ok(html.indexOf("Levels are relative") < html.indexOf("<h2>Summary</h2>"));
  assert.deepEqual(summaryOf(html), {
    "Time recorded": "5 h 55 min 0 s",
    "Time missing": "5 min 0 s in 1 gap",
    "Music sessions": "2, 1 h 10 min 0 s in total",
    "Running after 23:00": "1 session",
    // Both sessions have LAeq 55.0; the tie goes to the higher LAmax.
    "Loudest session": "LAeq 55.0 dB(A), LAmax 56.2 dB(A), starting 2026-10-23T20:00:00+00:00",
  });
});

test("a quiet, unbroken recording says so plainly instead of leaving blanks", () => {
  const window = { start: "2026-10-23T20:00:00+00:00", end: "2026-10-23T20:15:00+00:00", count: 900, laeq: 35, lamax: 36, la90: 34, complete: true };
  assert.deepEqual(summaryOf(renderReport({ sessions: [], windows: [window, { ...window, count: 0 }], gaps: [], source: "q.csv" })), {
    "Time recorded": "15 min 0 s",
    "Time missing": "None",
    "Music sessions": "None detected",
    "Running after 23:00": "—",
    "Loudest session": "—",
  });
  assert.equal(summaryOf(renderReport({ sessions: [], windows: [], source: "empty.csv" }))["Time recorded"], "0 min 0 s");
});

test("counts are pluralised, late sessions counted and the loudest picked by LAeq", () => {
  const session = (start, laeq, lamax, lateNight) => ({ start, end: start, durationSeconds: 600, laeq, lamax, lateNight });
  const html = renderReport({
    sessions: [session("A", 60, 70, false), session("B", 61.04, 65, true), session("C", 61.04, 64, true)],
    windows: [],
    gaps: [{ before: "x", after: "y", missingSeconds: 61 }, { before: "y", after: "z", missingSeconds: 3600 }],
    source: "s.csv",
  });
  assert.deepEqual(summaryOf(html), {
    "Time recorded": "0 min 0 s",
    "Time missing": "1 h 1 min 1 s in 2 gaps",
    "Music sessions": "3, 30 min 0 s in total",
    "Running after 23:00": "2 sessions",
    "Loudest session": "LAeq 61.0 dB(A), LAmax 65.0 dB(A), starting B",
  });
});

test("summary values are escaped and the report stays self-contained", () => {
  const hostile = '<b title="x">&\'</b>';
  const html = renderReport({
    sessions: [{ start: hostile, end: hostile, durationSeconds: 1, laeq: 1, lamax: 2, lateNight: false }],
    windows: [], gaps: [], source: "s.csv",
  });
  const summary = html.slice(html.indexOf('<dl class="summary">'), html.indexOf("</dl>"));
  assert.ok(!summary.includes(hostile));
  assert.ok(summary.includes("starting &lt;b title=&quot;x&quot;&gt;&amp;&#39;&lt;/b&gt;"));
  assert.doesNotMatch(html, /<script|<link|<img|src\s*=|href\s*=|url\(/i);
});

test("the recording period shows the first and last readings as written, or no row without one", () => {
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-period-"));
  try {
    for (const [name, value] of [
      ["evening.csv", "2026-10-23T19:00:00+00:00 to 2026-10-24T00:59:59+00:00 (first and last readings)"],
      ["autumn-back.csv", "2026-10-25T00:30:00+01:00 to 2026-10-25T01:59:59+00:00 (first and last readings)"],
    ]) {
      const output = join(directory, `${name}.html`);
      const result = spawnSync(process.execPath, [cli, fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)), output], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      const rows = Object.entries(summaryOf(readFileSync(output, "utf8")));
      assert.deepEqual(rows[0], ["Recording period", value], name);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.ok(!("Recording period" in summaryOf(renderReport({ sessions: [], windows: [], source: "x.csv" }))));
  const hostile = renderReport({ sessions: [], windows: [], source: "x.csv", period: { first: "<b>", last: "&'" } });
  assert.equal(summaryOf(hostile)["Recording period"], "&lt;b&gt; to &amp;&#39; (first and last readings)");
});
