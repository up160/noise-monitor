import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseReadings } from "../src/readings.js";
import { analyseSessions, detectSessions } from "../src/sessions.js";

const quiet = { dba: 35, band63: 43, band125: 40 };
const music = { dba: 55, band63: 64, band125: 61 };
const repeat = (count, level) => Array(count).fill(level);

function readingsAt(start, levels) {
  const epoch = Date.parse(start) / 1000;
  const offset = start.match(/Z$|[+-]\d{2}:\d{2}$/)[0];
  const local = Date.parse(start.replace(/Z$|[+-]\d{2}:\d{2}$/, "Z"));
  return levels.map((level, second) => ({
    timestamp: new Date(local + second * 1000).toISOString().replace(".000Z", offset),
    epochSeconds: epoch + second,
    ...level,
  }));
}

function sequence(levels, options = {}) {
  return detectSessions(readingsAt("2026-10-23T19:00:00Z", levels), options);
}

test("evening fixture detects exactly two sessions, excludes traffic and flags only the late session", () => {
  const readings = parseReadings(
    readFileSync(new URL("fixtures/evening.csv", import.meta.url), "utf8"),
  );
  const original = structuredClone(readings);
  const sessions = detectSessions(readings);
  assert.deepEqual(
    sessions.map(({ start, end, durationSeconds, lateNight }) => ({
      start,
      end,
      durationSeconds,
      lateNight,
    })),
    [
      {
        start: "2026-10-23T20:00:00+00:00",
        end: "2026-10-23T20:30:00+00:00",
        durationSeconds: 1800,
        lateNight: false,
      },
      {
        start: "2026-10-23T22:50:00+00:00",
        end: "2026-10-23T23:30:00+00:00",
        durationSeconds: 2400,
        lateNight: true,
      },
    ],
  );
  for (const session of sessions) {
    assert.ok(Number.isFinite(session.laeq) && session.laeq > 54 && session.laeq < 57);
    assert.ok(
      Number.isFinite(session.lamax) && session.lamax >= session.laeq && session.lamax < 57,
    );
    assert.ok(
      session.end <= "2026-10-23T20:40:00+00:00" || session.start >= "2026-10-23T20:40:08+00:00",
    );
  }
  assert.deepEqual(readings, original);
});

test("music requires the inclusive dBA margin and inclusive margin on either bass band", () => {
  for (const [level, expected] of [
    [{ dba: 41, band63: 51, band125: 40 }, 1],
    [{ dba: 41, band63: 43, band125: 48 }, 1],
    [{ dba: 40.9, band63: 51, band125: 48 }, 0],
    [{ dba: 41, band63: 50.9, band125: 47.9 }, 0],
    [{ dba: 55, band63: 43, band125: 40 }, 0],
    [{ dba: 35, band63: 64, band125: 61 }, 0],
  ]) {
    assert.equal(sequence([quiet, ...repeat(120, level)]).length, expected, JSON.stringify(level));
  }
});

test("119 music seconds do not qualify; 120 do, excluding trailing quiet readings", () => {
  assert.deepEqual(sequence([quiet, ...repeat(119, music)]), []);
  const [session] = sequence([quiet, ...repeat(120, music), ...repeat(40, quiet)]);
  assert.equal(session.start, "2026-10-23T19:00:01Z");
  assert.equal(session.end, "2026-10-23T19:02:01Z");
  assert.equal(session.durationSeconds, 120);
});

test("empty input and music with no background on either side produce no sessions", () => {
  assert.deepEqual(detectSessions([]), []);
  assert.deepEqual(sequence(repeat(1200, music)), []);
});

test("music already playing when recording starts is judged against the background after it", () => {
  assert.deepEqual(sequence([...repeat(1800, music), ...repeat(1800, quiet)]), [
    {
      start: "2026-10-23T19:00:00Z",
      end: "2026-10-23T19:30:00Z",
      durationSeconds: 1800,
      laeq: 55,
      lamax: 55,
      lateNight: false,
      uncertainStart: { from: "recording start", laterStart: null },
    },
  ]);
  // The same minimum length applies in reverse: 119 music seconds do not qualify.
  assert.deepEqual(sequence([...repeat(119, music), ...repeat(600, quiet)]), []);
  assert.equal(sequence([...repeat(120, music), ...repeat(600, quiet)]).length, 1);
});

test("music when recording resumes after a gap longer than the floor window is detected", () => {
  const before = readingsAt("2026-10-23T22:00:00Z", repeat(600, quiet));
  const after = readingsAt("2026-10-23T23:10:00Z", [...repeat(900, music), ...repeat(900, quiet)]);
  assert.deepEqual(
    detectSessions([...before, ...after]).map(({ start, end, lateNight }) => ({
      start,
      end,
      lateNight,
    })),
    [{ start: "2026-10-23T23:10:00Z", end: "2026-10-23T23:25:00Z", lateNight: true }],
  );
});

test("sessions at both ends of a recording come back in time order", () => {
  const sessions = sequence([...repeat(600, music), ...repeat(1200, quiet), ...repeat(600, music)]);
  assert.deepEqual(
    sessions.map(({ start, end }) => [start, end]),
    [
      ["2026-10-23T19:00:00Z", "2026-10-23T19:10:00Z"],
      ["2026-10-23T19:30:00Z", "2026-10-23T19:40:00Z"],
    ],
  );
});

test("a reverse run touching a forward session never changes or duplicates it", () => {
  const levels = [...repeat(600, quiet), ...repeat(600, music), ...repeat(600, quiet)];
  assert.deepEqual(
    sequence(levels).map(({ start, end }) => [start, end]),
    [["2026-10-23T19:10:00Z", "2026-10-23T19:20:00Z"]],
  );
});

test("the held floor keeps a twenty-minute session open after its original background expires", () => {
  const [session] = sequence([quiet, ...repeat(1200, music)]);
  assert.equal(session.durationSeconds, 1200);
  assert.equal(session.laeq, 55);
  assert.equal(session.lamax, 55);
});

test("the held floor ignores louder bridged non-music after the original background expires", () => {
  const bridge = { dba: 50, band63: 43, band125: 40 };
  const levels = [quiet];
  for (let i = 0; i < 10; i += 1) {
    levels.push(...repeat(120, music), ...repeat(10, bridge));
  }
  levels.push(...repeat(120, music));
  const sessions = sequence(levels);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].start, "2026-10-23T19:00:01Z");
  assert.equal(sessions[0].end, "2026-10-23T19:23:41Z");
  assert.equal(sessions[0].durationSeconds, 1420);
});

test("floor percentile is nearest-rank per band, excluding the current reading", () => {
  const background = Array.from({ length: 10 }, (_, i) => ({
    dba: 30 + i,
    band63: 40 + i,
    band125: 50 + i,
  }));
  const level = { dba: 37, band63: 49, band125: 0 };
  assert.equal(sequence([...background, level], { minMusicSeconds: 1 }).length, 1);
  assert.equal(
    sequence([...background, level], { minMusicSeconds: 1, floorPercentile: 20 }).length,
    1,
  );
  assert.equal(
    sequence([...background, level], { minMusicSeconds: 1, floorPercentile: 30 }).length,
    0,
  );
});

test("floor window includes its left boundary and evicts older values in all bands", () => {
  const readings = [
    ...readingsAt("2026-10-23T19:00:00Z", [quiet]),
    ...readingsAt("2026-10-23T19:10:00Z", [music]),
  ];
  assert.equal(detectSessions(readings, { minMusicSeconds: 1 }).length, 1);
  readings[1] = readingsAt("2026-10-23T19:10:01Z", [music])[0];
  assert.deepEqual(detectSessions(readings, { minMusicSeconds: 1 }), []);
  const background = [
    quiet,
    ...repeat(9, { dba: 40, band63: 50, band125: 50 }),
    { dba: 46, band63: 58, band125: 0 },
  ];
  assert.equal(sequence(background, { minMusicSeconds: 1, floorWindowSeconds: 9 }).length, 1);
});

for (const missing of [false, true]) {
  for (const gap of [30, 31]) {
    test(`${gap} ${missing ? "missing" : "quiet"} seconds ${gap === 30 ? "are bridged" : "split candidates"}`, () => {
      let readings = readingsAt("2026-10-23T19:00:00Z", [
        quiet,
        ...repeat(120, music),
        ...repeat(gap, quiet),
        ...repeat(120, music),
      ]);
      if (missing) readings = readings.filter((_, index) => index <= 120 || index > 120 + gap);
      const sessions = detectSessions(readings);
      assert.equal(sessions.length, gap === 30 ? 1 : 2);
      assert.deepEqual(
        sessions.map((session) => session.durationSeconds),
        gap === 30 ? [270] : [120, 120],
      );
    });
  }
}

test("61 missing seconds split but exactly 60 do not, independently of a 300-second bridge", () => {
  for (const gap of [60, 61]) {
    const readings = readingsAt("2026-10-23T19:00:00Z", [
      quiet,
      ...repeat(120, music),
      ...repeat(gap, quiet),
      ...repeat(120, music),
    ]).filter((_, index) => index <= 120 || index > 120 + gap);
    const sessions = detectSessions(readings, { maxBridgeSeconds: 300 });
    assert.equal(sessions.length, gap === 60 ? 1 : 2);
    assert.deepEqual(
      sessions.map((session) => session.durationSeconds),
      gap === 60 ? [300] : [120, 120],
    );
  }
});

test("LAeq includes bridged quiet readings, uses energy rather than arithmetic averaging and rounds", () => {
  const loud = { ...music, dba: 55.26 };
  const [session] = sequence([
    quiet,
    ...repeat(120, loud),
    ...repeat(30, quiet),
    ...repeat(120, loud),
  ]);
  const expected =
    Math.round(10 * Math.log10((240 * 10 ** (55.26 / 10) + 30 * 10 ** (35 / 10)) / 270) * 10) / 10;
  assert.equal(session.laeq, expected);
  assert.equal(session.lamax, 55.3);
  const [large] = sequence([
    { dba: 3900, band63: 0, band125: 0 },
    ...repeat(120, { dba: 4000, band63: 20, band125: 20 }),
  ]);
  assert.equal(large.laeq, 4000);
  assert.equal(large.lamax, 4000);
});

for (const offset of ["Z", "+05:30", "-03:20"]) {
  for (const [start, count, lateNight] of [
    ["2026-10-23T22:59:59", 1, false],
    ["2026-10-23T22:59:59", 2, true],
    ["2026-10-24T07:00:00", 1, false],
    ["2026-10-24T06:59:59", 1, true],
    ["2026-10-24T00:30:00", 1, true],
  ]) {
    test(`late-night boundary at ${start}${offset}, ${count} second(s) preserves offset`, () => {
      const baseline = readingsAt(`${start}${offset}`, [quiet])[0];
      baseline.epochSeconds -= 1;
      const [session] = detectSessions(
        [baseline, ...readingsAt(`${start}${offset}`, repeat(count, music))],
        { minMusicSeconds: 1 },
      );
      assert.equal(session.start, `${start}${offset}`);
      assert.ok(session.end.endsWith(offset));
      assert.equal(Date.parse(session.end) - Date.parse(session.start), count * 1000);
      assert.equal(session.lateNight, lateNight);
    });
  }
}

test("custom daytime late-night hours use exclusive ends and handle multi-day sessions", () => {
  const options = { minMusicSeconds: 1, lateNightStartHour: 12, lateNightEndHour: 14 };
  for (const [start, levels, expected] of [
    ["2026-10-23T11:59:58Z", [quiet, music], false],
    ["2026-10-23T11:59:59Z", [quiet, music], true],
    ["2026-10-23T13:59:59Z", [quiet, music], false],
    ["2026-10-23T11:59:58Z", [quiet, ...repeat(2 * 86400, music)], true],
  ]) {
    assert.equal(detectSessions(readingsAt(start, levels), options)[0].lateNight, expected);
  }
});

test("results are independent of the process time zone", () => {
  const readings = readingsAt("2026-10-23T22:59:59+05:30", [quiet, ...repeat(120, music)]);
  const script = `import { detectSessions } from ${JSON.stringify(new URL("../src/sessions.js", import.meta.url).href)};
    console.log(JSON.stringify(detectSessions(${JSON.stringify(readings)})));`;
  for (const TZ of ["Pacific/Honolulu", "Asia/Tokyo"]) {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TZ },
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(output), detectSessions(readings));
  }
});

test("undefined options use defaults and non-object options throw RangeError", () => {
  assert.deepEqual(detectSessions([], undefined), []);
  for (const options of [null, false, 0, "", Symbol("options"), 1n, () => {}]) {
    assert.throws(() => detectSessions([], options), {
      name: "RangeError",
      message: "options must be an object",
    });
  }
});

test("unknown options throw RangeError naming every unknown key", () => {
  for (const options of [
    { maxBridgeSecond: -5 },
    { maxBridgeSecond: -5, floorWindowSecond: 600 },
    { toString: 1 },
  ]) {
    assert.throws(
      () => detectSessions([], options),
      (error) => {
        assert.ok(error instanceof RangeError);
        for (const name of Object.keys(options)) assert.ok(error.message.includes(name));
        return true;
      },
    );
  }
});

test("all invalid options throw RangeError naming the option", () => {
  const cases = {
    floorWindowSeconds: [0, -1, 1.5, NaN, Infinity, "600", Number.MAX_SAFE_INTEGER + 1],
    minMusicSeconds: [0, -1, 1.5, NaN, Infinity, "120", Number.MAX_SAFE_INTEGER + 1],
    maxBridgeSeconds: [-1, 1.5, NaN, Infinity, "30", Number.MAX_SAFE_INTEGER + 1],
    maxReadingGapSeconds: [-1, 1.5, NaN, Infinity, "60", Number.MAX_SAFE_INTEGER + 1],
    floorPercentile: [0, -1, 100.1, NaN, Infinity, "10"],
    dbaMarginDb: [NaN, Infinity, -Infinity, "6"],
    bandMarginDb: [NaN, Infinity, -Infinity, "8"],
    lateNightStartHour: [-1, 24, 1.5, NaN, Infinity, "23", 7],
    lateNightEndHour: [-1, 24, 1.5, NaN, Infinity, "7", 23],
  };
  for (const [name, values] of Object.entries(cases)) {
    for (const value of values) {
      assert.throws(
        () => detectSessions([], { [name]: value }),
        (error) => {
          assert.ok(error instanceof RangeError);
          assert.ok(error.message.includes(name));
          return true;
        },
      );
    }
  }
  assert.deepEqual(
    detectSessions([], {
      floorPercentile: 100,
      dbaMarginDb: -1,
      bandMarginDb: -1,
      maxBridgeSeconds: 0,
      maxReadingGapSeconds: 0,
      lateNightStartHour: 0,
      lateNightEndHour: 23,
    }),
    [],
  );
});

// Synthetic nights whose true music times are known from how they are built (#65, #66).
const loud = { dba: 65, band63: 74, band125: 71 };
const soft = { dba: 45, band63: 53, band125: 50 };
const speech = { dba: 50, band63: 45, band125: 42 };

/**
 * Build readings from [seconds, level] parts, where a null level is time not recorded. With
 * `jitter`, every second moves by up to that many dB, repeatably.
 */
function night(start, parts, jitter = 0) {
  let epoch = Date.parse(start) / 1000;
  let seed = 1;
  const readings = [];
  for (const [seconds, level] of parts) {
    for (let i = 0; i < seconds; i += 1, epoch += 1) {
      seed = (seed * 48271) % 2147483647;
      const shift = jitter * ((2 * seed) / 2147483647 - 1);
      if (level) {
        readings.push({
          timestamp: new Date(epoch * 1000).toISOString().replace(".000Z", "+00:00"),
          epochSeconds: epoch,
          dba: level.dba + shift,
          band63: level.band63 + shift,
          band125: level.band125 + shift,
        });
      }
    }
  }
  return readings;
}

const clock = (sessions) =>
  sessions.map(({ start, end }) => `${start.slice(11, 19)}-${end.slice(11, 19)}`);
const lateCount = (sessions) => sessions.filter(({ lateNight }) => lateNight).length;
const minutes = (count) => count * 60;

test("#65 music after a one-minute gap is still music, and counts after 23:00", () => {
  const sessions = detectSessions(
    night("2026-12-01T20:30:00Z", [
      [minutes(30), quiet],
      [minutes(60), music],
      [60, null],
      [minutes(89), music],
    ]),
  );
  assert.deepEqual(clock(sessions), ["21:00:00-22:00:00", "22:01:00-23:30:00"]);
  assert.equal(lateCount(sessions), 1);
});

test("#65 two gaps in one evening of music give three sessions covering all of it", () => {
  const sessions = detectSessions(
    night("2026-12-01T20:30:00Z", [
      [minutes(30), quiet],
      [minutes(60), music],
      [60, null],
      [minutes(120), music],
      [60, null],
      [minutes(60), music],
      [minutes(60), quiet],
    ]),
  );
  assert.deepEqual(clock(sessions), [
    "21:00:00-22:00:00",
    "22:01:00-00:01:00",
    "00:02:00-01:02:00",
  ]);
  assert.equal(
    sessions.reduce((sum, { durationSeconds }) => sum + durationSeconds, 0),
    minutes(240),
  );
  assert.equal(lateCount(sessions), 2);
});

test("#65 a 40-second pause with speech over it does not hide the music that follows", () => {
  const sessions = detectSessions(
    night("2026-12-01T20:30:00Z", [
      [minutes(30), quiet],
      [minutes(60), music],
      [40, speech],
      [minutes(60), music],
    ]),
  );
  assert.deepEqual(clock(sessions), ["21:00:00-22:00:00", "22:00:40-23:00:40"]);
});

test("#65 the background is kept across a gap as long as the floor window, but no longer", () => {
  for (const [gap, expected] of [
    [600, ["21:00:00-22:00:00", "22:10:00-23:10:00"]],
    [601, ["21:00:00-22:00:00"]],
  ]) {
    const sessions = detectSessions(
      night("2026-12-01T20:30:00Z", [
        [minutes(30), quiet],
        [minutes(60), music],
        [gap, null],
        [minutes(60), music],
      ]),
    );
    assert.deepEqual(clock(sessions), expected, `${gap} s gap`);
  }
});

test("the evening and clock-change fixtures keep exactly their sessions and levels", () => {
  for (const [name, expected] of Object.entries({
    evening: [
      ["2026-10-23T20:00:00+00:00", "2026-10-23T20:30:00+00:00", 1800, 55, 56.2, false],
      ["2026-10-23T22:50:00+00:00", "2026-10-23T23:30:00+00:00", 2400, 55, 56.1, true],
    ],
    "autumn-back": [
      ["2026-10-25T01:30:00+01:00", "2026-10-25T01:30:00+00:00", 3600, 55.1, 56.2, true],
    ],
    "spring-forward": [
      ["2026-03-29T00:40:00+00:00", "2026-03-29T02:20:00+01:00", 2400, 55.1, 56.2, true],
    ],
  })) {
    const sessions = detectSessions(
      parseReadings(readFileSync(new URL(`fixtures/${name}.csv`, import.meta.url), "utf8")),
    );
    assert.deepEqual(
      sessions.map(({ start, end, durationSeconds, laeq, lamax, lateNight }) => [
        start,
        end,
        durationSeconds,
        laeq,
        lamax,
        lateNight,
      ]),
      expected,
      name,
    );
  }
});

test("#66 music playing from the start that gets louder is one whole session", () => {
  const [session, ...rest] = detectSessions(
    night("2026-12-01T20:00:00Z", [
      [minutes(120), music],
      [minutes(5), loud],
      [minutes(60), music],
      [minutes(60), quiet],
    ]),
  );
  assert.deepEqual(rest, []);
  assert.deepEqual(clock([session]), ["20:00:00-23:05:00"]);
  assert.equal(session.durationSeconds, minutes(185));
  assert.equal(session.lamax, 65);
  assert.equal(session.lateNight, true);
});

test("#66 the same holds where recording resumes after a gap longer than the floor window", () => {
  const sessions = detectSessions(
    night("2026-12-01T19:00:00Z", [
      [minutes(30), quiet],
      [minutes(30), null],
      [minutes(120), music],
      [minutes(5), loud],
      [minutes(60), music],
      [minutes(60), quiet],
    ]),
  );
  assert.deepEqual(clock(sessions), ["20:00:00-23:05:00"]);
});

test("#66 a session with quiet before it is unchanged, even when the quiet after it is quieter", () => {
  // Against the quieter background afterwards the soft lead-in would count as music too.
  const leadIn = { dba: 37, band63: 48, band125: 45 };
  const quieter = { dba: 30, band63: 38, band125: 35 };
  for (const opening of [
    [[minutes(20), quiet]],
    // Also when the recording opened with music shortly before that quiet.
    [
      [minutes(10), music],
      [minutes(10), quiet],
    ],
  ]) {
    const sessions = detectSessions(
      night("2026-12-01T20:00:00Z", [
        ...opening,
        [minutes(10), leadIn],
        [minutes(60), music],
        [minutes(60), quieter],
      ]),
    );
    assert.equal(clock(sessions).at(-1), "20:30:00-21:30:00");
  }
});

test("known music is reported in full whatever its level, breaks and place in the recording", () => {
  const second = {
    steady: [[minutes(40), music]],
    louder: [[minutes(40), loud]],
    quieter: [[minutes(40), soft]],
    "loud middle": [
      [minutes(20), music],
      [minutes(5), loud],
      [minutes(15), music],
    ],
  };
  const wrong = [];
  let checked = 0;
  for (const jitter of [0, 2]) {
    for (const [before, after] of [
      [true, true],
      [true, false],
      [false, true],
    ]) {
      for (const [shape, parts] of Object.entries(second)) {
        for (const [filler, level] of [
          ["missing", null],
          ["quiet", quiet],
          ["speech", speech],
        ]) {
          for (const gap of [5, 30, 31, 40, 60, 300, 600]) {
            const lead = before ? minutes(30) : 0;
            const start = Date.parse("2026-12-01T21:30:00Z") / 1000 + lead;
            // The truth, from the construction: breaks of up to 30 s are bridged, longer ones split.
            const truth =
              gap <= 30
                ? [[0, minutes(100) + gap]]
                : [
                    [0, minutes(60)],
                    [minutes(60) + gap, minutes(100) + gap],
                  ];
            const sessions = detectSessions(
              night(
                "2026-12-01T21:30:00Z",
                [
                  [lead, quiet],
                  [minutes(60), music],
                  [gap, level],
                  ...parts,
                  [after ? minutes(30) : 0, quiet],
                ],
                jitter,
              ),
            );
            const found = sessions.map((s) => [
              Date.parse(s.start) / 1000 - start,
              Date.parse(s.end) / 1000 - start,
            ]);
            checked += 1;
            // Jitter can put the first or last seconds of music either side of a margin.
            const matches =
              found.length === truth.length &&
              found.flat().every((edge, i) => Math.abs(edge - truth.flat()[i]) <= jitter);
            if (!matches) {
              wrong.push(
                `${before ? "quiet" : "none"} before, ${after ? "quiet" : "none"} after, ${shape}, ` +
                  `${gap} s ${filler}, jitter ${jitter}: ${JSON.stringify(found)}, not ${JSON.stringify(truth)}`,
              );
            }
          }
        }
      }
    }
  }
  assert.equal(checked, 504);
  assert.deepEqual(wrong, []);
});

test("music through the autumn clock change survives a gap in the repeated hour", () => {
  // 00:30 to 03:00 UTC on 25 October 2026: the UK clock goes from 02:00+01:00 back to 01:00+00:00.
  const readings = night("2026-10-25T00:00:00Z", [
    [minutes(30), quiet],
    [minutes(45), music],
    [60, null],
    [minutes(104), music],
  ]).map((reading) =>
    reading.epochSeconds >= Date.parse("2026-10-25T01:00:00Z") / 1000
      ? reading
      : {
          ...reading,
          timestamp: new Date((reading.epochSeconds + 3600) * 1000)
            .toISOString()
            .replace(".000Z", "+01:00"),
        },
  );
  const sessions = detectSessions(readings);
  assert.deepEqual(
    sessions.map(({ start, end, durationSeconds, lateNight }) => [
      start,
      end,
      durationSeconds,
      lateNight,
    ]),
    [
      ["2026-10-25T01:30:00+01:00", "2026-10-25T01:15:00+00:00", minutes(45), true],
      ["2026-10-25T01:16:00+00:00", "2026-10-25T03:00:00+00:00", minutes(104), true],
    ],
  );
});

test("nights without music report none, whatever their gaps, traffic and drift", () => {
  const traffic = { dba: 60, band63: 66, band125: 63 };
  const passing = Array.from({ length: 30 }, () => [
    [minutes(4), quiet],
    [20, traffic],
  ]).flat();
  // The background rises 12 dB over three hours, with a vehicle every ten minutes or so.
  const drifting = Array.from({ length: 18 }, (_, i) => {
    const rise = (i * 12) / 17;
    return [
      [minutes(10), { dba: 35 + rise, band63: 43 + rise, band125: 40 + rise }],
      [20, { dba: 60 + rise, band63: 68 + rise, band125: 65 + rise }],
    ];
  }).flat();
  for (const jitter of [0, 2]) {
    for (const [name, parts] of Object.entries({
      quiet: [[minutes(180), quiet]],
      "quiet with gaps": [31, 60, 600, 601]
        .flatMap((gap) => [
          [minutes(30), quiet],
          [gap, null],
        ])
        .concat([[60, quiet]]),
      "loud without bass": [
        [minutes(30), quiet],
        [minutes(60), speech],
        [60, null],
        [minutes(60), speech],
        [minutes(30), quiet],
      ],
      "passing traffic": passing,
      "drifting background": drifting,
    })) {
      assert.deepEqual(
        detectSessions(night("2026-12-01T21:00:00Z", parts, jitter)),
        [],
        `${name}, jitter ${jitter}`,
      );
    }
  }
});

test("#66 a break under a minute after a short opening still counts as quiet before a session", () => {
  const leadIn = { dba: 37, band63: 48, band125: 45 };
  const quieter = { dba: 30, band63: 38, band125: 35 };
  assert.deepEqual(
    clock(
      detectSessions(
        night("2026-12-01T20:00:00Z", [
          [minutes(3), music],
          [40, quiet],
          [minutes(10), leadIn],
          [minutes(60), music],
          [minutes(60), quieter],
        ]),
      ),
    ),
    ["20:00:00-20:03:00", "20:13:40-21:13:40"],
  );
});

const uncertain = (parts) =>
  detectSessions(night("2026-12-01T20:00:00Z", parts)).map(({ start, uncertainStart }) => [
    start.slice(11, 19),
    uncertainStart && [uncertainStart.from, uncertainStart.laterStart?.slice(11, 19) ?? null],
  ]);

test("a session whose start rests only on the quiet after it says so, with the stricter start", () => {
  const louder = [
    [minutes(60), music],
    [minutes(5), loud],
    [minutes(30), music],
  ];
  // Raised from the first reading: the stricter rule counts only from the louder part.
  assert.deepEqual(uncertain([...louder, [minutes(30), quiet]]), [
    ["20:00:00", ["recording start", "21:00:00"]],
  ]);
  // Nothing louder inside it: the stricter rule would not count it at all.
  assert.deepEqual(
    uncertain([
      [minutes(60), music],
      [minutes(30), quiet],
    ]),
    [["20:00:00", ["recording start", null]]],
  );
  // Raised when recording resumes after a gap longer than the floor window.
  assert.deepEqual(
    uncertain([[minutes(30), quiet], [minutes(30), null], ...louder, [minutes(30), quiet]]),
    [["21:00:00", ["gap", "22:00:00"]]],
  );
  // Carrying on from such a stretch after a break too short to show the background.
  assert.deepEqual(uncertain([[minutes(30), music], [60, null], ...louder, [minutes(30), quiet]]), [
    ["20:00:00", ["recording start", null]],
    ["20:31:00", ["short break", "21:31:00"]],
  ]);
});

test("a session with quiet before it has no uncertain start", () => {
  for (const parts of [
    [
      [minutes(30), quiet],
      [minutes(60), music],
      [minutes(30), quiet],
    ],
    [
      [minutes(30), quiet],
      [minutes(60), music],
      [60, null],
      [minutes(60), loud],
    ],
  ]) {
    assert.ok(
      detectSessions(night("2026-12-01T20:00:00Z", parts)).every(
        (s) => !Object.hasOwn(s, "uncertainStart"),
      ),
    );
  }
});

test("raised levels after a long gap with no quiet of their own are listed, not counted", () => {
  const unresolved = (parts, jitter) => {
    const result = analyseSessions(night("2026-12-01T20:00:00Z", parts, jitter));
    return result.unresolved.map(({ start, end, toEnd, partlyCounted }) => [
      start.slice(11, 19),
      end.slice(11, 19),
      toEnd,
      ...(partlyCounted ? ["partly counted"] : []),
    ]);
  };
  for (const jitter of [0, 2]) {
    const opening = [
      [minutes(30), quiet],
      [minutes(60), music],
      [minutes(20), null],
    ];
    assert.deepEqual(unresolved([...opening, [minutes(60), music]], jitter), [
      ["21:50:00", "22:50:00", true],
    ]);
    assert.deepEqual(
      unresolved(
        [
          [minutes(30), quiet],
          [minutes(20), null],
          [minutes(60), music],
        ],
        jitter,
      ),
      [["20:50:00", "21:50:00", true]],
    );
    // Up to a second long gap rather than to the end.
    assert.deepEqual(
      unresolved(
        [...opening, [minutes(60), music], [minutes(20), null], [minutes(30), quiet]],
        jitter,
      ),
      [["21:50:00", "22:50:00", false]],
    );
    // Every such stretch is listed, not only the first.
    assert.deepEqual(
      unresolved(
        [
          [minutes(30), quiet],
          [minutes(20), null],
          [minutes(30), music],
          [minutes(20), null],
          [minutes(30), music],
        ],
        jitter,
      ),
      [
        ["20:50:00", "21:20:00", false],
        ["21:40:00", "22:10:00", true],
      ],
    );
    // A louder part is counted, but not the rest of the stretch.
    assert.deepEqual(
      unresolved(
        [...opening, [minutes(30), music], [minutes(5), loud], [minutes(30), music]],
        jitter,
      ),
      [["21:50:00", "22:55:00", true, "partly counted"]],
    );
    // Not worth a note when all but a few seconds were counted.
    assert.deepEqual(unresolved([...opening, [20, soft], [minutes(60), music]], jitter), []);
    // Music that was counted is never listed, however small a share of the stretch the quiet is.
    for (const counted of [
      [
        [minutes(5), quiet],
        [minutes(60), music],
      ],
      [
        [20, quiet],
        [minutes(60), music],
      ],
      [
        [minutes(5), music],
        [50, quiet],
        [minutes(60), music],
      ],
      [
        [minutes(60), music],
        [minutes(5), quiet],
      ],
      [
        [minutes(60), music],
        [20, quiet],
      ],
    ]) {
      const parts = [[minutes(30), quiet], [minutes(20), null], ...counted];
      assert.deepEqual(unresolved(parts, jitter), []);
      assert.ok(
        detectSessions(night("2026-12-01T20:00:00Z", parts, jitter)).some(
          (s) => s.durationSeconds >= minutes(60) - 5,
        ),
      );
    }
    // Quiet afterwards settles it, a quiet stretch is not raised, and a short gap keeps the background.
    assert.deepEqual(
      unresolved([...opening, [minutes(60), music], [minutes(30), quiet]], jitter),
      [],
    );
    assert.deepEqual(unresolved([...opening, [minutes(60), quiet]], jitter), []);
    assert.deepEqual(
      unresolved(
        [
          [minutes(30), quiet],
          [minutes(60), music],
          [600, null],
          [minutes(60), music],
        ],
        jitter,
      ),
      [],
    );
  }
});

const nearbySpeech = { dba: 60, band63: 48, band125: 46 };
const example = [
  [minutes(120), music],
  [minutes(5), loud],
  [minutes(60), music],
  [minutes(60), quiet],
];

test("#66 up to half a minute of other sound before the music does not cut it down", () => {
  for (const jitter of [0, 2]) {
    // With jitter, some of the other sound can have enough bass to join the session.
    const whole = ({ durationSeconds: found }, lead) =>
      found >= minutes(185) - 3 && found <= minutes(185) + (jitter && lead) + 3;
    for (const lead of [1, 5, 30]) {
      const [session, ...rest] = detectSessions(
        night("2026-12-01T20:00:00Z", [[lead, nearbySpeech], ...example], jitter),
      );
      assert.deepEqual(rest, []);
      assert.ok(whole(session, lead), `${lead} s, jitter ${jitter}: ${session.durationSeconds}`);
      assert.equal(session.lateNight, true);
      assert.equal(session.uncertainStart.from, "recording start");
    }
    const [resumed] = detectSessions(
      night(
        "2026-12-01T19:00:00Z",
        [[minutes(30), quiet], [minutes(20), null], [5, nearbySpeech], ...example],
        jitter,
      ),
    );
    assert.ok(whole(resumed, 5), `resumed, jitter ${jitter}: ${resumed.durationSeconds}`);
    assert.equal(resumed.uncertainStart.from, "gap");
  }
});

test("after longer other sound the louder part is kept, with the times the music may have run", () => {
  const [session, ...rest] = detectSessions(
    night("2026-12-01T20:00:00Z", [[minutes(5), nearbySpeech], ...example]),
  );
  assert.deepEqual(rest, []);
  assert.deepEqual(clock([session]), ["22:05:00-22:10:00"]);
  assert.deepEqual(clock([session.mayRun]), ["20:05:00-23:10:00"]);
  // Never where there was quiet before the session.
  const sure = detectSessions(night("2026-12-01T20:00:00Z", [[minutes(5), quiet], ...example]));
  assert.ok(sure.every((s) => !Object.hasOwn(s, "mayRun") && !Object.hasOwn(s, "uncertainStart")));
});

test("#66 a few seconds of quiet before a soft lead-in still count as quiet before the session", () => {
  const leadIn = { dba: 37, band63: 48, band125: 45 };
  const quieter = { dba: 30, band63: 38, band125: 35 };
  assert.deepEqual(
    clock(
      detectSessions(
        night("2026-12-01T20:00:00Z", [
          [20, quiet],
          [minutes(10), leadIn],
          [minutes(60), music],
          [minutes(60), quieter],
        ]),
      ),
    ),
    ["20:10:20-21:10:20"],
  );
});
