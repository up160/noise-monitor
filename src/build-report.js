import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { readingsClock } from "./local-time.js";
import { mergeReadings, parseReadings, readingGaps } from "./readings.js";
import { windowLevels } from "./windows.js";
import { analyseSessions } from "./sessions.js";
import { renderReport } from "./report.js";

/** Read the CSV files of one night and join them: { html, sessions, unresolved, gaps, period }. Throws on bad input. */
export function buildNight(inputs, { lateHour = 23, lateEndHour = 7 } = {}) {
  const files = inputs.map((input) => {
    try {
      return { name: input, readings: parseReadings(readFileSync(input, "utf8")) };
    } catch (error) {
      // With several inputs, say which file a "Line N" or read error belongs to.
      if (inputs.length > 1) error.message = `${input}: ${error.message}`;
      throw error;
    }
  });
  const readings = mergeReadings(files);
  // An empty report would read as a quiet night, so input without readings gets none.
  if (readings.length === 0) {
    throw new Error(`No readings: the ${inputs.length > 1 ? "files have headers" : "file has a header"} but no rows`);
  }
  const { sessions, unresolved } = analyseSessions(readings, { lateNightStartHour: lateHour, lateNightEndHour: lateEndHour });
  const period = { first: readings[0].timestamp, last: readings.at(-1).timestamp };
  const gaps = readingGaps(readings, files.length > 1
    ? files.map((file) => ({ name: basename(file.name), readings: file.readings })) : undefined);
  const html = renderReport({
    sessions,
    unresolved,
    lateHour,
    lateEndHour,
    windows: windowLevels(readings),
    clockChanges: readingsClock(readings).changes,
    // With several files, each gap names the file or files it falls in or between.
    gaps,
    period,
    source: inputs.map((input) => basename(input)),
    calibrated: false,
  });
  return { html, sessions, unresolved, gaps, period };
}

/** Read the CSV files of one night, join them and return the report HTML. Throws on bad input. */
export function buildReport(inputs, options) {
  return buildNight(inputs, options).html;
}
