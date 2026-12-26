import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createLevelMeter } from "./pcm-levels.js";

const HEADER = "timestamp,dba,band63,band125\n";
/** After audio starts or resumes, the filters need this long before levels are right. */
const SETTLE_MS = 1000;
/**
 * How far the times given may move from the audio itself within one second, all told. A sound
 * card's clock can account for that much; more means audio is missing or the clock was changed.
 * So a second is written only with at least 99% of its audio.
 */
const BREAK_MS = 10;
/** Report audio that has stopped after this long. */
const REPORT_STALL_MS = 3000;
/** Flush to disk at least this often; `tick` must be called every few seconds. */
const SYNC_MS = 30000;
/** A claim on the folder not refreshed for this long was left by a crash. */
const CLAIM_STALE_MS = 60000;
/** How long to go on trying to claim the folder. */
const CLAIM_RETRY_MS = 300;

const two = (value) => String(value).padStart(2, "0");

/** Whole epoch seconds as local ISO 8601 text with the offset in force then. */
export function localTime(second) {
  const offset = -new Date(second * 1000).getTimezoneOffset();
  const size = Math.abs(offset);
  return (
    new Date((second + offset * 60) * 1000).toISOString().slice(0, 19) +
    `${offset < 0 ? "-" : "+"}${two(Math.floor(size / 60))}:${two(size % 60)}`
  );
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
  return new Date(Date.parse(`${local.slice(0, 10)}T00:00:00Z`) - 86400000)
    .toISOString()
    .slice(0, 10);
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

/** The claims held by this process. One with its process ID that is not here was left before a restart. */
const held = new Set();
const CLAIM = /^\.recorder-(\d+)-[\w-]+\.lock$/;

/**
 * Claim the recordings folder for one recorder, so that two can never write overlapping files.
 * Each recorder adds a claim file of its own and only then looks for others, so of two that start
 * together at least one sees the other. A recorder that sees a live claim takes its own back.
 */
function claimFolder(folder) {
  const own = join(resolve(folder), `.recorder-${process.pid}-${randomUUID()}.lock`);
  const isLive = (name) => {
    const path = join(resolve(folder), name);
    const pid = Number(CLAIM.exec(name)[1]);
    if (pid === process.pid) return held.has(path);
    try {
      if (Date.now() - statSync(path).mtimeMs >= CLAIM_STALE_MS) return false;
      return process.kill(pid, 0);
    } catch (error) {
      return error.code === "EPERM";
    }
  };
  const othersLive = () =>
    readdirSync(folder)
      .filter((name) => CLAIM.test(name) && join(resolve(folder), name) !== own)
      .filter((name) => {
        const live = isLive(name);
        if (!live) rmSync(join(folder, name), { force: true });
        return live;
      }).length > 0;

  const giveUpAt = Date.now() + CLAIM_RETRY_MS;
  for (;;) {
    writeFileSync(own, "", { flag: "wx" });
    if (!othersLive()) break;
    rmSync(own, { force: true });
    if (Date.now() >= giveUpAt)
      throw new Error(`Another recorder is already recording into ${folder}`);
    // Several starting together may all have stood aside, so try again after a different wait each.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 35);
  }
  held.add(own);
  let refreshed = Date.now();
  const refresh = () => {
    try {
      utimesSync(own, new Date(), new Date());
    } catch (error) {
      if (error.code === "ENOENT")
        throw new Error(`Another recorder has taken over ${folder}`, { cause: error });
      throw error;
    }
    refreshed = Date.now();
  };
  return {
    refresh,
    /** Check the claim before writing, if this process may have been frozen long enough to lose it. */
    check: () => {
      if (Math.abs(Date.now() - refreshed) >= CLAIM_STALE_MS / 2) refresh();
    },
    release() {
      held.delete(own);
      rmSync(own, { force: true });
    },
  };
}

/** Write readings to hourly files in night folders: never over an existing file, never out of order. */
function createFiles({ folder, from, to, report, sync, write }) {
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
    if (clipped)
      report(
        last,
        `${clipped} second${clipped === 1 ? "" : "s"} in ${name} reached full scale, so the true levels may be higher.`,
      );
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
      if (write(file.fd, text) !== text.length)
        throw new Error("The disk took only part of a reading");
      file.size += text.length;
    } catch (error) {
      // A full disk can leave half a row, which would make the whole night unreadable.
      ftruncateSync(file.fd, file.size);
      if (!file.size) {
        // The report refuses a night with an empty file in it. This one is new and holds nothing.
        const { fd, name } = file;
        file = undefined;
        closeSync(fd);
        rmSync(join(folder, night, name));
      }
      throw error;
    }
  };

  return {
    nightAt: (second) => nightOf(localTime(second), from, to),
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
        if (!repeating)
          report(
            second,
            `This time is already recorded, so nothing is written until after ${localTime(latest)}. The clock may have been set back.`,
          );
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
        if (!file.clipped)
          report(second, "The input reached full scale, so the true level may be higher.");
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
 * Turn audio samples into readings files under `folder`, one folder per night. `rate` is the
 * samples per second, and `from` and `to` are the nightly hours as local "HH:MM".
 *
 * `add(samples, start)` takes the next samples and the time the first was heard, in epoch
 * milliseconds. How those times are known is up to the caller. Audio that does not follow on
 * from the last leaves a gap. `tick(now)` must be called every few seconds, whether or not audio
 * arrives; `end()` closes the files. Each problem is written to `recorder.log` in `folder`, and
 * passed to `report`, as a line of text starting with its local time.
 *
 * Samples are measured and dropped: only levels are ever written.
 */
export function createRecorder({
  folder,
  rate,
  from,
  to,
  report = () => {},
  sync = fsyncSync,
  write = writeSync,
}) {
  const hours = { from: minutes(from, "from"), to: minutes(to, "to") };
  const meter = createLevelMeter(rate);
  mkdirSync(folder, { recursive: true });
  const claim = claimFolder(folder);
  const say = (second, text) => {
    const line = `${localTime(Math.floor(second))} ${text}`;
    report(line);
    try {
      appendFileSync(join(folder, "recorder.log"), `${line}\n`);
    } catch (error) {
      report(`recorder.log could not be written: ${error.message}`);
    }
  };
  const files = createFiles({ folder, ...hours, report: say, sync, write });

  const ms = (samples) => (samples * 1000) / rate;
  // Sample `count` of this run of audio is heard at `origin + ms(count)`.
  let origin;
  let count = 0;
  // The second being measured, the sample it ends at, and whether it was measured from its start.
  let second;
  let endsAt;
  let whole;
  // How far the times given have moved in this second, and whether a break has been reported.
  let shift;
  // The part of a move that falls in the next second.
  let carried = 0;
  let inBreak = false;
  let lastAudio;
  let stallReported = false;
  // What is wrong with the input, and the night it was last reported for.
  let fault = null;
  let faultNight = null;

  /** Write a finished second, or report why it has no level. */
  const finish = (result) => {
    const kind = result.invalid ? "invalid" : result.silent ? "silent" : null;
    const night = files.nightAt(result.second);
    if (night !== null && (kind !== fault || (kind && night !== faultNight))) {
      if (kind === "silent")
        say(
          result.second,
          "There is no signal from the microphone, so nothing is recorded. Check microphone permission and the input device.",
        );
      if (kind === "invalid")
        say(result.second, "The audio could not be measured: some samples were not numbers.");
      if (!kind) say(result.second, "The signal is back.");
      fault = kind;
      faultNight = night;
    }
    if (!kind) files.write(result.second, result, (result.second + 1) * 1000);
  };

  const findEnd = () => {
    endsAt = Math.max(count, Math.round(((second + 1) * 1000 - origin) * (rate / 1000)));
  };
  const measure = (next) => {
    second = next;
    shift = carried;
    carried = 0;
    findEnd();
  };
  /** Start afresh at a time: the first second written is the first whole one after settling. */
  const begin = (start) => {
    meter.reset();
    origin = start;
    count = 0;
    whole = false;
    carried = 0;
    measure(Math.ceil((start + SETTLE_MS) / 1000) - 1);
  };

  return {
    add(samples, start) {
      if (!samples.length) return;
      if (!Number.isFinite(start)) throw new RangeError("Audio needs the time it was heard");
      claim.check();
      const expected = origin + ms(count);
      const adrift = start - expected;
      // Audio lost across the end of this second is lost from the next one too.
      const later = Math.max(0, Math.min(adrift, start - (second + 1) * 1000));
      if (origin === undefined) {
        begin(start);
      } else if (
        Math.abs(adrift) > BREAK_MS ||
        (whole && Math.abs(shift + adrift - later) > BREAK_MS)
      ) {
        // Frequent small losses would otherwise fill the log.
        if (!inBreak)
          say(
            start / 1000,
            adrift > 0
              ? "Audio is missing before this time."
              : "The time of the audio went back. The clock may have been set back.",
          );
        inBreak = true;
        begin(start);
      } else {
        // A sound card's clock runs a little fast or slow, so follow the times given.
        shift += adrift - later;
        carried = later;
        origin += adrift;
        findEnd();
      }
      let used = 0;
      while (samples.length - used >= endsAt - count) {
        const take = endsAt - count;
        meter.add(samples.subarray(used, used + take));
        used += take;
        count = endsAt;
        const result = { ...meter.take(), second };
        if (whole) {
          inBreak = false;
          finish(result);
        }
        if (whole && result.invalid) {
          // Bad samples clear the filters, so they must settle again.
          begin(origin + ms(count));
        } else {
          whole = true;
          measure(second + 1);
        }
      }
      meter.add(samples.subarray(used));
      count += samples.length - used;
      lastAudio = origin + ms(count);
      stallReported = false;
      files.syncIfDue(lastAudio);
    },
    tick(now) {
      claim.refresh();
      files.syncIfDue(now);
      if (lastAudio !== undefined && !stallReported && now - lastAudio >= REPORT_STALL_MS) {
        stallReported = true;
        say(lastAudio / 1000, "No audio since this time.");
      }
    },
    end() {
      try {
        files.close();
      } finally {
        claim.release();
      }
    },
  };
}
