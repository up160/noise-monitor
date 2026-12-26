import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const evening = readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8");
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

function inTemp(callback) {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-parent-"));
  try {
    return callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("a parent folder gives one report per night folder, named after it", () => {
  inTemp((directory) => {
    const parent = join(directory, "recordings");
    mkdirSync(join(parent, "2026-10-23"), { recursive: true });
    mkdirSync(join(parent, "2026-10-24"));
    mkdirSync(join(parent, "empty"));
    mkdirSync(join(parent, ".hidden"));
    writeFileSync(join(parent, "2026-10-23", "a.csv"), evening);
    writeFileSync(join(parent, "2026-10-24", "b.csv"), evening);
    writeFileSync(join(parent, ".hidden", "c.csv"), evening);
    const out = join(directory, "out", "reports");
    const result = run([parent, out]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(out).sort(), [
      "2026-10-23.html",
      "2026-10-24.html",
      "index.html",
      "trends.html",
    ]);
    const single = join(directory, "single.html");
    assert.equal(run([join(parent, "2026-10-23", "a.csv"), single]).status, 0);
    assert.equal(readFileSync(join(out, "2026-10-23.html"), "utf8"), readFileSync(single, "utf8"));
  });
});

test("a bad night is named and does not stop the others", () => {
  inTemp((directory) => {
    const parent = join(directory, "recordings");
    mkdirSync(join(parent, "a-good"), { recursive: true });
    mkdirSync(join(parent, "b-bad"));
    writeFileSync(join(parent, "a-good", "x.csv"), evening);
    writeFileSync(join(parent, "b-bad", "y.csv"), "nonsense\n");
    const out = join(directory, "out");
    const result = run([parent, out]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^b-bad: Line 1:/);
    assert.ok(existsSync(join(out, "a-good.html")));
    assert.ok(!existsSync(join(out, "b-bad.html")));
    const index = readFileSync(join(out, "index.html"), "utf8");
    assert.match(index, /<a href="a-good\.html">a-good<\/a>/);
    assert.match(index, /b-bad<\/td><td colspan="6">Not reported: y\.csv: Line 1:/);
  });
});

test("a folder with CSV files of its own is one night, as before, and a file cannot be the output folder", () => {
  inTemp((directory) => {
    const parent = join(directory, "recordings");
    mkdirSync(join(parent, "sub"), { recursive: true });
    writeFileSync(join(parent, "own.csv"), evening);
    writeFileSync(join(parent, "sub", "other.csv"), "ignored");
    const report = join(directory, "report.html");
    assert.equal(run([parent, report]).status, 0);
    assert.match(readFileSync(report, "utf8"), /Source: own\.csv/);
    const nested = join(directory, "nested");
    mkdirSync(join(nested, "n1"), { recursive: true });
    writeFileSync(join(nested, "n1", "a.csv"), evening);
    const result = run([nested, report]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /must be a folder/);
  });
});

test("a folder with no CSV files anywhere is still an error", () => {
  inTemp((directory) => {
    mkdirSync(join(directory, "parent", "sub"), { recursive: true });
    const result = run([join(directory, "parent"), join(directory, "out.html")]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No CSV files/);
  });
});

test("a night folder called index is refused before anything is written", () => {
  inTemp((directory) => {
    mkdirSync(join(directory, "parent", "Index"), { recursive: true });
    writeFileSync(join(directory, "parent", "Index", "a.csv"), evening);
    const out = join(directory, "out");
    const result = run([join(directory, "parent"), out]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /"index"/);
    assert.ok(!existsSync(out));
  });
});

test("a night folder called trends is refused too", () => {
  inTemp((directory) => {
    mkdirSync(join(directory, "parent", "trends"), { recursive: true });
    writeFileSync(join(directory, "parent", "trends", "a.csv"), evening);
    const result = run([join(directory, "parent"), join(directory, "out")]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /"trends"/);
  });
});

// Reading locked.csv fails as it does without read permission, even when the tests run as root.
const lockedFile = `data:text/javascript,${encodeURIComponent(`
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const read = fs.readFileSync;
  fs.readFileSync = (path, ...rest) => {
    if (!String(path).endsWith("locked.csv")) return read(path, ...rest);
    throw Object.assign(new Error("EACCES: permission denied, open '" + path + "'"), { code: "EACCES", path });
  };
  syncBuiltinESMExports();
`)}`;

for (const [name, files, reason] of [
  [
    "a malformed row",
    { "a.csv": evening, "b.csv": "timestamp,dba,band63,band125\n1,2\n" },
    "b.csv: Line 2: expected four CSV fields",
  ],
  [
    "a malformed row in a night with one file",
    { "b.csv": "timestamp,dba,band63,band125\n1,2\n" },
    "b.csv: Line 2: expected four CSV fields",
  ],
  // "$&", "$$" and "$`" are special in a replacement string, so must not reach one.
  ...["b$&.csv", "b$$.csv", "b$`.csv"].map((file) => [
    `a malformed row in ${file}`,
    { "a.csv": evening, [file]: "timestamp,dba,band63,band125\n1,2\n" },
    `${file.replace("&", () => "&amp;")}: Line 2: expected four CSV fields`,
  ]),
  [
    "overlapping files",
    { "a.csv": evening, "b.csv": evening },
    "b.csv overlaps a.csv: its first reading ",
  ],
  [
    "an unreadable file",
    { "a.csv": evening, "locked.csv": evening },
    "locked.csv: EACCES: permission denied, open &#39;locked.csv&#39;",
  ],
  [
    "an unreadable file in a night with one file",
    { "locked.csv": evening },
    "EACCES: permission denied, open &#39;locked.csv&#39;",
  ],
]) {
  test(`the overview pages name the file but never its folder: ${name}`, () => {
    inTemp((directory) => {
      const parent = join(directory, "someone", "recordings");
      mkdirSync(join(parent, "n1"), { recursive: true });
      for (const [file, text] of Object.entries(files))
        writeFileSync(join(parent, "n1", file), text);
      const out = join(directory, "out");
      const result = spawnSync(process.execPath, ["--import", lockedFile, cli, parent, out], {
        encoding: "utf8",
      });
      assert.equal(result.status, 1, result.stderr);
      for (const page of ["index.html", "trends.html"]) {
        const html = readFileSync(join(out, page), "utf8");
        assert.ok(
          html.includes(`Not reported: ${reason}`),
          `${page}: ${/Not reported[^<]*/.exec(html)}`,
        );
        assert.ok(!html.includes("someone") && !html.includes(directory), `${page} shows a folder`);
      }
      // The terminal still says which night failed, and gives the full path of a file it names.
      assert.match(result.stderr, /^n1: /);
      if (Object.keys(files).length > 1 || files["locked.csv"]) {
        assert.ok(
          result.stderr.includes(join(parent, "n1", Object.keys(files).at(-1))),
          result.stderr,
        );
      }
    });
  });
}

test("a report that cannot be written does not show the output folder's path either", () => {
  inTemp((directory) => {
    const parent = join(directory, "recordings");
    const out = join(directory, "someone", "out");
    mkdirSync(join(parent, "n1"), { recursive: true });
    mkdirSync(join(out, "n1.html"), { recursive: true });
    writeFileSync(join(parent, "n1", "a.csv"), evening);
    assert.equal(run([parent, out]).status, 1);
    for (const page of ["index.html", "trends.html"]) {
      const html = readFileSync(join(out, page), "utf8");
      assert.match(html, /Not reported: EISDIR[^<]*n1\.html/);
      assert.ok(!html.includes("someone"), page);
    }
  });
});
