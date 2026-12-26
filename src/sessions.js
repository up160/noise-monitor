import { energyAverage, roundLevel } from "./levels.js";
import { readingsClock } from "./local-time.js";

function lowerBound(values, value) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The music sessions alone; see analyseSessions. */
export function detectSessions(readings, options) {
  return analyseSessions(readings, options).sessions;
}

/**
 * Detect music against earlier non-music readings, holding the floor during candidates. Returns
 * { sessions, unresolved }. A session with no background before it has `uncertainStart`:
 * { from: "recording start" | "gap" | "short break", laterStart }, where laterStart is where the
 * session would start if judged only against earlier readings (null if it would not be found).
 * `mayRun`: { start, end } marks one that may be only the loudest part of longer music, because
 * other sound but no quiet came before it. `unresolved` lists stretches { start, end, toEnd,
 * partlyCounted } after a long gap that are raised throughout against the last known background,
 * but have too little quiet of their own to be judged against.
 */
export function analyseSessions(readings, options = {}) {
  if (options === null || typeof options !== "object") {
    throw new RangeError("options must be an object");
  }
  const defaults = {
    floorWindowSeconds: 600,
    floorPercentile: 10,
    dbaMarginDb: 6,
    bandMarginDb: 8,
    minMusicSeconds: 120,
    maxBridgeSeconds: 30,
    maxReadingGapSeconds: 60,
    lateNightStartHour: 23,
    lateNightEndHour: 7,
  };
  const unknown = Object.keys(options).filter((name) => !Object.hasOwn(defaults, name));
  if (unknown.length) throw new RangeError(`Unknown options: ${unknown.join(", ")}`);
  const {
    floorWindowSeconds = defaults.floorWindowSeconds,
    floorPercentile = defaults.floorPercentile,
    dbaMarginDb = defaults.dbaMarginDb,
    bandMarginDb = defaults.bandMarginDb,
    minMusicSeconds = defaults.minMusicSeconds,
    maxBridgeSeconds = defaults.maxBridgeSeconds,
    maxReadingGapSeconds = defaults.maxReadingGapSeconds,
    lateNightStartHour = defaults.lateNightStartHour,
    lateNightEndHour = defaults.lateNightEndHour,
  } = options;
  for (const [name, value, minimum] of [
    ["floorWindowSeconds", floorWindowSeconds, 1],
    ["minMusicSeconds", minMusicSeconds, 1],
    ["maxBridgeSeconds", maxBridgeSeconds, 0],
    ["maxReadingGapSeconds", maxReadingGapSeconds, 0],
  ]) {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new RangeError(`${name} must be a safe integer >= ${minimum}`);
    }
  }
  if (!Number.isFinite(floorPercentile) || floorPercentile <= 0 || floorPercentile > 100) {
    throw new RangeError("floorPercentile must be in (0, 100]");
  }
  for (const [name, value] of [
    ["dbaMarginDb", dbaMarginDb],
    ["bandMarginDb", bandMarginDb],
  ]) {
    if (!Number.isFinite(value)) throw new RangeError(`${name} must be finite`);
  }
  for (const [name, value] of [
    ["lateNightStartHour", lateNightStartHour],
    ["lateNightEndHour", lateNightEndHour],
  ]) {
    if (!Number.isInteger(value) || value < 0 || value > 23) {
      throw new RangeError(`${name} must be an integer from 0 to 23`);
    }
  }
  if (lateNightStartHour === lateNightEndHour) {
    throw new RangeError("lateNightStartHour and lateNightEndHour must differ");
  }
  if (readings.length === 0) return { sessions: [], unresolved: [] };

  const { format, offsetAt } = readingsClock(readings);
  const nightStart = lateNightStartHour * 3600;
  const nightEnd = lateNightEndHour * 3600 + (lateNightEndHour <= lateNightStartHour ? 86400 : 0);
  const keys = ["dba", "band63", "band125"];

  /** Qualifying music runs as { first, last, floor }, each judged against the readings before it. */
  function musicRuns(series) {
    const pool = [];
    const sorted = keys.map(() => []);
    const runs = [];
    let candidate;
    // The latest run's floor outlives it by floorWindowSeconds. A long run empties the pool, so
    // without this, music resuming after a gap or pause would become its own background.
    let kept;
    const closeCandidate = () => {
      if (candidate.musicCount >= minMusicSeconds) {
        const { firstMusic: first, lastMusic: last, heldFloor: floor } = candidate;
        runs.push({ first, last, floor });
        kept = { floor, epochSeconds: series[last].epochSeconds };
      }
      candidate = undefined;
    };

    for (let index = 0; index < series.length; index += 1) {
      const reading = series[index];
      const time = reading.epochSeconds;
      while (pool.length && pool[0].epochSeconds < time - floorWindowSeconds) {
        const expired = pool.shift();
        keys.forEach((key, i) => sorted[i].splice(lowerBound(sorted[i], expired[key]), 1));
      }
      if (
        candidate &&
        (time - series[index - 1].epochSeconds - 1 > maxReadingGapSeconds ||
          time - series[candidate.lastMusic].epochSeconds - 1 > maxBridgeSeconds)
      ) {
        closeCandidate();
      }
      if (kept && time - kept.epochSeconds - 1 > floorWindowSeconds) kept = undefined;
      const rank = Math.ceil((pool.length * floorPercentile) / 100) - 1;
      let floor = candidate
        ? candidate.heldFloor
        : pool.length
          ? sorted.map((values) => values[rank])
          : null;
      if (!candidate && kept)
        floor = floor ? floor.map((level, i) => Math.min(level, kept.floor[i])) : kept.floor;
      const music =
        floor &&
        reading.dba >= floor[0] + dbaMarginDb &&
        (reading.band63 >= floor[1] + bandMarginDb || reading.band125 >= floor[2] + bandMarginDb);
      if (music) {
        if (!candidate)
          candidate = { heldFloor: floor, firstMusic: index, lastMusic: index, musicCount: 0 };
        candidate.lastMusic = index;
        candidate.musicCount += 1;
      } else {
        pool.push(reading);
        keys.forEach((key, i) =>
          sorted[i].splice(lowerBound(sorted[i], reading[key]), 0, reading[key]),
        );
      }
    }
    if (candidate) closeCandidate();
    return runs;
  }

  function session({ first: firstMusic, last: lastMusic, uncertain, wider }) {
    const start = readings[firstMusic].epochSeconds;
    const end = readings[lastMusic].epochSeconds + 1;
    const levels = readings.slice(firstMusic, lastMusic + 1).map((reading) => reading.dba);
    const maximum = levels.reduce((max, level) => Math.max(max, level), -Infinity);
    // Local times use the offset in force at each instant, so a clock change is honoured.
    const localStart = start + offsetAt(start).seconds;
    const localEnd = end + offsetAt(end).seconds;
    // The first night whose exclusive end is after this session's start.
    const day = Math.floor((localStart - nightEnd) / 86400) + 1;
    return {
      start: format(start),
      end: format(end),
      durationSeconds: end - start,
      laeq: roundLevel(energyAverage(levels)),
      lamax: roundLevel(maximum),
      lateNight: localEnd > day * 86400 + nightStart,
      ...(uncertain && {
        uncertainStart: {
          from: uncertain.from,
          laterStart:
            uncertain.later === undefined ? null : format(readings[uncertain.later].epochSeconds),
        },
      }),
      ...(wider && {
        mayRun: {
          start: format(readings[wider.first].epochSeconds),
          end: format(readings[wider.last].epochSeconds + 1),
        },
      }),
    };
  }

  const forward = musicRuns(readings);
  // Music already playing when the recording starts, or resumes after a long gap, has no
  // background before it. Scanning the readings in reverse judges it against the background
  // after it instead.
  const final = readings.length - 1;
  const mirrored = readings
    .map(({ epochSeconds, dba, band63, band125 }) => ({
      epochSeconds: -epochSeconds,
      dba,
      band63,
      band125,
    }))
    .reverse();
  const backward = musicRuns(mirrored)
    .reverse()
    .map(({ first, last, floor }) => ({ first: final - last, last: final - first, floor }));

  const missingBefore = (index, earlier) =>
    readings[index].epochSeconds - readings[earlier].epochSeconds - 1;
  // The first reading of each stretch that follows a gap longer than the floor window.
  const starts = readings
    .map((_, index) => index)
    .filter((index) => index > 0 && missingBefore(index, index - 1) > floorWindowSeconds);
  let sessions = forward;
  let opening; // the latest accepted reverse run with no background before it
  for (const run of backward) {
    const touching = sessions.filter(({ first, last }) => last >= run.first && first <= run.last);
    const isQuiet = ({ dba }) => dba < run.floor[0] + dbaMarginDb;
    // Other sound short enough to be bridged, with no quiet in it, is not a background either.
    const stretch = starts.findLast((start) => start <= run.first) ?? 0;
    const opens =
      readings[run.first].epochSeconds - readings[stretch].epochSeconds <= maxBridgeSeconds &&
      !readings.slice(stretch, run.first).some(isQuiet);
    // Music carrying on soon after such a run still has no background before it, unless the
    // break held enough quiet, as a share of the readings then in the window, to set the floor.
    const windowStart = readings[run.first].epochSeconds - floorWindowSeconds;
    const recent = readings
      .slice(0, run.first)
      .filter(({ epochSeconds }) => epochSeconds >= windowStart);
    const quiet = opening ? readings.slice(opening.last + 1, run.first).filter(isQuiet).length : 0;
    const continues =
      !opens &&
      opening &&
      missingBefore(run.first, opening.last) <= floorWindowSeconds &&
      (quiet === 0 || quiet < (recent.length * floorPercentile) / 100);
    // With no background before it, the forward scan sees only the louder parts of the music:
    // the reverse run replaces those fragments. Otherwise forward runs are kept as detected.
    const contains = touching.every(({ first, last }) => first >= run.first && last <= run.last);
    if (touching.length && !((opens || continues) && contains)) {
      // Longer other sound may be a background, so the forward result stands. If no quiet came
      // before it, though, it may be only the loudest part, so keep the wider result to report.
      const unsure =
        contains &&
        !recent
          .filter(({ epochSeconds }) => epochSeconds >= readings[stretch].epochSeconds)
          .some(isQuiet) &&
        touching.every(
          ({ first }) =>
            readings[first].epochSeconds - readings[run.first].epochSeconds > maxBridgeSeconds,
        );
      if (unsure)
        touching.forEach((other) => {
          other.wider = run;
        });
      continue;
    }
    const later = touching.length ? Math.min(...touching.map(({ first }) => first)) : undefined;
    if ((opens || continues) && later !== run.first) {
      run.uncertain = {
        from: continues ? "short break" : stretch === 0 ? "recording start" : "gap",
        later,
      };
    }
    sessions = [...sessions.filter((other) => !touching.includes(other)), run];
    if (opens || continues) opening = run;
  }
  sessions.sort((a, b) => a.first - b.first);

  // After a long gap the old background is out of date, so it decides nothing. But if a stretch
  // up to the next long gap is raised against it throughout, say so rather than stay silent.
  const lowLevels = (some) =>
    keys.map(
      (key) =>
        some.map((reading) => reading[key]).sort((a, b) => a - b)[
          Math.ceil((some.length * floorPercentile) / 100) - 1
        ],
    );
  const raisedOver = (levels, old) =>
    levels[0] >= old[0] + dbaMarginDb &&
    (levels[1] >= old[1] + bandMarginDb || levels[2] >= old[2] + bandMarginDb);
  const unresolved = [];
  let carried; // the background before a stretch that could not be judged, still the last one known
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? readings.length;
    let old = carried;
    if (!old) {
      const windowStart = readings[start - 1].epochSeconds - floorWindowSeconds;
      const recentRun = sessions.findLast(
        ({ last }) => last < start && readings[last].epochSeconds >= windowStart,
      );
      old = lowLevels(
        readings.slice(0, start).filter(({ epochSeconds }) => epochSeconds >= windowStart),
      );
      if (recentRun) old = old.map((level, k) => Math.min(level, recentRun.floor[k]));
    }
    const inside = sessions.filter(({ first }) => first >= start && first < end);
    // A session judged against real quiet settles the stretch; one judged against a level that is
    // itself raised is only a louder part of it.
    const judged = inside.some(({ floor }) => !raisedOver(floor, old));
    const unjudged = !judged && raisedOver(lowLevels(readings.slice(start, end)), old);
    carried = unjudged ? old : undefined;
    const counted = inside.reduce((total, { first, last }) => total + last - first + 1, 0);
    if (unjudged && end - start - counted >= minMusicSeconds) {
      unresolved.push({
        start: format(readings[start].epochSeconds),
        end: format(readings[end - 1].epochSeconds + 1),
        toEnd: end === readings.length,
        partlyCounted: inside.length > 0,
      });
    }
  });
  return { sessions: sessions.map(session), unresolved };
}
