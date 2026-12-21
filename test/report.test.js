import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { renderReport } from "../src/report.js";

const session = {
  start: "2026-10-23T20:00:00+00:00", end: "2026-10-23T20:30:00+00:00",
  durationSeconds: 1800, laeq: 55, lamax: 56.2, lateNight: false,
};
const window = {
  start: "2026-10-23T20:00:00+00:00", end: "2026-10-23T20:15:00+00:00",
  count: 900, laeq: 55, lamax: 56.2, la90: 54.1, complete: true,
};
const render = (options = {}) => renderReport({ sessions: [session], windows: [window], source: "evening.csv", ...options });
const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

test("report is a complete self-contained document and escapes hostile source text", () => {
  // No path separators: renderReport keeps only the text after the last one.
  const source = '<script>alert("x")<script> & \'quoted\'';
  const html = render({ source });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<html lang="en-GB">/);
  assert.match(html, /<meta charset="utf-8">/);
  assert.match(html, /<meta name="viewport"/);
  assert.equal((html.match(/<style>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<script|<link|<img|src\s*=|href\s*=|url\(/i);
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;script&gt; &amp; &#39;quoted&#39;"));
  assert.ok(!html.includes(source));
  assert.equal((html.match(/<table>/g) ?? []).length, 2);
});

// 10 table cells, plus the loudest session's LAeq, LAmax and start in the summary.
test("every interpolated table value is escaped, including timestamp, number and level fields", () => {
  const hostile = '<b title="x">&\'</b>';
  const html = render({
    sessions: [{ ...session, start: hostile, end: hostile, laeq: hostile, lamax: hostile }],
    windows: [{ ...window, start: hostile, end: hostile, count: hostile, laeq: hostile, lamax: hostile, la90: hostile }],
  });
  assert.ok(!html.includes(hostile));
  assert.equal((html.match(/&lt;b title=&quot;x&quot;&gt;&amp;&#39;&lt;\/b&gt;/g) ?? []).length, 13);
});

test("source shows only the file name, whatever path a caller passes", () => {
  for (const source of [
    "evening.csv", "/Users/someone/noise/evening.csv", "reports/2026/evening.csv",
    "C:\\Users\\someone\\noise\\evening.csv", "../evening.csv",
  ]) {
    const html = render({ source });
    assert.match(html, /<p>Source: evening\.csv<\/p>/, source);
    assert.doesNotMatch(html, /someone|reports\/2026|\.\.\//, source);
  }
  assert.match(render({ source: "/tmp/<b>&.csv" }), /<p>Source: &lt;b&gt;&amp;\.csv<\/p>/);
});

test("recording gaps are listed with escaped values, or stated as absent", () => {
  assert.match(render(), /No recording gaps\./);
  const gap = { before: "2026-10-23T21:02:29+00:00", after: "2026-10-23T21:07:30+00:00", missingSeconds: 300 };
  const html = render({ gaps: [gap] });
  assert.doesNotMatch(html, /No recording gaps/);
  assert.equal((html.match(/<table>/g) ?? []).length, 3);
  assert.match(html, /<td>2026-10-23T21:02:29\+00:00<\/td><td>2026-10-23T21:07:30\+00:00<\/td><td>5 min 0 s<\/td>/);
  const hostile = '<b title="x">&\'</b>';
  const escaped = render({ gaps: [{ before: hostile, after: hostile, missingSeconds: 1 }] });
  assert.ok(!escaped.includes(hostile));
  assert.doesNotMatch(escaped, /<script|<link|<img|src\s*=|href\s*=|url\(/i);
});

test("relative-level notice is shown unless calibrated is strictly true", () => {
  for (const calibrated of [undefined, false, null, "true", 1]) {
    const html = render({ calibrated });
    assert.match(html, /Levels are relative/);
    assert.match(html, /uncalibrated microphone/);
  }
  const html = render({ calibrated: true });
  assert.doesNotMatch(html, /Levels are relative/);
  assert.match(html, /Levels are from a calibrated microphone/);
});

test("each late-night row has a visible marker; other rows do not, with readable durations and levels", () => {
  const html = render({ sessions: [session, { ...session, lateNight: true }, { ...session, lateNight: true, durationSeconds: 3661 }] });
  const rows = html.match(/<tr>.*?<\/tr>/g).slice(1, 4);
  assert.doesNotMatch(rows[0], /Late night/);
  assert.equal((rows[1].match(/Late night/g) ?? []).length, 1);
  assert.equal((rows[2].match(/Late night/g) ?? []).length, 1);
  assert.match(rows[0], /30 min 0 s/);
  assert.match(rows[2], /1 h 1 min 1 s/);
  assert.match(rows[0], /<td>55\.0<\/td><td>56\.2<\/td>/);
  assert.match(html, /background: #E69F00; color: #222/);
});

test("incomplete windows and null levels are clear and empty sessions have an explicit message", () => {
  const html = render({ sessions: [], windows: [window, { ...window, complete: false, count: 0, laeq: null, lamax: null, la90: null }] });
  assert.match(html, /No music sessions detected\./);
  assert.equal((html.match(/Incomplete/g) ?? []).length, 1);
  assert.match(html, /<td>0<\/td><td>—<\/td><td>—<\/td><td>—<\/td><td>Incomplete<\/td>/);
  assert.match(html, /— means no readings/);
});

test("CLI writes both fixture sessions, late-night and relative notices, and only the input basename", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-report-"));
  try {
    const output = join(directory, "report.html");
    const input = fileURLToPath(new URL("fixtures/evening.csv", import.meta.url));
    const result = spawnSync(process.execPath, [cli, input, output], { encoding: "utf8", cwd: root });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const html = readFileSync(output, "utf8");
    for (const timestamp of ["20:00:00", "20:30:00", "22:50:00", "23:30:00"]) assert.ok(html.includes(`2026-10-23T${timestamp}+00:00`));
    const sessionTable = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
    assert.equal((sessionTable.match(/<tr>/g) ?? []).length, 2);
    assert.equal((sessionTable.match(/Late night/g) ?? []).length, 1);
    assert.match(html, /Levels are relative/);
    assert.match(html, /Source: evening\.csv/);
    const gapSection = html.slice(html.indexOf("<h2>Recording gaps</h2>"), html.indexOf("<h2>15-minute windows</h2>"));
    assert.equal((gapSection.match(/<tr><td>/g) ?? []).length, 1);
    assert.match(gapSection, /<td>5 min 0 s<\/td>/);
    assert.ok(!html.includes(dirname(input)));
    assert.doesNotMatch(html, /<script|<link|<img|src\s*=|href\s*=|url\(/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI with fewer than two arguments exits 2 with usage on stderr", () => {
  for (const args of [[], ["one"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: root });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: node src\/cli\.js <readings\.csv or folder>\.\.\. <out\.html>/);
  }
});

test("CLI refuses output resolving to the input file without changing the readings", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-same-file-"));
  try {
    const input = join(directory, "in.csv");
    const content = readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
      .split("\n").slice(0, 3).join("\n") + "\n";
    writeFileSync(input, content);
    for (const [source, output] of [[input, input], ["in.csv", "in.csv"], ["in.csv", "./in.csv"], ["in.csv", "unused/../in.csv"]]) {
      const result = spawnSync(process.execPath, [cli, source, output], { encoding: "utf8", cwd: directory });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Output must not resolve to the input file/);
      assert.equal(readFileSync(input, "utf8"), content);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [name, makeLink] of [["hard link", linkSync], ["symlink", symlinkSync]]) {
  test(`CLI refuses a ${name} to the input without changing the readings`, () => {
    const directory = mkdtempSync(join(tmpdir(), "noise-monitor-linked-file-"));
    try {
      const input = join(directory, "readings.csv");
      const output = join(directory, "report.html");
      const content = readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
        .split("\n").slice(0, 3).join("\n") + "\n";
      writeFileSync(input, content);
      makeLink(input, output);
      const result = spawnSync(process.execPath, [cli, input, output], { encoding: "utf8", cwd: directory });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /Output must not resolve to the input file/);
      assert.equal(readFileSync(input, "utf8"), content);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("CLI refuses a case-variant input name without changing the readings", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-case-variant-"));
  try {
    const input = join(directory, "readings.csv");
    const output = input.toUpperCase();
    const content = readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
      .split("\n").slice(0, 3).join("\n") + "\n";
    writeFileSync(input, content);
    if (!existsSync(output)) {
      t.skip("The temporary file system is case-sensitive");
      return;
    }
    const result = spawnSync(process.execPath, [cli, input, output], { encoding: "utf8", cwd: directory });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Output must not resolve to the input file/);
    assert.equal(readFileSync(input, "utf8"), content);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI read, parse and write failures exit 1 with their reason on stderr", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-errors-"));
  try {
    const malformed = join(directory, "malformed.csv");
    writeFileSync(malformed, "timestamp,dba,band63,band125\ninvalid,35,43,40\n");
    const fixture = fileURLToPath(new URL("fixtures/evening.csv", import.meta.url));
    for (const [input, output, reason] of [
      [join(directory, "missing.csv"), join(directory, "report.html"), /ENOENT/],
      [join(directory, "missing.csv"), malformed, /ENOENT/],
      [malformed, join(directory, "report.html"), /Line 2: timestamp must be ISO 8601/],
      [fixture, join(directory, "missing", "report.html"), /ENOENT/],
    ]) {
      const result = spawnSync(process.execPath, [cli, input, output], { encoding: "utf8", cwd: root });
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("README documents the CLI usage line and exit codes it actually uses", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const usage = spawnSync(process.execPath, [cli], { encoding: "utf8", cwd: root }).stderr.trim();
  assert.ok(readme.includes(usage.replace(/^Usage: /, "")), usage);
  for (const code of [0, 1, 2]) assert.match(readme, new RegExp(`^\\| ${code} \\| `, "m"));
  assert.match(readFileSync(new URL("../.gitignore", import.meta.url), "utf8"), /^reports\/$/m);
});

test("CLI refuses a header-only file with exit 1 and writes no report", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-no-readings-"));
  try {
    const input = join(directory, "empty.csv");
    const output = join(directory, "report.html");
    const existing = join(directory, "existing.html");
    for (const content of ["timestamp,dba,band63,band125\n", "timestamp,dba,band63,band125"]) {
      writeFileSync(input, content);
      const result = spawnSync(process.execPath, [cli, input, output], { encoding: "utf8", cwd: root });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^No readings: the file has a header but no rows/);
      assert.ok(!existsSync(output));
      writeFileSync(existing, "keep me");
      assert.equal(spawnSync(process.execPath, [cli, input, existing], { encoding: "utf8", cwd: root }).status, 1);
      assert.equal(readFileSync(existing, "utf8"), "keep me");
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("recordings/ and reports/ are git-ignored, fixtures are not, and the documents name both folders", () => {
  const ignored = (path) => spawnSync("git", ["check-ignore", "-q", path], { cwd: root }).status;
  assert.equal(ignored("recordings/2026-12-01/x.csv"), 0);
  assert.equal(ignored("reports/night.html"), 0);
  assert.equal(ignored("test/fixtures/a-new-fixture.csv"), 1);
  for (const [file, passage] of [["README.md", /Keep real readings[^]*?\n\n/], ["docs/spec.md", /## Data \/ Privacy[^]*?\n## /]]) {
    const [text] = passage.exec(readFileSync(join(root, file), "utf8"));
    assert.match(text, /`recordings\/`/, file);
    assert.match(text, /`reports\/`/, file);
  }
});
