import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { renderReport } from "../src/report.js";

const session = {
  start: "2026-10-23T20:00:00+00:00",
  end: "2026-10-23T20:30:00+00:00",
  durationSeconds: 1800,
  laeq: 55,
  lamax: 56.2,
  lateNight: false,
};
const window = {
  start: "2026-10-23T20:00:00+00:00",
  end: "2026-10-23T20:15:00+00:00",
  count: 900,
  laeq: 55,
  lamax: 56.2,
  la90: 54.1,
  complete: true,
};
const render = (options = {}) =>
  renderReport({ sessions: [session], windows: [window], source: "evening.csv", ...options });
const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

test("report is a complete self-contained document and escapes hostile source text", () => {
  // No path separators: renderReport keeps only the text after the last one.
  const source = "<script>alert(\"x\")<script> & 'quoted'";
  const html = render({ source });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<html lang="en-GB">/);
  assert.match(html, /<meta charset="utf-8">/);
  assert.match(html, /<meta name="viewport"/);
  assert.equal((html.match(/<style>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<script|<link|<img|src\s*=|href\s*=|url\(/i);
  assert.ok(
    html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;script&gt; &amp; &#39;quoted&#39;"),
  );
  assert.ok(!html.includes(source));
  assert.equal((html.match(/<table>/g) ?? []).length, 2);
});

// 10 table cells, plus the loudest session's LAeq, LAmax and start in the summary.
test("every interpolated table value is escaped, including timestamp, number and level fields", () => {
  const hostile = '<b title="x">&\'</b>';
  const html = render({
    sessions: [{ ...session, start: hostile, end: hostile, laeq: hostile, lamax: hostile }],
    windows: [
      {
        ...window,
        start: hostile,
        end: hostile,
        count: hostile,
        laeq: hostile,
        lamax: hostile,
        la90: hostile,
      },
    ],
  });
  assert.ok(!html.includes(hostile));
  assert.equal(
    (html.match(/&lt;b title=&quot;x&quot;&gt;&amp;&#39;&lt;\/b&gt;/g) ?? []).length,
    13,
  );
});

test("source shows only the file name, whatever path a caller passes", () => {
  for (const source of [
    "evening.csv",
    "/Users/someone/noise/evening.csv",
    "reports/2026/evening.csv",
    "C:\\Users\\someone\\noise\\evening.csv",
    "../evening.csv",
  ]) {
    const html = render({ source });
    assert.match(html, /<p>Source: evening\.csv<\/p>/, source);
    assert.doesNotMatch(html, /someone|reports\/2026|\.\.\//, source);
  }
  assert.match(render({ source: "/tmp/<b>&.csv" }), /<p>Source: &lt;b&gt;&amp;\.csv<\/p>/);
});

test("recording gaps are listed with escaped values, or stated as absent", () => {
  assert.match(render(), /No recording gaps\./);
  const gap = {
    before: "2026-10-23T21:02:29+00:00",
    after: "2026-10-23T21:07:30+00:00",
    missingSeconds: 300,
  };
  const html = render({ gaps: [gap] });
  assert.doesNotMatch(html, /No recording gaps/);
  assert.equal((html.match(/<table>/g) ?? []).length, 3);
  assert.match(
    html,
    /<td>2026-10-23T21:02:29\+00:00<\/td><td>2026-10-23T21:07:30\+00:00<\/td><td>5 min 0 s<\/td>/,
  );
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
  const html = render({
    sessions: [
      session,
      { ...session, lateNight: true },
      { ...session, lateNight: true, durationSeconds: 3661 },
    ],
  });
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
  const html = render({
    sessions: [],
    windows: [
      window,
      { ...window, complete: false, count: 0, laeq: null, lamax: null, la90: null },
    ],
  });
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
    const result = spawnSync(process.execPath, [cli, input, output], {
      encoding: "utf8",
      cwd: root,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const html = readFileSync(output, "utf8");
    for (const timestamp of ["20:00:00", "20:30:00", "22:50:00", "23:30:00"])
      assert.ok(html.includes(`2026-10-23T${timestamp}+00:00`));
    const sessionTable = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
    assert.equal((sessionTable.match(/<tr>/g) ?? []).length, 2);
    assert.equal((sessionTable.match(/Late night/g) ?? []).length, 1);
    assert.match(html, /Levels are relative/);
    assert.match(html, /Source: evening\.csv/);
    const gapSection = html.slice(
      html.indexOf("<h2>Recording gaps</h2>"),
      html.indexOf("<h2>15-minute windows</h2>"),
    );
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
    assert.match(
      result.stderr,
      /Usage: node src\/cli\.js <readings\.csv or folder>\.\.\. <out\.html>/,
    );
  }
});

test("CLI refuses output resolving to the input file without changing the readings", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-same-file-"));
  try {
    const input = join(directory, "in.csv");
    const content =
      readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
        .split("\n")
        .slice(0, 3)
        .join("\n") + "\n";
    writeFileSync(input, content);
    for (const [source, output] of [
      [input, input],
      ["in.csv", "in.csv"],
      ["in.csv", "./in.csv"],
      ["in.csv", "unused/../in.csv"],
    ]) {
      const result = spawnSync(process.execPath, [cli, source, output], {
        encoding: "utf8",
        cwd: directory,
      });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Output must not resolve to the input file/);
      assert.equal(readFileSync(input, "utf8"), content);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [name, makeLink] of [
  ["hard link", linkSync],
  ["symlink", symlinkSync],
]) {
  test(`CLI refuses a ${name} to the input without changing the readings`, () => {
    const directory = mkdtempSync(join(tmpdir(), "noise-monitor-linked-file-"));
    try {
      const input = join(directory, "readings.csv");
      const output = join(directory, "report.html");
      const content =
        readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
          .split("\n")
          .slice(0, 3)
          .join("\n") + "\n";
      writeFileSync(input, content);
      makeLink(input, output);
      const result = spawnSync(process.execPath, [cli, input, output], {
        encoding: "utf8",
        cwd: directory,
      });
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
    const content =
      readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
        .split("\n")
        .slice(0, 3)
        .join("\n") + "\n";
    writeFileSync(input, content);
    if (!existsSync(output)) {
      t.skip("The temporary file system is case-sensitive");
      return;
    }
    const result = spawnSync(process.execPath, [cli, input, output], {
      encoding: "utf8",
      cwd: directory,
    });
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
      const result = spawnSync(process.execPath, [cli, input, output], {
        encoding: "utf8",
        cwd: root,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an uncertain start is explained beside its session, with the later start", () => {
  const laterStart = "2026-10-23T20:20:00+00:00";
  const text = (uncertainStart) => {
    const html = render({ sessions: [{ ...session, uncertainStart }] });
    return html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>")).replace(/<[^>]+>/g, "");
  };
  assert.ok(
    text({ from: "recording start", laterStart }).endsWith(
      "Start uncertain: the level was already raised when recording began. " +
        `Judged only against the levels before it, this session would start at ${laterStart}.`,
    ),
  );
  assert.ok(
    text({ from: "gap", laterStart: null }).endsWith(
      "Start uncertain: the level was already raised when recording resumed after a gap. " +
        "Judged only against the levels before it, this session would not be counted.",
    ),
  );
  assert.match(
    text({ from: "short break", laterStart }),
    /Start uncertain: it carries on from an earlier uncertain session, with too little quiet between them\./,
  );
  assert.doesNotMatch(render(), /uncertain|May be longer/);
  const mayRun = { start: "2026-10-23T19:00:00+00:00", end: "2026-10-23T21:00:00+00:00" };
  assert.ok(
    render({ sessions: [{ ...session, mayRun }] })
      .replace(/<[^>]+>/g, "")
      .includes(
        `May be longer: judged against the quiet after it, this session would run from ${mayRun.start} to ${mayRun.end}.`,
      ),
  );
  assert.ok(
    !render({
      sessions: [{ ...session, uncertainStart: { from: "gap", laterStart: "<b>" } }],
    }).includes("<b>"),
  );
});

test("a night without sessions, and raised levels that could not be judged, each get one sentence", () => {
  const whole =
    /If music played through the whole recording, with no quiet part to compare it with, it would not be detected\./;
  assert.match(render({ sessions: [] }), whole);
  assert.doesNotMatch(render(), whole);
  const stretch = {
    start: "2026-10-23T22:00:00+00:00",
    end: "2026-10-23T23:00:00+00:00",
    toEnd: true,
  };
  const plain = (unresolved) => render({ unresolved }).replace(/<[^>]+>/g, "");
  assert.ok(
    plain([stretch]).includes(
      `Possible music not counted: the level was raised from ${stretch.start}, when recording resumed after a long gap, ` +
        "to the end of the recording, with too little quiet to compare it with.",
    ),
  );
  assert.ok(
    plain([{ ...stretch, partlyCounted: true }]).includes(
      "too little quiet to compare it with. Only the louder parts listed below were counted.",
    ),
  );
  assert.ok(
    plain([{ ...stretch, toEnd: false }]).includes(
      `to ${stretch.end}, when the next long gap began, with too little quiet`,
    ),
  );
  assert.doesNotMatch(render(), /Possible music/);
});

test("the CLI report carries the uncertainty notes through from the readings", () => {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-uncertain-"));
  try {
    const rows = ["timestamp,dba,band63,band125"];
    let time = Date.parse("2026-12-01T20:00:00Z");
    for (const [seconds, levels] of [
      [1200, "55,64,61"],
      [300, "65,74,71"],
      [1200, "35,43,40"],
      [1200, null],
      [600, "55,64,61"],
    ]) {
      for (let i = 0; i < seconds; i += 1, time += 1000) {
        if (levels)
          rows.push(`${new Date(time).toISOString().replace(".000Z", "+00:00")},${levels}`);
      }
    }
    writeFileSync(join(directory, "in.csv"), `${rows.join("\n")}\n`);
    const result = spawnSync(
      process.execPath,
      [cli, join(directory, "in.csv"), join(directory, "out.html")],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(join(directory, "out.html"), "utf8").replace(/<[^>]+>/g, "");
    assert.match(
      text,
      /already raised when recording began\. Judged only against the levels before it, this session would start at 2026-12-01T20:20:00\+00:00\./,
    );
    assert.match(
      text,
      /the level was raised from 2026-12-01T21:05:00\+00:00, when recording resumed after a long gap, to the end of the recording/,
    );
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
      const result = spawnSync(process.execPath, [cli, input, output], {
        encoding: "utf8",
        cwd: root,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^No readings: the file has a header but no rows/);
      assert.ok(!existsSync(output));
      writeFileSync(existing, "keep me");
      assert.equal(
        spawnSync(process.execPath, [cli, input, existing], { encoding: "utf8", cwd: root }).status,
        1,
      );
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
  for (const [file, passage] of [
    ["README.md", /Keep real readings[^]*?\n\n/],
    ["docs/spec.md", /## Data \/ Privacy[^]*?\n## /],
  ]) {
    const [text] = passage.exec(readFileSync(join(root, file), "utf8"));
    assert.match(text, /`recordings\/`/, file);
    assert.match(text, /`reports\/`/, file);
  }
});
