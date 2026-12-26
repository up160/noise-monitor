// Local time matters here: nights, hours and clock changes. Set before any Date is used.
process.env.TZ = "Europe/London";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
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
    return (
      amplitude * (0.5 * Math.sin(1000 * t) + 0.3 * Math.sin(63 * t) + 0.2 * Math.sin(125 * t))
    );
  });
}

function setup(t, options = {}) {
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), "recorder-"));
  if (!options.folder) t.after(() => rmSync(folder, { recursive: true, force: true }));
  const messages = [];
  const recorder = createRecorder({
    folder,
    rate: RATE,
    ...NIGHT,
    report: (text) => messages.push(text),
    ...options,
  });
  /** Give the recorder audio in pieces of 0.1 s, each with the time its first sample was heard. */
  const play = (from, seconds, { make = sound, speed = 1 } = {}) => {
    const start = Date.parse(from);
    for (let piece = 0; piece < seconds * 10; piece += 1) {
      recorder.add(make(RATE / 10), start + (piece * 100) / speed);
    }
  };
  const nights = () =>
    readdirSync(folder)
      .filter((name) => /^\d/.test(name))
      .sort();
  const files = (night) => readdirSync(join(folder, night)).sort();
  const load = (night) =>
    mergeReadings(
      files(night).map((name) => ({
        name,
        readings: parseReadings(readFileSync(join(folder, night, name), "utf8")),
      })),
    );
  return { folder, recorder, messages, play, nights, files, load };
}
const times = (readings) => readings.map((reading) => reading.timestamp);

test("audio becomes one reading per second that the existing report reads as it is", (t) => {
  const { folder, recorder, play, nights, files, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 20);
  recorder.end();
  assert.deepEqual(nights(), ["2026-12-05"]);
  const readings = load("2026-12-05");
  // The filters settle over the first second.
  assert.equal(readings[0].timestamp, "2026-12-05T22:10:01+00:00");
  assert.equal(readings.at(-1).timestamp, "2026-12-05T22:10:19+00:00");
  assert.deepEqual(readingGaps(readings), []);
  for (const { dba, band63, band125 } of readings) {
    // 0.5, 0.3 and 0.2 of 0.1, as sine levels; A-weighting leaves the 1 kHz part.
    assert.ok(Math.abs(dba - -29.03) < 0.1, String(dba));
    assert.ok(Math.abs(band63 - -33.47) < 0.3, String(band63));
    assert.ok(Math.abs(band125 - -36.99) < 0.3, String(band125));
  }
  const { period } = buildNight(
    files("2026-12-05").map((name) => join(folder, "2026-12-05", name)),
  );
  assert.equal(period.first, "2026-12-05T22:10:01+00:00");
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
    "2026-12-05T22-59-56+0000.csv",
    "2026-12-05T23-00-00+0000.csv",
    "2026-12-06T00-00-00+0000.csv",
    "2026-12-06T07-59-56+0000.csv",
  ]);
  assert.equal(readingGaps(load("2026-12-05")).length, 2);
});

test("the repeated hour of an autumn clock change gets its own file, in order", (t) => {
  const { recorder, play, files, load } = setup(t);
  play("2026-10-25T00:59:55Z", 10); // 01:59:55 summer time, then 01:00 again
  recorder.end();
  assert.deepEqual(files("2026-10-24"), [
    "2026-10-25T01-00-00+0000.csv",
    "2026-10-25T01-59-56+0100.csv",
  ]);
  const readings = load("2026-10-24");
  assert.deepEqual(readingGaps(readings), []);
  assert.equal(readings[0].timestamp, "2026-10-25T01:59:56+01:00");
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
  const path = join(folder, "2026-12-05", "2026-12-05T22-10-01+0000.csv");
  writeFileSync(path, "timestamp,dba,band63,band125\n");
  play("2026-12-05T22:10:00Z", 5);
  recorder.end();
  assert.equal(readFileSync(path, "utf8"), "timestamp,dba,band63,band125\n");
  assert.deepEqual(files("2026-12-05"), [
    "2026-12-05T22-10-01+0000-2.csv",
    "2026-12-05T22-10-01+0000.csv",
  ]);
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

/** The files recorders use to claim a folder. */
const claims = (folder) => readdirSync(folder).filter((name) => name.endsWith(".lock"));

test("a second recorder on the same folder is refused, and the first stops if it loses its claim", (t) => {
  const { folder, recorder, play } = setup(t);
  play("2026-12-05T22:10:00Z", 5);
  assert.throws(() => setup(t, { folder }), /already recording/);
  recorder.tick(Date.now());
  // As when this process was frozen so long that another took its claim for a crash.
  rmSync(join(folder, claims(folder)[0]));
  assert.throws(() => recorder.tick(Date.now()), /another recorder/i);
  recorder.end();
  setup(t, { folder }).recorder.end();
  assert.deepEqual(claims(folder), []);
});

test("a recorder that was frozen checks its claim before it writes again", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-05T22:10:00Z") });
  const { folder, recorder, play } = setup(t);
  play("2026-12-05T22:10:00Z", 5);
  rmSync(join(folder, claims(folder)[0])); // taken for a crash by another recorder
  t.mock.timers.tick(90000);
  assert.throws(() => play("2026-12-05T22:11:30Z", 5), /another recorder/i);
  recorder.end();
});

test("a claim left by a crash does not stop the next recording", (t) => {
  const { folder, recorder } = setup(t);
  recorder.end();
  const old = new Date(Date.now() - 120000);
  // A process that is gone, one that has reused the ID but is not refreshing, and this one's own ID.
  for (const pid of [999999999, process.ppid, process.pid]) {
    writeFileSync(join(folder, `.recorder-${pid}-0.lock`), "");
  }
  utimesSync(join(folder, `.recorder-${process.ppid}-0.lock`), old, old);
  const next = setup(t, { folder });
  assert.equal(claims(folder).length, 1);
  next.recorder.end();
  assert.deepEqual(claims(folder), []);
});

test("of several recorders started at the same moment, exactly one records", async (t) => {
  const program = `
    import { createInterface } from "node:readline";
    import { createRecorder } from ${JSON.stringify(new URL("../src/recorder.js", import.meta.url).href)};
    let recorder;
    for await (const line of createInterface({ input: process.stdin })) {
      if (line === "end") { recorder?.end(); recorder = undefined; console.log("ended"); continue; }
      const [folder, at] = line.split("|");
      while (Date.now() < Number(at)) {}
      try {
        recorder = createRecorder({ folder, rate: 48000, from: "12:00", to: "12:00" });
        console.log("recording");
      } catch (error) { console.log(error.message.includes("already recording") ? "refused" : error.message); }
    }`;
  const children = Array.from({ length: 4 }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    t.after(() => child.kill());
    return { child, lines: createInterface({ input: child.stdout })[Symbol.asyncIterator]() };
  });
  const ask = (text) =>
    Promise.all(
      children.map(async ({ child, lines }) => {
        child.stdin.write(`${text}\n`);
        return (await lines.next()).value;
      }),
    );
  await ask("end"); // all are up
  for (let round = 0; round < 10; round += 1) {
    const folder = mkdtempSync(join(tmpdir(), "recorder-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, ".recorder-999999999-0.lock"), ""); // left by a crash
    const results = await ask(`${folder}|${Date.now() + 20}`);
    assert.deepEqual(
      results.sort(),
      ["recording", "refused", "refused", "refused"],
      `round ${round}`,
    );
    await ask("end");
  }
});

test("a full disk leaves only whole rows, and no empty file", (t) => {
  const full = () => {
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  };
  let room = 0;
  const write = (fd, text) => {
    if (room > 0) {
      room -= 1;
      return writeSync(fd, text);
    }
    writeSync(fd, text.slice(0, 20)); // what fits
    return full();
  };
  const first = setup(t, { write });
  assert.throws(() => first.play("2026-12-05T22:10:00Z", 5), /ENOSPC/);
  first.recorder.end();
  assert.deepEqual(first.files("2026-12-05"), []);
  room = 3;
  const second = setup(t, { folder: first.folder, write });
  assert.throws(() => second.play("2026-12-05T22:20:00Z", 8), /ENOSPC/);
  second.recorder.end();
  assert.equal(second.load("2026-12-05").length, 3);
});

test("a log that cannot be written does not stop the recording", (t) => {
  const { folder, recorder, play, load, messages } = setup(t);
  mkdirSync(join(folder, "recorder.log"));
  play("2026-12-05T22:10:00Z", 5, { make: (count) => new Float32Array(count) });
  play("2026-12-05T22:10:05Z", 5);
  recorder.end();
  assert.equal(load("2026-12-05").length, 5);
  assert.ok(messages.some((text) => /recorder\.log could not be written/.test(text)));
});

test("audio that stops leaves a gap, and is reported while it is stopped", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 10);
  recorder.tick(Date.parse("2026-12-05T22:10:11Z"));
  assert.deepEqual(messages, []);
  recorder.tick(Date.parse("2026-12-05T22:10:20Z"));
  recorder.tick(Date.parse("2026-12-05T22:10:25Z"));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /22:10:10.*No audio since/);
  play("2026-12-05T22:12:00Z", 10);
  recorder.end();
  const readings = load("2026-12-05");
  assert.deepEqual(
    readingGaps(readings).map(({ before, after }) => [before, after]),
    [["2026-12-05T22:10:09+00:00", "2026-12-05T22:12:01+00:00"]],
  );
  assert.match(messages[1], /22:12:00.*missing/);
});

test("audio that went missing within the stream leaves a gap instead of a short second", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 10.5);
  play("2026-12-05T22:10:10.8Z", 10); // 0.3 s lost at 22:10:10.5
  recorder.end();
  const seen = times(load("2026-12-05"));
  assert.ok(seen.includes("2026-12-05T22:10:09+00:00"));
  assert.ok(!seen.includes("2026-12-05T22:10:10+00:00"));
  assert.ok(seen.includes("2026-12-05T22:10:12+00:00"));
  assert.ok(messages.some((text) => /22:10:10.*missing/.test(text)));
});

test("losses too small to notice one at a time still leave out every second they add up in", (t) => {
  // Pieces of audio and how much is lost before one in so many, in ms: from 5% to half of the audio.
  for (const [piece, lost, every] of [
    [100, 19, 1],
    [10, 10, 1],
    [10, 1, 1],
    [10, 0.5, 1],
    [512 / 48, 512 / 48, 20],
  ]) {
    const { recorder, play, load, messages } = setup(t);
    play("2026-12-05T22:10:00Z", 5);
    let now = Date.parse("2026-12-05T22:10:05Z");
    for (let n = 0; now < Date.parse("2026-12-05T22:10:35Z"); n += 1) {
      if (n % every === 0) now += lost;
      const samples = sound(Math.round((piece * RATE) / 1000));
      recorder.add(samples, now);
      now += (samples.length * 1000) / RATE;
    }
    recorder.end();
    assert.equal(
      load("2026-12-05").at(-1).timestamp,
      "2026-12-05T22:10:04+00:00",
      `${lost} ms before one in ${every}`,
    );
    assert.equal(messages.filter((text) => /missing/.test(text)).length, 1);
  }
});

test("a second is written with at least 99% of its audio, and left out with less", (t) => {
  for (const [lost, kept] of [
    [4, true],
    [6, false],
  ]) {
    const { recorder, play, load, messages } = setup(t);
    play("2026-12-05T22:10:00Z", 5.3);
    play(new Date(Date.parse("2026-12-05T22:10:05.300Z") + lost).toISOString(), 0.4);
    play(new Date(Date.parse("2026-12-05T22:10:05.700Z") + 2 * lost).toISOString(), 5);
    recorder.end();
    assert.equal(
      times(load("2026-12-05")).includes("2026-12-05T22:10:05+00:00"),
      kept,
      `${2 * lost} ms lost`,
    );
    assert.equal(messages.length, kept ? 0 : 1);
  }
});

test("audio lost across a second's boundary counts against each second for its own part", (t) => {
  // Each loss is [ms into the recording, ms lost]. Seconds 6 and 7 are the ones at stake.
  for (const [losses, missing] of [
    [
      [
        [6999, 9],
        [7500, 5],
      ],
      ["07"],
    ], // 1 ms from second 6, then 8 + 5 from second 7
    [
      [
        [6500, 5],
        [6992, 9],
      ],
      ["06"],
    ], // 5 + 8 from second 6, 1 from second 7
    [
      [
        [6500, 4],
        [6995, 9],
        [7500, 4],
      ],
      [],
    ], // 9 ms from one and 8 from the other: both still have 99%
    [
      [
        [6500, 1],
        [6992, 9],
        [7500, 8],
      ],
      [],
    ], // 9 ms from each
  ]) {
    const { recorder, load, messages } = setup(t);
    const start = Date.parse("2026-12-05T22:10:00Z");
    let at = 0;
    for (const [from, lost] of [...losses, [12000, 0]]) {
      while (at < from) {
        const length = Math.min(100, from - at);
        recorder.add(sound(Math.round((length * RATE) / 1000)), start + at);
        at += length;
      }
      at += lost;
    }
    recorder.end();
    const seen = times(load("2026-12-05")).map((time) => time.slice(17, 19));
    assert.deepEqual(
      ["05", "06", "07"].filter((second) => !seen.includes(second)).slice(0, 1),
      missing,
      JSON.stringify(losses),
    );
    assert.equal(messages.length, missing.length);
  }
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

test("input that stays silent is reported again each night", (t) => {
  const { recorder, play, messages } = setup(t);
  const make = (count) => new Float32Array(count);
  for (const day of ["05", "06", "07"]) {
    play(`2026-12-${day}T22:10:00Z`, 5, { make });
    play(`2026-12-${day}T23:10:00Z`, 5, { make });
  }
  recorder.end();
  assert.deepEqual(
    messages.filter((text) => /no signal/.test(text)).map((text) => text.slice(0, 10)),
    ["2026-12-05", "2026-12-06", "2026-12-07"],
  );
});

test("samples that are not numbers are reported and leave a gap", (t) => {
  const { recorder, play, load, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 5);
  play("2026-12-05T22:10:05Z", 1, { make: (count) => new Float32Array(count).fill(NaN) });
  play("2026-12-05T22:10:06Z", 9);
  recorder.end();
  const seen = times(load("2026-12-05"));
  assert.ok(!seen.includes("2026-12-05T22:10:05+00:00"));
  assert.ok(seen.includes("2026-12-05T22:10:07+00:00"));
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
  assert.match(messages[1], /^\S+ 3 seconds in 2026-12-05T22-10-01\+0000\.csv.*full scale/);
  assert.deepEqual(readingGaps(load("2026-12-05")), []);
});

test("readings reach the disk within a minute, even when audio has stopped", (t) => {
  let syncs = 0;
  const { folder, recorder, play, files } = setup(t, {
    sync: () => {
      syncs += 1;
    },
  });
  play("2026-12-05T22:10:00Z", 5);
  // Every reading is in the file at once, so a crash of the recorder loses none.
  const path = join(folder, "2026-12-05", files("2026-12-05")[0]);
  assert.equal(parseReadings(readFileSync(path, "utf8")).length, 4);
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
  for (const row of readFileSync(join(folder, "2026-12-05", name), "utf8")
    .trim()
    .split("\n")
    .slice(1)) {
    assert.match(row, /^2026-12-05T22:10:\d\d\+00:00(,-?\d+\.\d\d){3}$/);
  }
});

test("each problem is kept in recorder.log beside the recordings", (t) => {
  const { folder, recorder, play, messages } = setup(t);
  play("2026-12-05T22:10:00Z", 5, { make: (count) => new Float32Array(count) });
  play("2026-12-05T22:10:05Z", 5);
  recorder.end();
  assert.equal(messages.length, 2);
  assert.equal(readFileSync(join(folder, "recorder.log"), "utf8"), `${messages.join("\n")}\n`);
});

test("audio without a time is refused", (t) => {
  const { recorder } = setup(t);
  assert.throws(() => recorder.add(sound(100)), /time/);
  recorder.end();
});

test("hours and sample rate are checked", (t) => {
  const { folder, recorder } = setup(t);
  recorder.end();
  for (const options of [{ from: undefined }, { to: "24:00" }, { from: "7pm" }, { rate: 100 }]) {
    assert.throws(
      () => createRecorder({ folder, rate: RATE, ...NIGHT, report() {}, ...options }),
      RangeError,
    );
  }
  // A refused start leaves no lock behind.
  assert.deepEqual(readdirSync(folder), []);
});
