import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { renderIndex } from "../src/nights-index.js";
import { renderReport } from "../src/report.js";
import { renderTrends } from "../src/trends.js";

const period = { first: "2026-10-23T19:00:00+00:00", last: "2026-10-23T22:59:59+00:00" };
const session = {
  start: "2026-10-23T19:00:00+00:00",
  end: "2026-10-23T20:00:00+00:00",
  durationSeconds: 3600,
  laeq: 55,
  lamax: 56,
  lateNight: false,
};
const uncertainStart = { from: "recording start", laterStart: null };
const mayRun = { start: session.start, end: session.end };
const stretch = { start: session.start, end: session.end, toEnd: true, partlyCounted: false };
const night = (overrides) => ({
  name: "n1",
  file: "n1.html",
  sessions: [session],
  unresolved: [],
  gaps: [],
  period,
  ...overrides,
});

const certain = night({});
const uncertain = {
  "an uncertain start": night({ sessions: [session, { ...session, uncertainStart }] }),
  "a session that may be longer": night({ sessions: [{ ...session, mayRun }] }),
  "raised levels not counted beside a session": night({ unresolved: [stretch] }),
  "raised levels not counted and no session": night({ sessions: [], unresolved: [stretch] }),
};
const musicTotal = (data) =>
  renderReport({ ...data, windows: [], source: "n1.csv" }).match(
    /<dt>Music sessions<\/dt><dd>(.*?)<\/dd>/,
  )[1];

for (const [reason, data] of Object.entries(uncertain)) {
  test(`${reason} marks the night's summary, the index and the trends table`, () => {
    assert.match(
      musicTotal(data),
      /^(\d, .* in total|None detected) \(uncertain: see the notes under “Music sessions”\)$/,
    );
    for (const render of [renderIndex, renderTrends]) {
      const html = render([data, { ...certain, name: "n2", file: "n2.html" }]);
      const rows = html.match(/<tr><td>.*<\/tr>/g);
      assert.match(rows[0], /<span class="badge">Uncertain<\/span>/);
      assert.doesNotMatch(rows[1], /Uncertain/);
      assert.match(html, /Nights marked “Uncertain”/);
    }
  });
}

test("a night with nothing uncertain has no mark and no explanation of one", () => {
  assert.equal(musicTotal(certain), "1, 1 h 0 min 0 s in total");
  assert.equal(musicTotal(night({ sessions: [] })), "None detected");
  for (const render of [renderIndex, renderTrends])
    assert.doesNotMatch(render([certain, { name: "x", error: "bad" }]), /uncertain/i);
});

test("a night can be both uncertain and look like several nights", () => {
  const html = renderIndex([night({ unresolved: [stretch], gaps: [{ missingSeconds: 20000 }] })]);
  assert.match(html, /Several nights\?<\/span> <span class="badge">Uncertain</);
});

test("the CLI marks the same nights on every page, from the readings", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-uncertain-"));
  try {
    const start = Date.parse("2026-10-23T19:00:00Z");
    // Background, an hour of music, then quiet; and after a long gap, raised levels with no quiet.
    const nights = {
      "a-start": [
        [0, 7200, "45,53,50"],
        [7200, 3600, "55,64,61"],
        [10800, 3600, "35,43,40"],
      ],
      "b-uncounted": [
        [0, 1200, "35,43,40"],
        [3000, 1800, "55,64,61"],
      ],
      "c-certain": [
        [0, 1200, "35,43,40"],
        [1200, 1800, "55,64,61"],
        [3000, 1200, "35,43,40"],
      ],
    };
    for (const [name, parts] of Object.entries(nights)) {
      mkdirSync(join(directory, "in", name), { recursive: true });
      const rows = parts.flatMap(([from, length, levels]) =>
        Array.from(
          { length },
          (_, i) =>
            `${new Date(start + (from + i) * 1000).toISOString().replace(".000Z", "+00:00")},${levels}`,
        ),
      );
      writeFileSync(
        join(directory, "in", name, "r.csv"),
        `timestamp,dba,band63,band125\n${rows.join("\n")}\n`,
      );
    }
    const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [cli, join(directory, "in"), join(directory, "out")],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const page = (name) => readFileSync(join(directory, "out", `${name}.html`), "utf8");
    for (const [name, marked] of [
      ["a-start", true],
      ["b-uncounted", true],
      ["c-certain", false],
    ]) {
      assert.equal(/<dt>Music sessions<\/dt><dd>[^<]*uncertain/.test(page(name)), marked, name);
      for (const overview of ["index", "trends"]) {
        const row = page(overview)
          .split("\n")
          .find((line) => line.includes(`>${name}</a>`));
        assert.equal(row.includes(">Uncertain<"), marked, `${overview}: ${name}`);
      }
    }
    assert.match(page("a-start"), /<dd>1, 3 h 0 min 0 s in total \(uncertain/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
