/** Audio is held this long at the start, and after each break, to find when it was heard. */
const SETTLE_MS = 2000;
/** Audio this much later than expected may be held up; if it stays so for a second, some was lost. */
const LATE_MS = 100;
const HELD_UP_MS = 1000;
/**
 * The most the time is adjusted for each second of audio, to follow a sound card's own clock. Two
 * adjustments can fall in one second, and the recorder takes more than 10 ms as missing audio.
 */
const DRIFT_MS = 4;

/**
 * PROPOSAL, open in ADR-0001: work out when audio was heard from when it arrives, for a stream
 * that holds samples only, at a stated rate. Pass each piece to `add(samples, now)` as it
 * arrives, with the time in epoch milliseconds. `deliver(samples, start)` receives the audio in
 * order with the time its first sample was heard, once later audio has arrived on time, which
 * shows that none went missing. Audio whose time is in doubt is dropped, so the times jump.
 * `report(text)` is told if the audio does not arrive at the stated rate. Audio is held in
 * memory for a second or two at most.
 */
export function createArrivalClock({ rate, deliver, report }) {
  const ms = (samples) => (samples * 1000) / rate;
  let held;
  // Sample `count` since the last fresh start was heard at `origin + ms(count)`.
  let origin;
  let count;
  // While settling: when it ends, and the latest start time any piece allowed.
  let settleUntil;
  let latest;
  let failures = 0;
  // Once settled: the least lateness in the current second of audio, and where that second ends.
  let leastLate;
  let adjustAt;

  const release = () => {
    for (const { samples, at } of held) deliver(samples, origin + ms(at));
    held = [];
  };
  const hold = (samples) => {
    held.push({ samples, at: count });
    count += samples.length;
  };
  const restart = (now) => {
    held = [];
    origin = Infinity;
    latest = -Infinity;
    count = 0;
    settleUntil = now + SETTLE_MS;
  };

  const settle = (samples, now) => {
    hold(samples);
    // The first pieces may be a backlog, so the earliest start that any piece allows is the true one.
    origin = Math.min(origin, now - ms(count));
    latest = Math.max(latest, now - ms(count));
    if (now < settleUntil) return;
    if (latest - origin > LATE_MS) {
      // Once may be a backlog. Again means the samples are not at the stated rate, so every level
      // would be wrong: 44.1 and 48 kHz drift apart by more than this while settling.
      failures += 1;
      if (failures === 2) report(`Audio is not arriving steadily at ${rate} samples a second, so nothing is recorded. Check that --rate matches the input.`);
      restart(now);
      return;
    }
    failures = 0;
    settleUntil = undefined;
    leastLate = Infinity;
    adjustAt = count + rate;
    release();
  };

  return {
    add(samples, now) {
      if (!samples.length) return;
      if (count === undefined) restart(now);
      if (settleUntil !== undefined) {
        settle(samples, now);
        return;
      }
      const late = now - (origin + ms(count + samples.length));
      const lost = held.length > 0 && ms(count + samples.length - held[0].at) > HELD_UP_MS;
      if (late < -LATE_MS || (late > LATE_MS && (lost || late > HELD_UP_MS))) {
        restart(now);
        settle(samples, now);
        return;
      }
      hold(samples);
      leastLate = Math.min(leastLate, late);
      if (late > LATE_MS) return;
      release();
      if (count >= adjustAt) {
        origin += Math.max(-DRIFT_MS, Math.min(DRIFT_MS, leastLate));
        leastLate = Infinity;
        adjustAt = count + rate;
      }
    },
  };
}
