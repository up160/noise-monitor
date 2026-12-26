import assert from "node:assert/strict";
import test from "node:test";
import { createLevelMeter } from "../src/pcm-levels.js";

// Levels are dB relative to full scale (mean square 1), so a sine of amplitude A reads
// 20·log10(A) − 3.01 dB before weighting.
const AMPLITUDE = 0.1;
const SINE_LEVEL = 20 * Math.log10(AMPLITUDE) - 10 * Math.log10(2);

function sine(rate, frequency, seconds, amplitude = AMPLITUDE) {
  const step = (2 * Math.PI * frequency) / rate;
  return Float32Array.from(
    { length: Math.round(rate * seconds) },
    (_, n) => amplitude * Math.sin(step * n),
  );
}

/** Measure the last of `seconds` seconds, once the filters have settled. */
function measure(rate, samples) {
  const meter = createLevelMeter(rate);
  meter.add(samples.subarray(0, samples.length - rate));
  meter.take();
  meter.add(samples.subarray(samples.length - rate));
  return meter.take();
}

// Nominal frequency, A-weighting (dB), and the limits used here (+, −). These are meant to be the
// class 1 limits of IEC 61672-1:2013, but were entered from memory and not checked against it.
const A_WEIGHTING = [
  [10, -70.4, 3, Infinity],
  [12.5, -63.4, 2.5, Infinity],
  [16, -56.7, 2, 4],
  [20, -50.5, 2, 2],
  [25, -44.7, 2, 1.5],
  [31.5, -39.4, 1.5, 1.5],
  [40, -34.6, 1, 1],
  [50, -30.2, 1, 1],
  [63, -26.2, 1, 1],
  [80, -22.5, 1, 1],
  [100, -19.1, 1, 1],
  [125, -16.1, 1, 1],
  [160, -13.4, 1, 1],
  [200, -10.9, 1, 1],
  [250, -8.6, 1, 1],
  [315, -6.6, 1, 1],
  [400, -4.8, 1, 1],
  [500, -3.2, 1, 1],
  [630, -1.9, 1, 1],
  [800, -0.8, 1, 1],
  [1000, 0, 0.7, 0.7],
  [1250, 0.6, 1, 1],
  [1600, 1, 1, 1],
  [2000, 1.2, 1, 1],
  [2500, 1.3, 1, 1],
  [3150, 1.2, 1, 1],
  [4000, 1, 1, 1],
  [5000, 0.5, 1.5, 1.5],
  [6300, -0.1, 1.5, 2],
  [8000, -1.1, 1.5, 2.5],
  [10000, -2.5, 2, 3],
  [12500, -4.3, 2, 5],
  [16000, -6.6, 2.5, 16],
  [20000, -9.3, 3, Infinity],
];
/** The exact base-ten frequency behind a nominal one, as the standards define them. */
const exact = (nominal) => 1000 * 10 ** (Math.round(10 * Math.log10(nominal / 1000)) / 10);

for (const rate of [44100, 48000, 96000]) {
  test(`A-weighting is within its limits at ${rate} Hz`, () => {
    for (const [nominal, weight, above, below] of A_WEIGHTING) {
      const { dba } = measure(rate, sine(rate, exact(nominal), 2));
      const error = dba - SINE_LEVEL - weight;
      assert.ok(
        error <= above && error >= -below,
        `${nominal} Hz is off by ${error.toFixed(2)} dB`,
      );
    }
  });

  test(`the 63 Hz and 125 Hz bands are within their limits at ${rate} Hz`, () => {
    // Steps from the centre in octaves (powers of 10^0.3), and the least and greatest attenuation
    // allowed there. These are meant to be the class 1 limits of IEC 61260-1:2014, but were entered
    // from memory and not checked against it.
    const LIMITS = [
      [0, -0.4, 0.4],
      [1 / 8, -0.4, 0.5],
      [1 / 4, -0.4, 0.7],
      [3 / 8, -0.4, 1.4],
      [0.499, -0.4, 5.3],
      [0.501, 1.6, Infinity],
      [1, 16.6, Infinity],
      [2, 40.5, Infinity],
      [3, 60, Infinity],
      [4, 70, Infinity],
    ];
    for (const [band, centre] of [
      ["band63", exact(63)],
      ["band125", exact(125)],
    ]) {
      for (const [octaves, least, most] of LIMITS) {
        for (const side of octaves ? [-1, 1] : [1]) {
          const frequency = centre * 10 ** (0.3 * octaves * side);
          // Too low to measure in one second, and far below anything the band could pass.
          if (frequency < 10) continue;
          const attenuation = SINE_LEVEL - measure(rate, sine(rate, frequency, 3))[band];
          assert.ok(
            attenuation >= least && attenuation <= most,
            `${band} attenuates ${frequency.toFixed(1)} Hz by ${attenuation.toFixed(2)} dB`,
          );
        }
      }
    }
  });
}

test("doubling the amplitude raises every level by 6.0 dB", () => {
  const quiet = measure(48000, sine(48000, 100, 2, 0.05));
  const loud = measure(48000, sine(48000, 100, 2, 0.1));
  for (const level of ["dba", "band63", "band125"]) {
    assert.ok(Math.abs(loud[level] - quiet[level] - 6.02) < 0.01, level);
  }
});

test("levels do not depend on how the samples are split", () => {
  const samples = sine(48000, 80, 1);
  const whole = createLevelMeter(48000);
  whole.add(samples);
  const split = createLevelMeter(48000);
  for (let from = 0; from < samples.length; from += 777)
    split.add(samples.subarray(from, from + 777));
  assert.deepEqual(split.take(), whole.take());
});

test("a steady sound is measured normally: no mark", () => {
  const { silent, clipped, invalid } = measure(48000, sine(48000, 100, 2));
  assert.deepEqual({ silent, clipped, invalid }, { silent: false, clipped: false, invalid: false });
});

test("samples that stop changing are silent and give no level", () => {
  for (const value of [0, 0.02, -1]) {
    const meter = createLevelMeter(48000);
    meter.add(new Float32Array(48000).fill(value));
    const { silent, dba, band63, band125 } = meter.take();
    assert.deepEqual(
      { silent, dba, band63, band125 },
      { silent: true, dba: null, band63: null, band125: null },
      `all ${value}`,
    );
  }
});

test("a second that is zeroed for part of its length is silent, however the zeros are split", () => {
  const samples = sine(48000, 100, 1);
  samples.fill(0, 20000, 24800); // 100 ms
  const meter = createLevelMeter(48000);
  meter.add(samples.subarray(0, 22000));
  meter.add(samples.subarray(22000));
  assert.equal(meter.take().silent, true);
  // The next second is whole again.
  meter.add(sine(48000, 100, 1));
  assert.equal(meter.take().silent, false);
});

test("a stretch of zeros running from one second into the next marks the second it lasts into", () => {
  const meter = createLevelMeter(48000);
  const first = sine(48000, 100, 1);
  first.fill(0, 45000);
  const second = sine(48000, 100, 1);
  second.fill(0, 0, 3000);
  meter.add(first);
  assert.equal(meter.take().silent, false);
  meter.add(second);
  assert.equal(meter.take().silent, true);
});

test("very quiet sound is not silence", () => {
  const { silent, dba } = measure(48000, sine(48000, 1000, 2, 1e-5));
  assert.equal(silent, false);
  assert.ok(Math.abs(dba - -103.01) < 0.1);
});

test("a second that reaches full scale is clipped, in either direction, and keeps its level", () => {
  for (const value of [1, -1, 1.2, 32767 / 32768]) {
    const samples = sine(48000, 100, 1);
    samples[30000] = value;
    const meter = createLevelMeter(48000);
    meter.add(samples);
    const { clipped, dba } = meter.take();
    assert.equal(clipped, true, String(value));
    assert.ok(Number.isFinite(dba));
    meter.add(sine(48000, 100, 1));
    assert.equal(meter.take().clipped, false);
  }
});

test("a sample that is not a finite number spoils its own second only", () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    const samples = sine(48000, 100, 1);
    samples[100] = value;
    const meter = createLevelMeter(48000);
    meter.add(samples);
    const { invalid, dba, band63 } = meter.take();
    assert.deepEqual({ invalid, dba, band63 }, { invalid: true, dba: null, band63: null });
    meter.add(sine(48000, 100, 1));
    meter.take();
    meter.add(sine(48000, 100, 1));
    const after = meter.take();
    assert.equal(after.invalid, false);
    assert.ok(Math.abs(after.dba - (SINE_LEVEL - 19.1)) < 0.2, String(after.dba));
  }
});

test("reset forgets the samples so far", () => {
  const meter = createLevelMeter(48000);
  meter.add(sine(48000, 100, 0.5, 1));
  meter.reset();
  const fresh = createLevelMeter(48000);
  const samples = sine(48000, 300, 1);
  meter.add(samples);
  fresh.add(samples);
  assert.deepEqual(meter.take(), fresh.take());
});

test("a second with no samples has no level", () => {
  const { silent, dba } = createLevelMeter(48000).take();
  assert.deepEqual({ silent, dba }, { silent: true, dba: null });
});

test("an unusable sample rate is refused", () => {
  for (const rate of [0, 8000, 44100.5, NaN, "48000", undefined, 1e6]) {
    assert.throws(() => createLevelMeter(rate), /sample rate/i, String(rate));
  }
});
