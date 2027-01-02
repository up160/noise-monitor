import assert from "node:assert/strict";
import test from "node:test";
import { createArrivalClock } from "../src/arrival-clock.js";

const RATE = 48000;
const START = Date.parse("2026-12-05T22:10:00Z");

/** Pieces of 0.1 s of numbered samples, arriving when told; collects what is passed on. */
function setup() {
  const passed = [];
  const messages = [];
  const clock = createArrivalClock({
    rate: RATE, deliver: (samples, start) => passed.push({ first: samples[0], length: samples.length, start }),
    report: (text) => messages.push(text),
  });
  let sent = 0;
  const piece = (now) => {
    clock.add(new Float32Array(RATE / 10).fill(sent), now);
    sent += 1;
  };
  /** Live audio from `from` seconds after the start, each piece `late` ms after its last sample. */
  const play = (from, seconds, { late = 0, speed = 1 } = {}) => {
    for (let n = 1; n <= Math.round(seconds * 10); n += 1) piece(START + from * 1000 + (n * 100) / speed + late);
  };
  return { passed, messages, piece, play };
}
/** The breaks in the audio passed on, in ms, where the times do not follow on. */
const breaks = (passed) => passed.slice(1)
  .map((item, n) => Math.round(item.start - passed[n].start - (passed[n].length * 1000) / RATE))
  .filter((ms) => Math.abs(ms) > 20);

test("steady audio is passed on whole, with the time each piece was heard", () => {
  const { passed, messages, play } = setup();
  play(0, 5);
  assert.deepEqual(passed.map(({ first }) => first), Array.from({ length: 50 }, (_, n) => n));
  passed.forEach(({ start }, n) => assert.ok(Math.abs(start - START - n * 100) < 1, String(n)));
  assert.deepEqual(messages, []);
});

test("audio held up for a moment keeps its true times and leaves no break", () => {
  const { passed, piece, play } = setup();
  play(0, 5);
  for (let n = 0; n < 8; n += 1) piece(START + 5800);
  play(5.8, 4);
  assert.equal(passed.length, 98);
  assert.deepEqual(breaks(passed), []);
});

test("audio lost from the stream leaves a break, and none is passed on with a wrong time", () => {
  const { passed, play } = setup();
  play(0, 5);
  play(5.3, 6); // 0.3 s lost
  const found = breaks(passed);
  assert.equal(found.length, 1);
  assert.ok(found[0] >= 300);
  for (const { first, start } of passed) {
    const heard = START + first * 100 + (first >= 50 ? 300 : 0);
    assert.ok(Math.abs(start - heard) <= 20, `piece ${first} is ${start - heard} ms out`);
  }
});

test("audio that stops and starts again leaves a break as long as the stop", () => {
  const { passed, play } = setup();
  play(0, 5);
  play(65, 5);
  assert.deepEqual(breaks(passed), [60000]);
});

test("a clock set back or forward starts afresh at the new time", () => {
  for (const jump of [-10, 10]) {
    const { passed, play } = setup();
    play(0, 5);
    play(5 + jump, 5);
    assert.deepEqual(breaks(passed), [jump * 1000]);
  }
});

test("a sound card that runs a little fast or slow is followed without a break", () => {
  for (const speed of [1.002, 0.998]) {
    const { passed, play } = setup();
    play(0, 200, { speed }); // 0.4 s adrift by the end
    assert.equal(passed.length, 2000);
    assert.deepEqual(breaks(passed), []);
    assert.ok(Math.abs(passed.at(-1).start - START - 199900 / speed) < 20);
  }
});

test("audio at another rate than stated is never passed on, and is reported once", () => {
  for (const speed of [48000 / 44100, 44100 / 48000]) {
    const { passed, messages, play } = setup();
    play(0, 60, { speed });
    assert.equal(passed.length, 0);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /--rate/);
  }
});

test("audio at another rate is never passed on, whatever the size and timing of its pieces", () => {
  // Pieces of 20 to 340 ms, each arriving up to 30 ms late, for ten minutes at a time.
  let seed = 1;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (const [real, stated] of [[48000, 44100], [44100, 48000], [96000, 88200], [88200, 96000], [96000, 48000]]) {
    for (const size of [0.02, 0.1, 0.34]) {
      let passed = 0;
      const clock = createArrivalClock({ rate: stated, deliver: () => { passed += 1; }, report() {} });
      const samples = new Float32Array(Math.round(real * size));
      for (let n = 1; n * size < 600; n += 1) clock.add(samples, START + n * size * 1000 + random() * 30);
      assert.equal(passed, 0, `${real} Hz stated as ${stated}, pieces of ${size} s`);
    }
  }
});
