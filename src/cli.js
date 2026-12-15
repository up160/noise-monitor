import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { readingsClock } from "./local-time.js";
import { mergeReadings, parseReadings, readingGaps } from "./readings.js";
import { windowLevels } from "./windows.js";
import { detectSessions } from "./sessions.js";
import { renderReport } from "./report.js";

function isSameFile(input, output) {
  if (!existsSync(output)) return false;
  try {
    const inputStat = statSync(input);
    const outputStat = statSync(output);
    return inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino;
  } catch {
    return false;
  }
}

const args = process.argv.slice(2);
// One or more readings files, then the report: a night may be split across several files.
const inputs = args.slice(0, -1);
const output = args.at(-1);
if (args.length < 2) {
  console.error("Usage: node src/cli.js <readings.csv>... <out.html>");
  process.exitCode = 2;
} else if (inputs.some((input) => resolve(output) === resolve(input) || isSameFile(input, output))) {
  console.error(`Output must not resolve to ${inputs.length > 1 ? "an" : "the"} input file`);
  process.exitCode = 2;
} else {
  try {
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
    const windows = windowLevels(readings);
    const sessions = detectSessions(readings);
    writeFileSync(output, renderReport({
      sessions, windows, clockChanges: readingsClock(readings).changes,
      // With several files, each gap names the file or files it falls in or between.
      gaps: readingGaps(readings, files.length > 1
        ? files.map((file) => ({ name: basename(file.name), readings: file.readings })) : undefined),
      period: { first: readings[0].timestamp, last: readings.at(-1).timestamp },
      source: inputs.map((input) => basename(input)), calibrated: false,
    }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
