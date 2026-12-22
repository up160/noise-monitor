// Local time matters here: nights, hours and clock changes. Set before any Date is used.
process.env.TZ = "Europe/London";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildNight } from "../src/build-report.js";
import { mergeReadings, parseReadings, readingGaps } from "../src/readings.js";
import { createRecorder } from "../src/recorder.js";

const RATE = 44100;
const NIGHT = { from: "19:00", to: "08:00" };

/** `count` samples of a made-up steady sound: 1 kHz with some 63 Hz and 125 Hz. */
let phase = 0;
function sound(count, amplitude = 0.1) {
  return Float32Array.from({ length: count }, () => {
    phase += 1;
    const t = (2 * Math.PI * phase) / RATE;
    return amplitude * (0.5 * Math.sin(1000 * t) + 0.3 * Math.sin(63 * t) + 0.2 * Math.sin(125 * t));
  });
}

function setup(t, options = {}) {
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), "recorder-"));
  if (!options.folder) t.after(() => rmSync(folder, { recursive: true, force: true }));
  const messages = [];
  const recorder = createRecorder({ folder, rate: RATE, ...NIGHT, report: (text) => messages.push(text), ...options });
  /** Deliver audio as it would arrive: pieces of 0.1 s, each at the moment its last sample was heard. */
  const play = (from, seconds, { make = sound, late = 0, speed = 1 } = {}) => {
    const start = Date.parse(from);
    for (let piece = 1; piece <= seconds * 10; piece += 1) {
      recorder.add(make(RATE / 10), start + (piece * 100) / speed + late);
    }
  };
  const nights = () => readdirSync(folder).filter((name) => !name.startsWith(".")).sort();
  const files = (night) => readdirSync(join(folder, night)).sort();
  const load = (night) => mergeReadings(files(night)
    .map((name) => ({ name, readings: parseReadings(readFileSync(join(folder, night, name), "utf8")) })));
  return { folder, recorder, messages, play, nights, files, load };
}
const times = (readings) => readings.map((reading) => reading.timestamp);

test("audio becomes one reading per second that the existing report reads as it is", (t) => {
  const { folder, recorder, play, nights, files, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 20);
  recorder.end();
  assert.deepEqual(nights(), ["2026-12-05"]);
  const readings = load("2026-12-05");
  // The first two or three seconds settle the filters and reach a whole second.
  assert.equal(readings[0].timestamp, "2026-12-05T22:10:03+00:00");
  assert.equal(readings.at(-1).timestamp, "2026-12-05T22:10:19+00:00");
  assert.deepEqual(readingGaps(readings), []);
  for (const { dba, band63, band125 } of readings) {
    // 0.5, 0.3 and 0.2 of 0.1, as sine levels; A-weighting leaves the 1 kHz part.
    assert.ok(Math.abs(dba - -29.03) < 0.1, String(dba));
    assert.ok(Math.abs(band63 - -33.47) < 0.3, String(band63));
    assert.ok(Math.abs(band125 - -36.99) < 0.3, String(band125));
  }
  const { period } = buildNight(files("2026-12-05").map((name) => join(folder, "2026-12-05", name)));
  assert.equal(period.first, "2026-12-05T22:10:03+00:00");
  assert.deepEqual(messages, []);
});

test("a new file starts each hour, and times after midnight stay in the same night", (t) => {
  const { recorder, play, nights, files, load } = setup(t);
  play("2026-12-05T22:59:55Z", 10);
  play("2026-12-05T23:59:55Z", 10);
  play("2026-12-06T07:59:55Z", 4);
  recorder.end();
  assert.deepEqual(nights(), ["2026-12-05"]);
  assert.deepEqual(files("2026-12-05"), [
    "2026-12-05T22-59-58+0000.csv", "2026-12-05T23-00-00+0000.csv",
    "2026-12-06T00-00-00+0000.csv", "2026-12-06T07-59-58+0000.csv",
  ]);
  assert.equal(readingGaps(load("2026-12-05")).length, 2);
});

test("the repeated hour of an autumn clock change gets its own file, in order", (t) => {
  const { recorder, play, files, load } = setup(t);
  play("2026-10-25T00:59:55Z", 10); // 01:59:55 summer time, then 01:00 again
  recorder.end();
  assert.deepEqual(files("2026-10-24"), ["2026-10-25T01-00-00+0000.csv", "2026-10-25T01-59-58+0100.csv"]);
  const readings = load("2026-10-24");
  assert.deepEqual(readingGaps(readings), []);
  assert.equal(readings[0].timestamp, "2026-10-25T01:59:58+01:00");
});

test("the skipped hour of a spring clock change leaves no gap", (t) => {
  const { recorder, play, load } = setup(t);
  play("2026-03-29T00:59:55Z", 10); // 00:59:55, then 02:00 summer time
  recorder.end();
  const readings = load("2026-03-28");
  assert.deepEqual(readingGaps(readings), []);
  assert.equal(readings.at(-1).timestamp, "2026-03-29T02:00:04+01:00");
});

test("nothing is written outside the nightly hours", (t) => {
  const { recorder, play, nights, load } = setup(t);
  play("2026-12-05T12:00:00Z", 5);
  assert.deepEqual(nights(), []);
  play("2026-12-05T18:59:55Z", 10);
  play("2026-12-06T07:59:55Z", 10);
  recorder.end();
  assert.deepEqual(nights(), ["2026-12-05"]);
  const seen = times(load("2026-12-05"));
  assert.equal(seen[0], "2026-12-05T19:00:00+00:00");
  assert.equal(seen.at(-1), "2026-12-06T07:59:59+00:00");
});

test("equal hours record all day, with a new night starting at that time", (t) => {
  const { recorder, play, nights } = setup(t, { from: "12:00", to: "12:00" });
  play("2026-12-05T11:59:55Z", 10);
  recorder.end();
  assert.deepEqual(nights(), ["2026-12-04", "2026-12-05"]);
});

test("a restart in the same hour keeps the first file and does not overlap it", (t) => {
  const first = setup(t);
  first.play("2026-12-05T22:10:00Z", 10);
  first.recorder.end();
  const [name] = first.files("2026-12-05");
  const path = join(first.folder, "2026-12-05", name);
  const before = readFileSync(path, "utf8");
  const second = setup(t, { folder: first.folder });
  second.play("2026-12-05T22:10:30Z", 10);
  second.recorder.end();
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(second.files("2026-12-05").length, 2);
  assert.equal(readingGaps(second.load("2026-12-05")).length, 1);
});

test("an existing file with the same name is left alone", (t) => {
  const { folder, recorder, play, files } = setup(t);
  mkdirSync(join(folder, "2026-12-05"));
  const path = join(folder, "2026-12-05", "2026-12-05T22-10-03+0000.csv");
  writeFileSync(path, "timestamp,dba,band63,band125\n");
  play("2026-12-05T22:10:00Z", 5);
  recorder.end();
  assert.equal(readFileSync(path, "utf8"), "timestamp,dba,band63,band125\n");
  assert.deepEqual(files("2026-12-05"), ["2026-12-05T22-10-03+0000-2.csv", "2026-12-05T22-10-03+0000.csv"]);
});

test("a clock set back never repeats a time, in the same run or after a restart", (t) => {
  const first = setup(t);
  first.play("2026-12-05T22:10:00Z", 20);
  first.play("2026-12-05T22:10:05Z", 20); // 15 s back
  first.recorder.end();
  const readings = first.load("2026-12-05"); // throws if files overlap
  assert.equal(readings.at(-1).timestamp, "2026-12-05T22:10:24+00:00");
  assert.equal(first.messages.filter((text) => /already recorded/.test(text)).length, 1);
  const second = setup(t, { folder: first.folder });
  second.play("2026-12-05T22:10:10Z", 20);
  second.recorder.end();
  assert.equal(second.load("2026-12-05").at(-1).timestamp, "2026-12-05T22:10:29+00:00");
  assert.equal(second.messages.filter((text) => /already recorded/.test(text)).length, 1);
});

test("a second recorder on the same folder is refused until the first ends", (t) => {
  const { folder, recorder } = setup(t);
  const lock = join(folder, ".recorder-lock");
  // The lock of a live process other than this one: this test's parent.
  writeFileSync(lock, String(process.ppid));
  assert.throws(() => createRecorder({ folder, rate: RATE, ...NIGHT, report() {} }), /already recording/);
  assert.throws(() => recorder.tick(Date.now()), /another recorder/i);
  recorder.end();
  // It is not this recorder's lock to remove.
  assert.equal(readFileSync(lock, "utf8"), String(process.ppid));
});

test("a second recorder in the same process is refused too", (t) => {
  const { folder, recorder } = setup(t);
  assert.throws(() => setup(t, { folder }), /already recording/);
  recorder.end();
  setup(t, { folder }).recorder.end();
});

test("a lock left by a crash does not stop the next recording", (t) => {
  const { folder, recorder } = setup(t);
  recorder.end();
  writeFileSync(join(folder, ".recorder-lock"), "999999999");
  const next = setup(t, { folder });
  next.recorder.end();
  assert.ok(!readdirSync(folder).includes(".recorder-lock"));
});

test("audio that stops leaves a gap, and is reported while it is stopped", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 10);
  recorder.tick(Date.parse("2026-12-05T22:10:11Z"));
  assert.deepEqual(messages, []);
  recorder.tick(Date.parse("2026-12-05T22:10:20Z"));
  recorder.tick(Date.parse("2026-12-05T22:10:25Z"));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /22:10:10.*No audio/);
  play("2026-12-05T22:12:00Z", 10);
  recorder.end();
  const readings = load("2026-12-05");
  assert.deepEqual(readingGaps(readings).map(({ before, after }) => [before, after]),
    [["2026-12-05T22:10:09+00:00", "2026-12-05T22:12:03+00:00"]]);
});

test("audio that went missing within the stream leaves a gap instead of a short second", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 10.5);
  play("2026-12-05T22:10:10.8Z", 10); // 0.3 s lost at 22:10:10.5
  recorder.end();
  const seen = times(load("2026-12-05"));
  assert.ok(seen.includes("2026-12-05T22:10:09+00:00"));
  assert.ok(!seen.includes("2026-12-05T22:10:10+00:00"));
  assert.ok(seen.includes("2026-12-05T22:10:18+00:00"));
  assert.ok(messages.some((text) => /missing/.test(text)));
});

test("audio delivered late but complete leaves no gap", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 10);
  // Held up for 0.6 s, then delivered at once.
  const start = Date.parse("2026-12-05T22:10:10Z");
  for (let piece = 0; piece < 6; piece += 1) recorder.add(sound(RATE / 10), start + 600);
  play("2026-12-05T22:10:10.600Z", 9.4);
  recorder.end();
  const readings = load("2026-12-05");
  assert.deepEqual(readingGaps(readings), []);
  assert.equal(readings.at(-1).timestamp, "2026-12-05T22:10:19+00:00");
  assert.deepEqual(messages, []);
});

test("a sound card whose clock runs a little fast or slow causes no gaps", (t) => {
  for (const speed of [1.002, 0.998]) {
    const { recorder, play, load, messages } = setup(t);
    play("2026-12-05T22:10:00Z", 100, { speed }); // 0.2 s adrift by the end
    recorder.end();
    const readings = load("2026-12-05");
    assert.deepEqual(readingGaps(readings), []);
    assert.equal(readings.at(-1).timestamp, `2026-12-05T22:11:${speed > 1 ? "38" : "39"}+00:00`);
    assert.deepEqual(messages, []);
  }
});

test("audio that does not arrive at the stated rate is refused, not measured wrongly", (t) => {
  // 48 kHz audio read as 44.1 kHz, and the other way round: every level would be wrong.
  for (const speed of [48000 / 44100, 44100 / 48000]) {
    const { recorder, play, nights, messages } = setup(t);
    play("2026-12-05T22:10:00Z", 60, { speed });
    recorder.end();
    assert.deepEqual(nights(), []);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /--rate/);
  }
});

test("silent input is reported once and never written as quiet", (t) => {
  const { recorder, play, load, messages, nights } = setup(t);
  const zeros = (count) => new Float32Array(count);
  play("2026-12-05T22:10:00Z", 10, { make: zeros });
  assert.deepEqual(nights(), []);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /no signal.*permission/i);
  play("2026-12-05T22:10:10Z", 5);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /signal is back/i);
  recorder.end();
  assert.equal(load("2026-12-05")[0].timestamp, "2026-12-05T22:10:10+00:00");
});

test("samples that are not numbers are reported and leave a gap", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 5);
  play("2026-12-05T22:10:05Z", 1, { make: (count) => new Float32Array(count).fill(NaN) });
  play("2026-12-05T22:10:06Z", 9);
  recorder.end();
  const seen = times(load("2026-12-05"));
  assert.ok(!seen.includes("2026-12-05T22:10:05+00:00"));
  assert.ok(seen.includes("2026-12-05T22:10:14+00:00"));
  assert.ok(messages.some((text) => /could not be measured/.test(text)));
});

test("clipped input is kept, reported at the first second, and counted for the file", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 5);
  const clipped = (count) => sound(count, 3).map((value) => Math.max(-1, Math.min(1, value)));
  play("2026-12-05T22:10:05Z", 3, { make: clipped });
  play("2026-12-05T22:10:08Z", 2);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /22:10:05.*full scale/);
  recorder.end();
  assert.equal(messages.length, 2);
  assert.match(messages[1], /^\S+ 3 seconds in 2026-12-05T22-10-03\+0000\.csv.*full scale/);
  assert.deepEqual(readingGaps(load("2026-12-05")), []);
});

test("readings reach the disk within a minute, even when audio has stopped", (t) => {
  let syncs = 0;
  const { folder, recorder, play, files } = setup(t, { sync: () => { syncs += 1; } });
  play("2026-12-05T22:10:00Z", 5);
  // Every reading is in the file at once, so a crash of the recorder loses none.
  const path = join(folder, "2026-12-05", files("2026-12-05")[0]);
  assert.equal(parseReadings(readFileSync(path, "utf8")).length, 2);
  assert.equal(syncs, 0);
  recorder.tick(Date.parse("2026-12-05T22:10:35Z"));
  assert.equal(syncs, 1);
  recorder.tick(Date.parse("2026-12-05T22:12:35Z"));
  assert.equal(syncs, 1); // nothing new to flush
  play("2026-12-05T22:13:00Z", 65);
  assert.ok(syncs >= 2 && syncs <= 4, String(syncs));
  recorder.end();
});

test("only readings are written: no audio, and no file beyond the hourly CSVs", (t) => {
  const { folder, recorder, play, files } = setup(t);
  play("2026-12-05T22:10:00Z", 10);
  recorder.end();
  assert.deepEqual(readdirSync(folder), ["2026-12-05"]);
  const [name] = files("2026-12-05");
  for (const row of readFileSync(join(folder, "2026-12-05", name), "utf8").trim().split("\n").slice(1)) {
    assert.match(row, /^2026-12-05T22:10:\d\d\+00:00(,-?\d+\.\d\d){3}$/);
  }
});

test("hours and sample rate are checked", (t) => {
  const { folder, recorder } = setup(t);
  recorder.end();
  for (const options of [{ from: undefined }, { to: "24:00" }, { from: "7pm" }, { rate: 100 }]) {
    assert.throws(() => createRecorder({ folder, rate: RATE, ...NIGHT, report() {}, ...options }), RangeError);
  }
  // A refused start leaves no lock behind.
  assert.deepEqual(readdirSync(folder), []);
});
