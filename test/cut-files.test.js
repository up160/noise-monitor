import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildNight } from "../src/build-report.js";
import { parseReadings, readFile } from "../src/readings.js";

const HEADER = "timestamp,dba,band63,band125\n";
const row = (hour, second) =>
  `2026-12-05T${hour}:00:${String(second).padStart(2, "0")}+00:00,-40.12,-45.50,-47.25\n`;
const file = (hour, seconds = 5) =>
  HEADER + Array.from({ length: seconds }, (_, second) => row(hour, second)).join("");

/** Write a night's files into a folder of its own: { directory, night, paths }. */
function setup(t, files) {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-cut-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const night = join(directory, "in", "2026-12-05");
  mkdirSync(night, { recursive: true });
  const paths = Object.entries(files).map(([name, text]) => {
    writeFileSync(join(night, name), text);
    return join(night, name);
  });
  return { directory, night, paths };
}
const run = (...args) =>
  spawnSync(process.execPath, [fileURLToPath(new URL("../src/cli.js", import.meta.url)), ...args], {
    encoding: "utf8",
  });

test("a file cut at any point in its last row is read without that row", () => {
  for (const end of ["\n", "\r\n"]) {
    const whole = file("22", 3).replaceAll("\n", end);
    const last = row("22", 3).replace("\n", end);
    for (let length = 1; length < last.length; length += 1) {
      const { readings, cut } = readFile(whole + last.slice(0, length));
      assert.deepEqual(readings, parseReadings(whole), last.slice(0, length));
      assert.equal(cut, "row");
    }
  }
});

test("an empty file, and one cut at any point in its header, hold no readings", () => {
  for (const start of ["", "\uFEFF"]) {
    for (const header of [HEADER, HEADER.replace("\n", "\r\n")]) {
      for (let length = 0; length < header.length; length += 1) {
        const whole = header.slice(0, length).trimEnd() === HEADER.trimEnd();
        const cut = whole ? "rows" : length ? "header" : "empty";
        assert.deepEqual(readFile(start + header.slice(0, length)), { readings: [], cut });
      }
    }
  }
});

test("a file that ends properly is read as before", () => {
  for (const text of [file("22"), file("22").replaceAll("\n", "\r\n"), HEADER]) {
    assert.deepEqual(readFile(text), { readings: parseReadings(text), cut: null });
  }
});

test("anything else wrong is still refused, with its line", () => {
  assert.throws(() => readFile("time,dba"), /Line 1: header/);
  assert.throws(() => readFile("time,dba\n"), /Line 1: header/);
  assert.throws(
    () => readFile(`${HEADER}2026-12-05T22:00:00+00:00,-40\n${row("22", 1)}`),
    /Line 2: expected four/,
  );
  assert.throws(
    () => readFile(`${HEADER}2026-12-05T22:00:00+00:00,-40\n`),
    /Line 2: expected four/,
  );
  assert.throws(() => readFile(`${HEADER}\n${row("22", 1)}`), /Line 2/);
  // A bad row before a cut one is not excused by it.
  assert.throws(() => readFile(`${HEADER}bad\n2026-12`), /Line 2/);
  assert.throws(() => readFile(HEADER.replace("\n", "").split("").join("\u0000")), /UTF-16/);
});

test("the report names each file cut short and what was left out, without its folder", (t) => {
  const { paths, directory } = setup(t, {
    "a.csv": file("20"),
    "b.csv": `${file("21")}2026-12-05T21:00:05+00:00,-4`,
    "c.csv": HEADER.slice(0, 9),
    "d.csv": "",
    "e.csv": file("23"),
    "f.csv": HEADER.trimEnd(),
  });
  const { html, period } = buildNight(paths);
  assert.match(
    html,
    /b\.csv has no line break after its last row, so that row was left out in case it was cut short/,
  );
  assert.match(html, /c\.csv ends partway through its header, so it holds no readings/);
  assert.match(html, /f\.csv stops right after its header, so it holds no readings/);
  assert.match(html, /d\.csv is empty, so it holds no readings/);
  assert.doesNotMatch(html, /[ae]\.csv (ends|has|stops|is empty)/);
  assert.ok(!html.includes(directory));
  assert.equal(period.last, "2026-12-05T23:00:04+00:00");
});

test("a night with no whole reading in any file is refused, not reported as quiet", (t) => {
  for (const files of [
    { "a.csv": "" },
    { "a.csv": "", "b.csv": HEADER.slice(0, 5) },
    { "a.csv": `${HEADER}2026` },
    { "a.csv": HEADER, "b.csv": "" },
  ]) {
    const { paths, directory } = setup(t, files);
    const result = run(...paths, join(directory, "out.html"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No readings/);
  }
});

test("the index and trends pages mark a night with a file cut short, and only that night", (t) => {
  const { directory } = setup(t, { "a.csv": file("20"), "b.csv": "" });
  const other = join(directory, "in", "2026-12-06");
  mkdirSync(other);
  writeFileSync(join(other, "a.csv"), file("20").replaceAll("12-05", "12-06"));
  const result = run(join(directory, "in"), join(directory, "out"));
  assert.equal(result.status, 0, result.stderr);
  for (const page of ["index.html", "trends.html"]) {
    const html = readFileSync(join(directory, "out", page), "utf8");
    const rows = html.match(/<tr><td>.*<\/tr>/g);
    assert.match(rows[0], /<span class="badge">File cut short<\/span>/, page);
    assert.doesNotMatch(rows[1], /cut short/);
    assert.match(html, /<p>Nights marked “File cut short”/);
    assert.match(html, /\.badge \{/);
  }
});
