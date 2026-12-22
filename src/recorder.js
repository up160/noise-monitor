import {
  closeSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync,
  utimesSync, writeFileSync, writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createLevelMeter } from "./pcm-levels.js";

const HEADER = "timestamp,dba,band63,band125\n";
/** After audio starts or restarts, the filters settle and arrival times are compared for this long. */
const SETTLE_MS = 2000;
/** Audio this much later or earlier than expected, and staying so, means time was lost or the clock moved. */
const LATE_MS = 100;
/** No audio for this long is a break, not a hold-up. */
const STALL_MS = 1000;
/** The most the running clock is adjusted each second, to follow a sound card that runs fast or slow. */
const DRIFT_MS = 5;
/** Report audio that has stopped after this long. */
const REPORT_STALL_MS = 3000;
/** Flush to disk at least this often; `tick` must be called every few seconds. */
const SYNC_MS = 30000;
/** A lock not refreshed for this long was left by a crash. */
const LOCK_STALE_MS = 60000;

const two = (value) => String(value).padStart(2, "0");

/** Whole epoch seconds as local ISO 8601 text with the offset in force then. */
export function localTime(second) {
  const offset = -new Date(second * 1000).getTimezoneOffset();
  const size = Math.abs(offset);
  return new Date((second + offset * 60) * 1000).toISOString().slice(0, 19)
    + `${offset < 0 ? "-" : "+"}${two(Math.floor(size / 60))}:${two(size % 60)}`;
}

/** Minutes after midnight for "HH:MM". */
function minutes(text, name) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text ?? "");
  if (!match) throw new RangeError(`${name} must be a time from 00:00 to 23:59, such as 19:00`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * The night a local time belongs to, as the date it starts, or null outside the hours. Hours
 * may run past midnight; equal hours cover the whole day, with a new night at that time.
 */
function nightOf(local, from, to) {
  const at = Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
  if (from < to ? at < from || at >= to : at < from && at >= to) return null;
  if (at >= from) return local.slice(0, 10);
  return new Date(Date.parse(`${local.slice(0, 10)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

/** Epoch seconds of the latest reading in a night's files; a file cut short by a crash still counts. */
function latestReading(folder) {
  let latest = -Infinity;
  for (const name of readdirSync(folder).filter((file) => /^[^.].*\.csv$/i.test(file))) {
    for (const line of readFileSync(join(folder, name), "utf8").split("\n")) {
      const time = Date.parse(line.slice(0, line.indexOf(",")));
      if (time / 1000 > latest) latest = time / 1000;
    }
  }
  return latest;
}

/** The locks held by this process. One with its process ID that is not here was left before a restart. */
const held = new Set();

/** Hold the recordings folder for one recorder, so that two can never write overlapping files. */
function lockFolder(folder) {
  const path = join(resolve(folder), ".recorder-lock");
  const own = String(process.pid);
  const holder = () => { try { return readFileSync(path, "utf8"); } catch { return undefined; } };
  const alive = (pid) => {
    try {
      return process.kill(Number(pid), 0);
    } catch (error) {
      return error.code === "EPERM";
    }
  };
  try {
    writeFileSync(path, own, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const pid = holder();
    const live = pid === own ? held.has(path) : /^[1-9]\d*$/.test(pid ?? "") && alive(pid);
    if (live && Date.now() - statSync(path).mtimeMs < LOCK_STALE_MS) {
      throw new Error(`Another recorder is already recording into ${folder}`);
    }
    rmSync(path, { force: true });
    writeFileSync(path, own, { flag: "wx" });
  }
  held.add(path);
  return {
    refresh() {
      if (holder() !== own) throw new Error(`Another recorder has taken over ${folder}`);
      utimesSync(path, new Date(), new Date());
    },
    release() {
      held.delete(path);
      if (holder() === own) rmSync(path, { force: true });
    },
  };
}

/** Write readings to hourly files in night folders: never over an existing file, never out of order. */
function createFiles({ folder, from, to, report, sync }) {
  let night;
  let latest;
  let file;
  let repeating = false;

  const flush = () => {
    if (file?.unsynced === undefined) return;
    sync(file.fd);
    file.unsynced = undefined;
  };
  const close = () => {
    if (!file) return;
    const { fd, name, clipped, last } = file;
    flush();
    closeSync(fd);
    file = undefined;
    if (clipped) report(last, `${clipped} second${clipped === 1 ? "" : "s"} in ${name} reached full scale, so the true levels may be higher.`);
  };
  const open = (hour, local) => {
    const stem = `${local.slice(0, 19).replaceAll(":", "-")}${local.slice(19).replace(":", "")}`;
    for (let copy = 1; ; copy += 1) {
      const name = `${stem}${copy > 1 ? `-${copy}` : ""}.csv`;
      try {
        file = { fd: openSync(join(folder, night, name), "wx"), name, hour, size: 0, clipped: 0 };
        return;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  };
  const append = (text) => {
    try {
      if (writeSync(file.fd, text) !== text.length) throw new Error("The disk took only part of a reading");
      file.size += text.length;
    } catch (error) {
      // A full disk can leave half a row, which would make the whole night unreadable.
      ftruncateSync(file.fd, file.size);
      throw error;
    }
  };

  return {
    covers: (second) => nightOf(localTime(second), from, to) !== null,
    write(second, { dba, band63, band125, clipped }, now) {
      const local = localTime(second);
      const itsNight = nightOf(local, from, to);
      if (itsNight === null) return close();
      if (itsNight !== night) {
        close();
        mkdirSync(join(folder, itsNight), { recursive: true });
        latest = latestReading(join(folder, itsNight));
        night = itsNight;
      }
      if (second <= latest) {
        if (!repeating) report(second, `This time is already recorded, so nothing is written until after ${localTime(latest)}. The clock may have been set back.`);
        repeating = true;
        return undefined;
      }
      repeating = false;
      const hour = local.slice(0, 13) + local.slice(19);
      if (file?.hour !== hour) {
        close();
        open(hour, local);
      }
      const row = `${[local, ...[dba, band63, band125].map((level) => level.toFixed(2))].join(",")}\n`;
      append(file.size ? row : HEADER + row);
      latest = second;
      file.last = second;
      file.unsynced ??= now;
      if (clipped) {
        if (!file.clipped) report(second, "The input reached full scale, so the true level may be higher.");
        file.clipped += 1;
      }
      return undefined;
    },
    syncIfDue(now) {
      if (file && Math.abs(now - file.unsynced) >= SYNC_MS) flush();
    },
    close,
  };
}

/**
 * Turn a stream of audio samples into readings files under `folder`, one folder per night.
 * `from` and `to` are the nightly hours as local "HH:MM". `add(samples, now)` takes the next
 * samples as they arrive, with the time in epoch milliseconds; `tick(now)` must be called every
 * few seconds, whether or not audio arrives; `end()` closes the files. `report(line)` receives
 * each problem as a line of text starting with its local time.
 *
 * The stream carries no times, so each sample's time comes from when it arrives. A second is
 * written only once audio after it has arrived on time, which shows that none went missing.
 * Samples are measured and dropped: only levels are ever written.
 */
export function createRecorder({ folder, rate, from, to, report, sync = fsyncSync }) {
  const hours = { from: minutes(from, "--from"), to: minutes(to, "--to") };
  const meter = createLevelMeter(rate);
  const say = (second, text) => report(`${localTime(Math.floor(second))} ${text}`);
  mkdirSync(folder, { recursive: true });
  const lock = lockFolder(folder);
  const files = createFiles({ folder, ...hours, report: say, sync });

  const ms = (samples) => (samples * 1000) / rate;
  // Sample `count` of this run of audio is heard at `origin + ms(count)`.
  let origin;
  let count;
  let settleUntil;
  // The latest of the start times that pieces allow while settling, and settling attempts that failed.
  let latestOrigin;
  let unsettled = 0;
  // The second being measured, the sample it ends at, and whether it was measured from its start.
  let second;
  let endsAt;
  let whole;
  // A finished second waiting for audio that arrives on time, and the least lateness since it ended.
  let pending;
  let leastLate;
  let lastArrival;
  let stallReported = false;
  let fault = null;

  const restart = (now) => {
    meter.reset();
    origin = Infinity;
    latestOrigin = -Infinity;
    count = 0;
    settleUntil = now + SETTLE_MS;
    second = undefined;
    pending = undefined;
  };

  /** Write a finished second, or report why it has no level. */
  const finish = (result, now) => {
    const kind = result.invalid ? "invalid" : result.silent ? "silent" : null;
    if (kind !== fault && files.covers(result.second)) {
      if (kind === "silent") say(result.second, "There is no signal from the microphone, so nothing is recorded. Check microphone permission and the input device.");
      if (kind === "invalid") say(result.second, "The audio could not be measured: some samples were not numbers.");
      if (!kind) say(result.second, "The signal is back.");
      fault = kind;
    }
    if (!kind) files.write(result.second, result, now);
  };

  const nextEnd = () => { endsAt = Math.round(((second + 1) * 1000 - origin) * (rate / 1000)); };

  const settle = (samples, now) => {
    // The first pieces may be a backlog, so the earliest time any of them allows is the true one.
    meter.add(samples);
    count += samples.length;
    origin = Math.min(origin, now - ms(count));
    latestOrigin = Math.max(latestOrigin, now - ms(count));
    if (now < settleUntil) return;
    if (latestOrigin - origin > LATE_MS) {
      // Once may be a backlog. Again means the samples are not at the rate given, so every level
      // would be wrong: 44.1 and 48 kHz drift apart by more than this while settling.
      unsettled += 1;
      if (unsettled === 2) say(now / 1000, `Audio is not arriving steadily at ${rate} samples a second, so nothing is recorded. Check that --rate matches the input.`);
      restart(now);
      return;
    }
    unsettled = 0;
    second = Math.floor((origin + ms(count)) / 1000);
    whole = false;
    leastLate = Infinity;
    nextEnd();
  };

  const run = (samples, now) => {
    const late = now - (origin + ms(count + samples.length));
    if (late > STALL_MS || late < -LATE_MS) {
      say(now / 1000, late > 0 ? "Audio is arriving again after a break." : "The clock was set back, or audio arrived early. Recording starts afresh.");
      restart(now);
      settle(samples, now);
      return;
    }
    const onTime = late <= LATE_MS;
    leastLate = Math.min(leastLate, late);
    if (onTime && pending) {
      finish(pending, now);
      pending = undefined;
    }
    let used = 0;
    while (samples.length - used >= endsAt - count) {
      const take = endsAt - count;
      meter.add(samples.subarray(used, used + take));
      used += take;
      count = endsAt;
      const result = { ...meter.take(), second };
      if (pending) {
        // A whole second went by with every piece late: audio is missing, not held up.
        say(result.second, "Some audio went missing. Recording starts afresh.");
        restart(now);
        settle(samples.subarray(used), now);
        return;
      }
      if (whole && onTime) finish(result, now);
      else if (whole) pending = result;
      if (result.invalid) {
        restart(now);
        settle(samples.subarray(used), now);
        return;
      }
      origin += Math.max(-DRIFT_MS, Math.min(DRIFT_MS, leastLate));
      leastLate = late;
      second += 1;
      whole = true;
      nextEnd();
    }
    meter.add(samples.subarray(used));
    count += samples.length - used;
  };

  return {
    add(samples, now) {
      if (!samples.length) return;
      if (lastArrival === undefined) restart(now);
      lastArrival = now;
      stallReported = false;
      if (second === undefined) settle(samples, now);
      else run(samples, now);
      files.syncIfDue(now);
    },
    tick(now) {
      lock.refresh();
      files.syncIfDue(now);
      if (lastArrival !== undefined && !stallReported && now - lastArrival >= REPORT_STALL_MS) {
        stallReported = true;
        say(lastArrival / 1000, "No audio has arrived since this time.");
      }
    },
    end() {
      try {
        files.close();
      } finally {
        lock.release();
      }
    },
  };
}
