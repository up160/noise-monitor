import { energyAverage, roundLevel } from "./levels.js";
import { readingsClock, readingsOffset } from "./local-time.js";

/** Aggregate ordered, validated readings from parseReadings into local clock windows. */
export function windowLevels(readings, { windowSeconds = 900 } = {}) {
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds <= 0) {
    throw new RangeError("windowSeconds must be a positive safe integer");
  }
  if (readings.length === 0) return [];

  // Windows are consecutive blocks of real time on the first reading's clock, so a repeated or
  // skipped hour neither overlaps nor loses seconds. Each boundary is labelled in the offset in
  // force at that instant; UK clock changes are whole hours, so boundaries stay on quarter-hours.
  const { seconds: offsetSeconds } = readingsOffset(readings[0].timestamp);
  const { format } = readingsClock(readings);
  const align = (seconds) => Math.floor((seconds + offsetSeconds) / windowSeconds)
    * windowSeconds - offsetSeconds;
  const lastStart = align(readings.at(-1).epochSeconds);
  const windows = [];
  let index = 0;

  for (let start = align(readings[0].epochSeconds); start <= lastStart; start += windowSeconds) {
    const end = start + windowSeconds;
    const levels = [];
    while (index < readings.length && readings[index].epochSeconds < end) {
      levels.push(readings[index].dba);
      index += 1;
    }
    levels.sort((a, b) => a - b);
    const count = levels.length;
    const maximum = count ? levels[count - 1] : null;
    windows.push({
      start: format(start),
      end: format(end),
      count,
      complete: count >= windowSeconds * 0.8,
      laeq: count ? roundLevel(energyAverage(levels)) : null,
      lamax: count ? roundLevel(maximum) : null,
      la90: count ? roundLevel(levels[Math.ceil(count * 0.1) - 1]) : null,
    });
  }
  return windows;
}
