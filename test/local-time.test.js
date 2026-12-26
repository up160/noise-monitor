import assert from "node:assert/strict";
import test from "node:test";
import { readingsOffset } from "../src/local-time.js";
import { parseReadings } from "../src/readings.js";
import { detectSessions } from "../src/sessions.js";
import { windowLevels } from "../src/windows.js";

test("reads Z, positive and negative offsets as text and seconds east of UTC", () => {
  for (const [timestamp, text, seconds] of [
    ["2026-10-23T19:00:00Z", "Z", 0],
    ["2026-06-01T19:00:00+01:00", "+01:00", 3600],
    ["2026-06-01T19:00:00-03:30", "-03:30", -12600],
    ["2026-06-01T19:00:00.25+05:45", "+05:45", 20700],
  ]) {
    const offset = readingsOffset(timestamp);
    assert.deepEqual([offset.text, offset.seconds], [text, seconds], timestamp);
  }
});

test("formats whole and fractional epoch seconds as local time in the reading's offset", () => {
  const epoch = Date.UTC(2026, 5, 1, 18, 0, 0) / 1000;
  assert.equal(
    readingsOffset("2026-06-01T19:00:00+01:00").format(epoch),
    "2026-06-01T19:00:00+01:00",
  );
  assert.equal(
    readingsOffset("2026-06-01T14:30:00-03:30").format(epoch),
    "2026-06-01T14:30:00-03:30",
  );
  assert.equal(readingsOffset("2026-06-01T18:00:00Z").format(epoch), "2026-06-01T18:00:00Z");
  assert.equal(
    readingsOffset("2026-06-01T19:00:00+01:00").format(epoch + 0.5),
    "2026-06-01T19:00:00.500+01:00",
  );
});

test("windows and sessions label times the same way for the same offset", () => {
  const rows = Array.from({ length: 900 }, (_, i) => {
    const time = new Date(Date.UTC(2026, 5, 1, 20, 0, i)).toISOString().replace(".000Z", "-01:00");
    return `${time},${i >= 300 && i < 600 ? 70 : 40},${i >= 300 && i < 600 ? 70 : 40},40`;
  });
  const readings = parseReadings(`timestamp,dba,band63,band125\n${rows.join("\n")}\n`);
  const [window] = windowLevels(readings);
  const [session] = detectSessions(readings);
  assert.equal(window.start, "2026-06-01T20:00:00-01:00");
  assert.equal(session.start, "2026-06-01T20:05:00-01:00");
  assert.equal(session.end, "2026-06-01T20:10:00-01:00");
});
