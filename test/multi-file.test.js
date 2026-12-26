import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { mergeReadings, parseReadings } from "../src/readings.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const evening = readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8");
const [header, ...rows] = evening.trimEnd().split("\n");
const csv = (part) => `${header}\n${part.join("\n")}\n`;
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

function inTemp(callback) {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-multi-"));
  try {
    return callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("mergeReadings orders files by their first reading and refuses overlaps naming both", () => {
  const a = { name: "a.csv", readings: parseReadings(csv(rows.slice(0, 10))) };
  const b = { name: "b.csv", readings: parseReadings(csv(rows.slice(10, 20))) };
  const empty = { name: "empty.csv", readings: [] };
  assert.deepEqual(mergeReadings([b, empty, a]), parseReadings(csv(rows.slice(0, 20))));
  assert.deepEqual(mergeReadings([empty]), []);
  const overlap = { name: "c.csv", readings: parseReadings(csv(rows.slice(9, 12))) };
  assert.throws(
    () => mergeReadings([a, overlap]),
    /^Error: c\.csv overlaps a\.csv: its first reading 2026-10-23T19:00:09\+00:00 is not after a\.csv's last reading 2026-10-23T19:00:09\+00:00$/,
  );
  assert.throws(() => mergeReadings([a, a]), /a\.csv overlaps a\.csv/);
});

test("a night split into three files, given out of order, reports as the single file does", () => {
  inTemp((directory) => {
    // Split at 20:15 (mid-session) and inside the 21:05–21:10 recording gap.
    const cuts = [
      rows.findIndex((row) => row.startsWith("2026-10-23T20:15:00")),
      rows.findIndex((row) => row.startsWith("2026-10-23T21:10:00")),
    ];
    const parts = [rows.slice(0, cuts[0]), rows.slice(cuts[0], cuts[1]), rows.slice(cuts[1])];
    const names = parts.map((part, index) => {
      const name = join(directory, `night-${index + 1}.csv`);
      writeFileSync(name, csv(part));
      return name;
    });
    const single = join(directory, "single.html");
    const joined = join(directory, "joined.html");
    assert.equal(
      run([fileURLToPath(new URL("fixtures/evening.csv", import.meta.url)), single]).status,
      0,
    );
    const result = run([names[2], names[0], names[1], joined]);
    assert.equal(result.status, 0, result.stderr);
    const joinedHtml = readFileSync(joined, "utf8");
    assert.match(joinedHtml, /<p>Sources: night-3\.csv, night-1\.csv, night-2\.csv<\/p>/);
    assert.ok(!joinedHtml.includes(directory));
    // The 21:05–21:10 gap is where night-2 ends and night-3 begins (#41).
    assert.match(joinedHtml, /<td>5 min 0 s<\/td><td>night-2\.csv → night-3\.csv<\/td><\/tr>/);
    const withoutSources = joinedHtml
      .replace(/<p>Sources: [^<]*<\/p>/, "")
      .replace('<th scope="col">Files</th>', "")
      .replace("<td>night-2.csv → night-3.csv</td>", "");
    assert.equal(
      withoutSources,
      readFileSync(single, "utf8").replace(/<p>Source: evening\.csv<\/p>/, ""),
    );
  });
});

test("overlapping files, a bad row in one of several, and empty inputs exit 1 naming the file", () => {
  inTemp((directory) => {
    const first = join(directory, "first.csv");
    const second = join(directory, "second.csv");
    const output = join(directory, "report.html");
    writeFileSync(first, csv(rows.slice(0, 600)));
    writeFileSync(second, csv(rows.slice(599, 1200)));
    let result = run([second, first, output]);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /second\.csv overlaps .*first\.csv: its first reading 2026-10-23T19:09:59\+00:00/,
    );
    result = run([first, first, output]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /first\.csv overlaps .*first\.csv/);
    writeFileSync(second, csv([rows[600], "2026-10-23T19:10:01+00:00,loud,43,40"]));
    result = run([first, second, output]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /second\.csv: Line 3: dba must be a finite number/);
    writeFileSync(first, `${header}\n`);
    writeFileSync(second, `${header}\n`);
    result = run([first, second, output]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^No readings: the files have headers but no rows/);
    assert.ok(!existsSync(output));
  });
});

test("output resolving to any of several inputs is refused with exit 2", () => {
  inTemp((directory) => {
    const first = join(directory, "first.csv");
    const second = join(directory, "second.csv");
    writeFileSync(first, csv(rows.slice(0, 10)));
    writeFileSync(second, csv(rows.slice(10, 20)));
    const result = run([first, second, second]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Output must not resolve to an input file/);
    assert.equal(readFileSync(second, "utf8"), csv(rows.slice(10, 20)));
  });
});
