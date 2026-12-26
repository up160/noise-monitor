import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { renderIndex } from "./nights-index.js";
import { renderTrends } from "./trends.js";
import { buildNight, buildReport } from "./build-report.js";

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

const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
const visible = (name) => !name.startsWith(".");

/** The CSV files directly inside a folder, sorted by name, skipping hidden files. */
function csvFiles(folder) {
  return readdirSync(folder)
    .filter((name) => visible(name) && /\.csv$/i.test(name))
    .map((name) => join(folder, name))
    .filter(isFile)
    .sort();
}

/**
 * A parent folder has no CSV files of its own but sub-folders that do: one night each. Returns
 * [{ name, files }] sorted by name, or undefined if the input is not a parent folder.
 */
function nightFolders(input) {
  if (!isDirectory(input) || csvFiles(input).length > 0) return undefined;
  const nights = readdirSync(input)
    .filter((name) => visible(name) && isDirectory(join(input, name)))
    .sort()
    .map((name) => ({ name, files: csvFiles(join(input, name)) }))
    .filter((night) => night.files.length > 0);
  return nights.length > 0 ? nights : undefined;
}

/**
 * Expand each folder argument to the CSV files directly inside it, sorted by name. Hidden files
 * (such as macOS "._" copies) and sub-folders are skipped; other arguments pass through as given.
 */
function expandInputs(inputs) {
  return inputs.flatMap((input) => {
    if (!existsSync(input) || !statSync(input).isDirectory()) return [input];
    const files = csvFiles(input);
    if (files.length === 0) throw new Error(`No CSV files in ${input}`);
    return files;
  });
}

/** An error message for the overview pages, which may be shown to others: file names without their folders. */
const withoutFolders = (message, paths) =>
  paths.reduce((text, path) => text.replaceAll(path, () => basename(path)), message);

/** The hour options: option name, key, default. */
const HOUR_OPTIONS = [
  ["--late-hour", "lateHour", 23],
  ["--late-end-hour", "lateEndHour", 7],
];

/** Pull `--late-hour N` / `--late-end-hour N` (or `=N`) out of the arguments: { rest, lateHour, lateEndHour } or { error }. */
function parseOptions(argv) {
  const rest = [];
  const hours = Object.fromEntries(HOUR_OPTIONS.map(([, key, fallback]) => [key, fallback]));
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const option = HOUR_OPTIONS.find(([name]) => arg === name || arg.startsWith(`${name}=`));
    if (!option) {
      rest.push(arg);
      continue;
    }
    const [name, key] = option;
    const text = arg === name ? argv[++index] : arg.slice(name.length + 1);
    if (!/^\d{1,2}$/.test(text ?? "") || Number(text) > 23)
      return { error: `${name} must be a whole hour from 0 to 23` };
    hours[key] = Number(text);
  }
  if (hours.lateHour === hours.lateEndHour) {
    return {
      error: `--late-hour and --late-end-hour must differ (both are ${hours.lateHour}); late night ends at 07:00 unless --late-end-hour is given`,
    };
  }
  return { rest, ...hours };
}

const parsed = parseOptions(process.argv.slice(2));
const args = parsed.rest ?? [];
const { lateHour, lateEndHour } = parsed;
// One or more readings files or folders of them, then the report: a night may be split across
// several files. A single parent folder of night folders instead writes one report per night
// into the output folder.
const output = args.at(-1);
const nights = args.length === 2 ? nightFolders(args[0]) : undefined;
let inputs = [];
let inputError;
try {
  if (!nights) inputs = expandInputs(args.slice(0, -1));
} catch (error) {
  inputError = error;
}
if (parsed.error) {
  console.error(parsed.error);
  process.exitCode = 2;
} else if (args.length < 2) {
  console.error(
    "Usage: node src/cli.js <readings.csv or folder>... <out.html> [--late-hour H] [--late-end-hour H]",
  );
  process.exitCode = 2;
} else if (nights) {
  if (existsSync(output) && !isDirectory(output)) {
    console.error(`Output ${output} must be a folder when the input is a parent folder of nights`);
    process.exitCode = 2;
  } else if (nights.some((night) => ["index", "trends"].includes(night.name.toLowerCase()))) {
    console.error(
      'A night folder called "index" or "trends" would clash with the overview pages: rename it',
    );
    process.exitCode = 2;
  } else {
    mkdirSync(output, { recursive: true });
    const summaries = [];
    for (const night of nights) {
      const report = join(output, `${night.name}.html`);
      let built = false;
      try {
        const { html, sessions, unresolved, gaps, period, cutFiles } = buildNight(night.files, {
          lateHour,
          lateEndHour,
        });
        built = true;
        writeFileSync(report, html);
        summaries.push({
          name: night.name,
          file: `${night.name}.html`,
          sessions,
          unresolved,
          gaps,
          period,
          cutFiles,
        });
      } catch (error) {
        console.error(`${night.name}: ${error.message}`);
        const reason = withoutFolders(error.message, [...night.files, report]);
        // With one input file, a "Line N" error does not say which file it is about.
        const file = basename(night.files[0]);
        const unnamed = !built && night.files.length === 1 && !reason.includes(file);
        summaries.push({ name: night.name, error: unnamed ? `${file}: ${reason}` : reason });
        process.exitCode = 1;
      }
    }
    writeFileSync(join(output, "index.html"), renderIndex(summaries, lateHour, lateEndHour));
    writeFileSync(join(output, "trends.html"), renderTrends(summaries, lateHour, lateEndHour));
  }
} else if (inputError) {
  console.error(inputError.message);
  process.exitCode = 1;
} else if (
  inputs.some((input) => resolve(output) === resolve(input) || isSameFile(input, output))
) {
  console.error(`Output must not resolve to ${inputs.length > 1 ? "an" : "the"} input file`);
  process.exitCode = 2;
} else {
  try {
    writeFileSync(output, buildReport(inputs, { lateHour, lateEndHour }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
