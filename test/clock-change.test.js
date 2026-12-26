import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readingsClock } from "../src/local-time.js";
import { parseReadings, readingGaps } from "../src/readings.js";
import { renderReport } from "../src/report.js";
import { detectSessions } from "../src/sessions.js";
import { windowLevels } from "../src/windows.js";

const fixture = (name) => new URL(`fixtures/${name}`, import.meta.url);
const load = (name) => parseReadings(readFileSync(fixture(name), "utf8"));
const header = "timestamp,dba,band63,band125";

function assertContiguous(windows, readingCount) {
  for (const [index, window] of windows.entries()) {
    assert.equal(Date.parse(window.end) - Date.parse(window.start), 900_000, window.start);
    if (index)
      assert.equal(Date.parse(window.start), Date.parse(windows[index - 1].end), window.start);
    assert.ok(window.complete, window.start);
  }
  assert.equal(
    windows.reduce((total, window) => total + window.count, 0),
    readingCount,
  );
}

test("spring night: windows skip the lost hour with no overlap or lost seconds", () => {
  const readings = load("spring-forward.csv");
  const windows = windowLevels(readings);
  assertContiguous(windows, 7200);
  assert.deepEqual(
    windows.map(({ start, end }) => `${start.slice(11)} ${end.slice(11)}`),
    [
      "00:00:00+00:00 00:15:00+00:00",
      "00:15:00+00:00 00:30:00+00:00",
      "00:30:00+00:00 00:45:00+00:00",
      "00:45:00+00:00 02:00:00+01:00",
      "02:00:00+01:00 02:15:00+01:00",
      "02:15:00+01:00 02:30:00+01:00",
      "02:30:00+01:00 02:45:00+01:00",
      "02:45:00+01:00 03:00:00+01:00",
    ],
  );
});

test("autumn night: the repeated hour gets its own windows, told apart by offset", () => {
  const readings = load("autumn-back.csv");
  const windows = windowLevels(readings);
  assertContiguous(windows, 9000);
  assert.deepEqual(
    windows.map(({ start }) => start.slice(11)),
    [
      "00:30:00+01:00",
      "00:45:00+01:00",
      "01:00:00+01:00",
      "01:15:00+01:00",
      "01:30:00+01:00",
      "01:45:00+01:00",
      "01:00:00+00:00",
      "01:15:00+00:00",
      "01:30:00+00:00",
      "01:45:00+00:00",
    ],
  );
  assert.equal(windows[5].end, "2026-10-25T01:00:00+00:00");
});

test("sessions across either change keep their real duration and show each end in its own offset", () => {
  assert.deepEqual(
    detectSessions(load("spring-forward.csv")).map(
      ({ start, end, durationSeconds, lateNight }) => ({ start, end, durationSeconds, lateNight }),
    ),
    [
      {
        start: "2026-03-29T00:40:00+00:00",
        end: "2026-03-29T02:20:00+01:00",
        durationSeconds: 2400,
        lateNight: true,
      },
    ],
  );
  assert.deepEqual(
    detectSessions(load("autumn-back.csv")).map(({ start, end, durationSeconds, lateNight }) => ({
      start,
      end,
      durationSeconds,
      lateNight,
    })),
    [
      {
        start: "2026-10-25T01:30:00+01:00",
        end: "2026-10-25T01:30:00+00:00",
        durationSeconds: 3600,
        lateNight: true,
      },
    ],
  );
});

test("the late-night flag reads local time in the offset in force at the session's end", () => {
  // 21:50Z to 22:05Z: 22:50 to 23:05 at +01:00, but only 22:05 once the clock has gone back.
  const rows = [];
  for (let second = 0; second < 1500; second += 1) {
    const utc = Date.parse("2026-10-24T21:45:00Z") + second * 1000;
    const hours = utc >= Date.parse("2026-10-24T22:00:00Z") ? 0 : 1;
    const timestamp = new Date(utc + hours * 3600_000)
      .toISOString()
      .replace(".000Z", `+0${hours}:00`);
    rows.push(`${timestamp},${second >= 300 && second < 1200 ? "55,64,61" : "35,43,40"}`);
  }
  const [session] = detectSessions(parseReadings(`${header}\n${rows.join("\n")}\n`));
  assert.deepEqual(
    [session.start, session.end, session.lateNight],
    ["2026-10-24T22:50:00+01:00", "2026-10-24T22:05:00+00:00", false],
  );
});

test("the clock lists each change with the readings either side, including across a gap", () => {
  const readings = parseReadings(
    [
      header,
      "2026-10-25T01:59:00+01:00,35,43,40",
      "2026-10-25T01:59:01+01:00,35,43,40",
      "2026-10-25T01:10:00+00:00,35,43,40",
      "2026-10-25T01:10:01Z,35,43,40",
      "",
    ].join("\n"),
  );
  const clock = readingsClock(readings);
  assert.deepEqual(clock.changes, [
    {
      from: "+01:00",
      to: "+00:00",
      lastBefore: "2026-10-25T01:59:01+01:00",
      firstAfter: "2026-10-25T01:10:00+00:00",
    },
  ]);
  // Before the first reading in the new offset, the old one is still in force.
  assert.equal(
    clock.format(Date.parse("2026-10-25T01:05:00Z") / 1000),
    "2026-10-25T02:05:00+01:00",
  );
  assert.equal(
    clock.format(Date.parse("2026-10-25T01:10:00Z") / 1000),
    "2026-10-25T01:10:00+00:00",
  );
  assert.equal(
    clock.format(Date.parse("2026-10-24T20:00:00Z") / 1000),
    "2026-10-24T21:00:00+01:00",
  );
  // "Z" after "+00:00" is the same offset: no change, and the first spelling is kept.
  assert.equal(
    clock.format(Date.parse("2026-10-25T01:10:01Z") / 1000),
    "2026-10-25T01:10:01+00:00",
  );
  assert.equal(readingGaps(readings)[0].missingSeconds, 658);
  assert.deepEqual(readingsClock(load("evening.csv")).changes, []);
});

test("the report states each clock change, escaped, and says nothing when there is none", () => {
  const readings = load("autumn-back.csv");
  const html = renderReport({
    sessions: detectSessions(readings),
    windows: windowLevels(readings),
    gaps: readingGaps(readings),
    clockChanges: readingsClock(readings).changes,
    source: "autumn-back.csv",
    calibrated: false,
  });
  assert.ok(
    html.includes(
      '<p class="notice">Clocks changed from +01:00 to +00:00: the last reading at +01:00 was <span class="time">2026-10-25T01:59:59+01:00</span> and the first at +00:00 was <span class="time">2026-10-25T01:00:00+00:00</span>. Times are shown in the offset in force at each moment.</p>',
    ),
  );
  assert.ok(html.indexOf("Clocks changed") < html.indexOf("<h2>Summary</h2>"));
  assert.doesNotMatch(
    renderReport({ sessions: [], windows: [], source: "x.csv" }),
    /Clocks changed/,
  );
  const hostile = renderReport({
    sessions: [],
    windows: [],
    source: "x.csv",
    clockChanges: [{ from: "<b>", to: "&", lastBefore: "'", firstAfter: '"' }],
  });
  assert.match(hostile, /Clocks changed from &lt;b&gt; to &amp;:/);
  assert.doesNotMatch(hostile, /<b>/);
});

test("CLI reports both fixture nights, with the change stated", () => {
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-clock-"));
  try {
    for (const [name, text] of [
      ["spring-forward.csv", "from +00:00 to +01:00"],
      ["autumn-back.csv", "from +01:00 to +00:00"],
    ]) {
      const output = join(directory, `${name}.html`);
      const result = spawnSync(process.execPath, [cli, fileURLToPath(fixture(name)), output], {
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(readFileSync(output, "utf8").includes(`Clocks changed ${text}`));
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("generator reproduces both committed clock-change fixtures byte for byte", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-clock-fixtures-"));
  try {
    execFileSync(process.execPath, [
      fileURLToPath(fixture("generate-clock-changes.js")),
      directory,
    ]);
    for (const name of ["spring-forward.csv", "autumn-back.csv"]) {
      assert.deepEqual(readFileSync(join(directory, name)), readFileSync(fixture(name)), name);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
