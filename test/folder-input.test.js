import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const [header, ...rows] = readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8")
  .trimEnd()
  .split("\n");
const csv = (part) => `${header}\n${part.join("\n")}\n`;
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
const cuts = [
  rows.findIndex((row) => row.startsWith("2026-10-23T20:15:00")),
  rows.findIndex((row) => row.startsWith("2026-10-23T21:10:00")),
];
const parts = [rows.slice(0, cuts[0]), rows.slice(cuts[0], cuts[1]), rows.slice(cuts[1])];

function inTemp(callback) {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-folder-"));
  try {
    return callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("a folder of CSV files reports the same as listing them, ignoring everything else", () => {
  inTemp((directory) => {
    const night = join(directory, "night");
    mkdirSync(join(night, "older"), { recursive: true });
    const names = ["a.csv", "b.CSV", "c.csv"];
    parts.forEach((part, index) => writeFileSync(join(night, names[index]), csv(part)));
    // None of these may be read: a sub-folder's CSV, a hidden macOS copy, a non-CSV file.
    writeFileSync(join(night, "older", "old.csv"), csv(rows.slice(0, 10)));
    writeFileSync(join(night, "._a.csv"), "\u0000\u0005junk");
    writeFileSync(join(night, "notes.txt"), "not readings");
    const listed = join(directory, "listed.html");
    const folder = join(night, "report.html");
    assert.equal(run([...names.map((name) => join(night, name)), listed]).status, 0);
    const result = run([night, folder]);
    assert.equal(result.status, 0, result.stderr);
    const html = readFileSync(folder, "utf8");
    assert.match(html, /<p>Sources: a\.csv, b\.CSV, c\.csv<\/p>/);
    assert.equal(html, readFileSync(listed, "utf8"));
    // The report now sits in the folder; running again must not read it as input.
    assert.equal(run([night, folder]).status, 0);
  });
});

test("folders and files mix, and the usual overlap and output checks apply to the expanded list", () => {
  inTemp((directory) => {
    const night = join(directory, "night");
    mkdirSync(night);
    writeFileSync(join(night, "a.csv"), csv(parts[0]));
    writeFileSync(join(night, "b.csv"), csv(parts[1]));
    const last = join(directory, "last.csv");
    writeFileSync(last, csv(parts[2]));
    const output = join(directory, "report.html");
    assert.equal(run([last, night, output]).status, 0);
    assert.match(readFileSync(output, "utf8"), /<p>Sources: last\.csv, a\.csv, b\.csv<\/p>/);
    let result = run([night, night, output]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /a\.csv overlaps .*a\.csv/);
    result = run([night, join(night, "b.csv")]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Output must not resolve to an input file/);
    assert.equal(readFileSync(join(night, "b.csv"), "utf8"), csv(parts[1]));
  });
});

test("a folder with no CSV files exits 1 naming it and writes nothing", () => {
  inTemp((directory) => {
    const empty = join(directory, "empty");
    mkdirSync(join(empty, "sub"), { recursive: true });
    writeFileSync(join(empty, ".hidden.csv"), csv(rows.slice(0, 10)));
    writeFileSync(join(empty, "readme.txt"), "x");
    const output = join(directory, "report.html");
    const result = run([empty, output]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `No CSV files in ${empty}`);
    assert.ok(!existsSync(output));
  });
});
