import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const evening = fileURLToPath(new URL("fixtures/evening.csv", import.meta.url));
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

function report(extra) {
  const directory = mkdtempSync(join(tmpdir(), "noise-monitor-late-"));
  try {
    const out = join(directory, "r.html");
    const result = run([...(extra.before ?? []), evening, out, ...(extra.after ?? [])]);
    return { result, html: result.status === 0 ? readFileSync(out, "utf8") : undefined };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the default is 23:00 and an earlier late hour flags more sessions", () => {
  const lateCount = (html) => html.match(/Late night/g)?.length ?? 0;
  const base = report({});
  assert.match(base.html, /Running after 23:00/);
  const early = report({ before: ["--late-hour", "20"] });
  assert.match(early.html, /Running after 20:00/);
  assert.ok(lateCount(early.html) > lateCount(base.html));
  // The option works after the output path, and in the = form.
  assert.equal(report({ after: ["--late-hour=20"] }).html, early.html);
});

test("a bad --late-hour exits 2 with a message and writes nothing", () => {
  for (const value of ["24", "-1", "x", "7", "7.5"]) {
    const { result } = report({ before: [`--late-hour=${value}`] });
    assert.equal(result.status, 2, value);
    assert.match(result.stderr, /--late-hour/);
  }
  assert.equal(report({ after: ["--late-hour"] }).result.status, 2);
});

test("--late-end-hour changes the window and its wording; equal hours are refused", () => {
  const custom = report({ before: ["--late-hour=20", "--late-end-hour", "22"] });
  assert.equal(custom.result.status, 0, custom.result.stderr);
  assert.match(custom.html, /Running between 20:00 and 22:00/);
  const seven = report({ before: ["--late-hour=7", "--late-end-hour=9"] });
  assert.equal(seven.result.status, 0, seven.result.stderr);
  for (const args of [
    ["--late-hour=5", "--late-end-hour=5"],
    ["--late-end-hour=7"].concat("--late-hour=7"),
    ["--late-end-hour=24"],
    ["--late-end-hour=x"],
  ]) {
    const { result } = report({ before: args });
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, /--late/);
  }
});
