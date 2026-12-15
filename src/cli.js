import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderIndex } from "./nights-index.js";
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

const isDirectory = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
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

const args = process.argv.slice(2);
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
if (args.length < 2) {
  console.error("Usage: node src/cli.js <readings.csv or folder>... <out.html>");
  process.exitCode = 2;
} else if (nights) {
  if (existsSync(output) && !isDirectory(output)) {
    console.error(`Output ${output} must be a folder when the input is a parent folder of nights`);
    process.exitCode = 2;
  } else if (nights.some((night) => night.name.toLowerCase() === "index")) {
    console.error("A night folder called \"index\" would clash with the index.html overview: rename it");
    process.exitCode = 2;
  } else {
    mkdirSync(output, { recursive: true });
    const summaries = [];
    for (const night of nights) {
      try {
        const { html, sessions, gaps, period } = buildNight(night.files);
        writeFileSync(join(output, `${night.name}.html`), html);
        summaries.push({ name: night.name, file: `${night.name}.html`, sessions, gaps, period });
      } catch (error) {
        console.error(`${night.name}: ${error.message}`);
        summaries.push({ name: night.name, error: error.message });
        process.exitCode = 1;
      }
    }
    writeFileSync(join(output, "index.html"), renderIndex(summaries));
  }
} else if (inputError) {
  console.error(inputError.message);
  process.exitCode = 1;
} else if (inputs.some((input) => resolve(output) === resolve(input) || isSameFile(input, output))) {
  console.error(`Output must not resolve to ${inputs.length > 1 ? "an" : "the"} input file`);
  process.exitCode = 2;
} else {
  try {
    writeFileSync(output, buildReport(inputs));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
