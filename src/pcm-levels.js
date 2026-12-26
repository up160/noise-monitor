/** Samples closer together than this (−120 dB of full scale) count as not changing. */
const FLAT_RANGE = 1e-6;
/** Samples that stop changing for this long are no signal; a real microphone always has some noise. */
const FLAT_SECONDS = 0.1;
/** Samples this large have reached full scale (16-bit audio stops just short of 1). */
const FULL_SCALE = 0.999;

/** A digital filter section from (b2 s² + b1 s + b0) / (s² + a1 s + a0), by bilinear transform. */
function section([b2, b1, b0], [a1, a0], rate) {
  const k = 2 * rate;
  const scale = k * k + a1 * k + a0;
  return {
    b0: (b2 * k * k + b1 * k + b0) / scale,
    b1: (2 * b0 - 2 * b2 * k * k) / scale,
    b2: (b2 * k * k - b1 * k + b0) / scale,
    a1: (2 * a0 - 2 * k * k) / scale,
    a2: (k * k - a1 * k + a0) / scale,
  };
}

/** The gain of filter sections in series at one frequency. */
function gainAt(sections, frequency, rate) {
  const w = (2 * Math.PI * frequency) / rate;
  const size = (c0, c1, c2) =>
    Math.hypot(
      c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w),
      c1 * Math.sin(w) + c2 * Math.sin(2 * w),
    );
  return sections.reduce((gain, s) => (gain * size(s.b0, s.b1, s.b2)) / size(1, s.a1, s.a2), 1);
}

/**
 * The A-weighting curve of IEC 61672-1, from its pole frequencies; 0 dB at 1 kHz. It reads low as
 * the frequency nears half the sample rate: at 48 kHz by 0.5 dB at 8 kHz and 6 dB at 16 kHz, so
 * broadband hiss reads up to about 1 dB low. Bass-heavy music is barely affected.
 */
function aWeighting(rate) {
  const [w1, w2, w3, w4] = [20.598997, 107.65265, 737.86223, 12194.217].map((f) => 2 * Math.PI * f);
  const sections = [
    section([1, 0, 0], [2 * w1, w1 * w1], rate),
    section([1, 0, 0], [w2 + w3, w2 * w3], rate),
    section([0, 0, w4 * w4], [2 * w4, w4 * w4], rate),
  ];
  return { sections, gain: 1 / gainAt(sections, 1000, rate) };
}

/** A sixth-order Butterworth octave band (IEC 61260-1, base ten) around a centre frequency. */
function octaveBand(centre, rate) {
  // The bilinear transform bends frequencies, so the band edges are bent the other way first.
  const [low, high] = [-0.15, 0.15].map(
    (p) => 2 * rate * Math.tan((Math.PI * centre * 10 ** p) / rate),
  );
  const width = high - low;
  const square = low * high;
  // The low-pass pole at −1 gives one section; the pair at −½ ± i√¾ gives two, one for each
  // root of s² − pole·width·s + square = 0 (the other pole's roots are their conjugates).
  const re = -width / 2;
  const im = width * Math.sqrt(0.75);
  const dRe = re * re - im * im - 4 * square;
  const dIm = 2 * re * im;
  const size = Math.hypot(dRe, dIm);
  const rootRe = Math.sqrt((size + dRe) / 2);
  const rootIm = Math.sign(dIm) * Math.sqrt((size - dRe) / 2);
  const denominators = [
    [width, square],
    ...[1, -1].map((sign) => {
      const x = (re + sign * rootRe) / 2;
      const y = (im + sign * rootIm) / 2;
      return [-2 * x, x * x + y * y];
    }),
  ];
  const sections = denominators.map((denominator) => section([0, width, 0], denominator, rate));
  return { sections, gain: 1 / gainAt(sections, centre, rate) };
}

/** Run a filter over samples, keeping its state between calls; returns `sum` plus their squares. */
function createFilter({ sections, gain }) {
  const state = new Float64Array(sections.length * 2);
  return {
    reset: () => state.fill(0),
    addEnergy(samples, sum) {
      for (let n = 0; n < samples.length; n += 1) {
        let value = samples[n] * gain;
        for (let i = 0; i < sections.length; i += 1) {
          const s = sections[i];
          const out = s.b0 * value + state[2 * i];
          state[2 * i] = s.b1 * value - s.a1 * out + state[2 * i + 1];
          state[2 * i + 1] = s.b2 * value - s.a2 * out;
          value = out;
        }
        sum += value * value;
      }
      return sum;
    },
  };
}

/**
 * Measure audio samples (−1 to 1) at a sample rate. `add` takes the next samples in any split;
 * `take` returns the result for everything added since the last `take`:
 * { dba, band63, band125, silent, clipped, invalid }, in dB relative to full scale (mean square
 * 1). `silent` means the samples stopped changing for 0.1 s or more, as when microphone
 * permission is refused, and `invalid` that one was not a finite number; the levels are then
 * null. `clipped` means a sample reached full scale, so the true levels may be higher. Samples
 * are measured and dropped, never kept. Filters carry over between seconds; after a break in
 * the audio, `reset` clears them, and they need about a second of audio to settle again.
 */
export function createLevelMeter(rate) {
  if (!Number.isSafeInteger(rate) || rate < 44100 || rate > 384000) {
    throw new RangeError("The sample rate must be a whole number of Hz from 44100 to 384000");
  }
  // The centres are the exact frequencies behind the names: 10^1.8 and 10^2.1 Hz.
  const filters = [aWeighting(rate), octaveBand(10 ** 1.8, rate), octaveBand(10 ** 2.1, rate)].map(
    createFilter,
  );
  const flatSamples = Math.round(rate * FLAT_SECONDS);
  let sums;
  let count;
  let silent;
  let clipped;
  let invalid;
  // The current run of samples that all lie within FLAT_RANGE of each other.
  let run = 0;
  let low;
  let high;
  const startSecond = () => {
    sums = [0, 0, 0];
    count = 0;
    silent = false;
    clipped = false;
    invalid = false;
  };
  const clearHistory = () => {
    for (const filter of filters) filter.reset();
    run = 0;
  };
  startSecond();

  return {
    add(samples) {
      for (let n = 0; n < samples.length; n += 1) {
        const value = samples[n];
        if (!Number.isFinite(value)) invalid = true;
        if (Math.abs(value) >= FULL_SCALE) clipped = true;
        const newLow = run ? Math.min(low, value) : value;
        const newHigh = run ? Math.max(high, value) : value;
        if (newHigh - newLow <= FLAT_RANGE) {
          low = newLow;
          high = newHigh;
          run += 1;
        } else {
          low = value;
          high = value;
          run = 1;
        }
        if (run >= flatSamples) silent = true;
      }
      count += samples.length;
      filters.forEach((filter, i) => {
        sums[i] = filter.addEnergy(samples, sums[i]);
      });
    },
    take() {
      const levels = sums.map((sum) => 10 * Math.log10(sum / count));
      const noSignal = silent || count === 0;
      // Samples too large to square are as unusable as ones that are not numbers.
      const unusable = invalid || (!noSignal && !levels.every(Number.isFinite));
      const [dba, band63, band125] = noSignal || unusable ? [null, null, null] : levels;
      const result = { dba, band63, band125, silent: noSignal, clipped, invalid: unusable };
      // One bad sample would otherwise stay in the filters for good.
      if (unusable) clearHistory();
      startSecond();
      return result;
    },
    reset() {
      clearHistory();
      startSecond();
    },
  };
}
