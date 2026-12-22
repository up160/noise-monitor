import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { parseReadings } from "../src/readings.js";

const CLI = new URL("../src/record-cli.js", import.meta.url).pathname;
const RATE = 44100;
const HOURS = ["--from", "12:00", "--to", "12:00"];

function start(t, args) {
  const folder = join(mkdtempSync(join(tmpdir(), "record-cli-")), "recordings");
  t.after(() => rmSync(join(folder, ".."), { recursive: true, force: true }));
  const child = spawn(process.execPath, [CLI, ...(args ?? [folder, "--rate", String(RATE), ...HOURS])],
    { env: { ...process.env, TZ: "UTC" } });
  t.after(() => child.kill("SIGKILL"));
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", (data) => { output.stdout += data; });
  child.stderr.on("data", (data) => { output.stderr += data; });
  child.stdin.on("error", () => {});
  return { child, folder, output, closed: once(child, "close") };
}

/** Send live audio, in pieces that split samples across writes, until `done` or a minute is up. */
async function play(child, done, make = (n) => 0.1 * Math.sin((2 * Math.PI * 440 * n) / RATE)) {
  const began = Date.now();
  let sent = 0;
  while (!done() && Date.now() - began < 60000) {
    const due = Math.floor(((Date.now() - began) / 1000) * RATE);
    const bytes = Buffer.alloc((due - sent) * 4);
    for (let n = sent; n < due; n += 1) bytes.writeFloatLE(make(n), (n - sent) * 4);
    child.stdin.write(bytes.subarray(0, 4001));
    child.stdin.write(bytes.subarray(4001));
    sent = due;
    await wait(50);
  }
}

const nightFiles = (folder) => (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [])
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name }) => readdirSync(join(folder, name)).map((file) => join(folder, name, file)));
const recorded = (folder) => nightFiles(folder).flatMap((path) => parseReadings(readFileSync(path, "utf8")));

test("live audio on standard input is recorded until the recorder is stopped", async (t) => {
  const { child, folder, output, closed } = start(t);
  await play(child, () => recorded(folder).length >= 2);
  child.kill("SIGTERM");
  const [code] = await closed;
  assert.equal(code, 0, output.stderr);
  const readings = recorded(folder);
  assert.ok(readings.length >= 2, `${readings.length} readings; ${output.stderr}`);
  assert.equal(output.stdout, "");
  assert.deepEqual(readdirSync(folder).filter((name) => name.endsWith(".lock")), []);
});

test("silence is reported on stderr and in recorder.log, and audio that ends is a failure", async (t) => {
  const { child, folder, output, closed } = start(t);
  await play(child, () => /no signal/i.test(output.stderr), () => 0);
  child.stdin.end();
  const [code] = await closed;
  assert.equal(code, 1);
  assert.match(output.stderr, /no signal/i);
  assert.match(output.stderr, /audio ended/i);
  assert.equal(readFileSync(join(folder, "recorder.log"), "utf8"), output.stderr);
  assert.deepEqual(nightFiles(folder), []);
});

test("usage errors exit 2 and say what is wrong", async (t) => {
  for (const [args, message] of [
    [[], /Usage/], [["out", "--rate", "48000"], /--from/], [["out", "--rate", "x", ...HOURS], /sample rate/i],
    [["out", "--rate", "48000", "--from", "25:00", "--to", "08:00"], /from must be/],
    [["out", "extra", "--rate", "48000", ...HOURS], /Usage/], [["out", "--bogus", "1", ...HOURS], /Usage/],
  ]) {
    const { output, closed } = start(t, args);
    const [code] = await closed;
    assert.equal(code, 2, args.join(" "));
    assert.match(output.stderr, message);
  }
  assert.ok(!existsSync("out"));
});
