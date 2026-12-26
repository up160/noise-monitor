import { escapeHtml } from "./escape-html.js";
import { nightBreaks } from "./readings.js";

const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;

/** Escape prose, keeping each ISO timestamp on one line without changing its text. */
function prose(value) {
  return escapeHtml(value).replace(TIMESTAMP, '<span class="time">$&</span>');
}

/** Keep only the file name, so a caller's full path never reaches a report shared with others. */
function fileName(path) {
  return String(path).split(/[\\/]/).at(-1);
}

/** "Source: a.csv", or "Sources: a.csv, b.csv" for a night joined from several files. */
function sourceLine(source) {
  const names = [].concat(source).map(fileName);
  return `${names.length > 1 ? "Sources" : "Source"}: ${names.join(", ")}`;
}

function duration(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours ? `${hours} h ` : ""}${minutes} min ${seconds % 60} s`;
}

/** "23:00" for 23. */
export const hourLabel = (hour) => `${String(hour).padStart(2, "0")}:00`;

/** "after 23:00", or "between 23:00 and 05:00" when late night does not end at 07:00. */
export const lateLabel = (start, end = 7) =>
  end === 7 ? `after ${hourLabel(start)}` : `between ${hourLabel(start)} and ${hourLabel(end)}`;

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Whether a night's totals rest on something its report explains as uncertain: a session's start,
 * a session that may be longer, or raised levels that were not counted.
 */
export const isUncertain = ({ sessions, unresolved = [] }) =>
  unresolved.length > 0 || sessions.some((session) => session.uncertainStart || session.mayRun);

/** The badge and its explanation on the overview pages. */
const UNCERTAIN_BADGE = '<span class="badge">Uncertain</span>';
const uncertainKey = (nights) =>
  nights.some((night) => night.error === undefined && isUncertain(night))
    ? "<p>Nights marked “Uncertain” may have had more or less music than their figures show. Open the night’s report for the reason.</p>\n"
    : "";

/** Whether a crash or power cut left one of the night's files cut short, and how the overview pages say so. */
const isCut = ({ cutFiles = [] }) => cutFiles.length > 0;
const CUT_BADGE = '<span class="badge">File cut short</span>';
const cutKey = (nights) =>
  nights.some((night) => night.error === undefined && isCut(night))
    ? "<p>Nights marked “File cut short” have a readings file that may have been cut short, as by a power cut. Open the night’s report for what was left out.</p>\n"
    : "";

/** The badges for a night's doubts, and the explanations of those that a page's nights have. */
export const nightBadges = (night) =>
  [isUncertain(night) && UNCERTAIN_BADGE, isCut(night) && CUT_BADGE].filter(Boolean);
export const badgeKeys = (nights) => uncertainKey(nights) + cutKey(nights);

const CUT = {
  row: "has no line break after its last row, so that row was left out in case it was cut short",
  header: "ends partway through its header, so it holds no readings",
  rows: "stops right after its header, so it holds no readings",
  empty: "is empty, so it holds no readings",
};

/** Headline figures from the same sessions, windows and gaps the tables show. */
function summary({ sessions, unresolved, windows, gaps, period, lateHour = 23, lateEndHour = 7 }) {
  const recorded = windows.reduce((total, window) => total + (Number(window.count) || 0), 0);
  const missing = gaps.reduce((total, gap) => total + gap.missingSeconds, 0);
  const music = sessions.reduce((total, session) => total + session.durationSeconds, 0);
  const late = sessions.filter((session) => session.lateNight).length;
  // Loudest by energy average; ties go to the higher LAmax, then the earlier session.
  const loudest = sessions.reduce(
    (best, session) =>
      !best ||
      session.laeq > best.laeq ||
      (session.laeq === best.laeq && session.lamax > best.lamax)
        ? session
        : best,
    undefined,
  );
  const level = (value) => (typeof value === "number" ? value.toFixed(1) : value);
  return [
    // As written in the data, so each end is in its own offset across a clock change.
    ...(period
      ? [["Recording period", `${period.first} to ${period.last} (first and last readings)`]]
      : []),
    ["Time recorded", duration(recorded)],
    [
      "Time missing",
      gaps.length ? `${duration(missing)} in ${plural(gaps.length, "gap")}` : "None",
    ],
    [
      "Music sessions",
      (sessions.length ? `${sessions.length}, ${duration(music)} in total` : "None detected") +
        (isUncertain({ sessions, unresolved })
          ? " (uncertain: see the notes under “Music sessions”)"
          : ""),
    ],
    [
      `Running ${lateLabel(lateHour, lateEndHour)}`,
      sessions.length ? plural(late, "session") : "—",
    ],
    [
      "Loudest session",
      loudest
        ? `LAeq ${level(loudest.laeq)} dB(A), LAmax ${level(loudest.lamax)} dB(A), starting ${loudest.start}`
        : "—",
    ],
  ];
}

const RAISED = {
  "recording start": "the level was already raised when recording began",
  gap: "the level was already raised when recording resumed after a gap",
  "short break":
    "it carries on from an earlier uncertain session, with too little quiet between them",
};

/** Why a session's start is uncertain, and what the stricter rule would give. */
function uncertainNote({ from, laterStart }) {
  return (
    `Start uncertain: ${RAISED[from]}. Judged only against the levels before it, this session would ` +
    `${laterStart === null ? "not be counted" : `start at ${laterStart}`}.`
  );
}

const widerNote = ({ start, end }) =>
  `May be longer: judged against the quiet after it, this session would run from ${start} to ${end}.`;

/** Render a self-contained report with escaped text, no external resources and no source path. */
export function renderReport({
  sessions,
  unresolved = [],
  windows,
  gaps = [],
  clockChanges = [],
  cutFiles = [],
  period,
  lateHour = 23,
  lateEndHour = 7,
  source,
  calibrated,
}) {
  const clockNotes = clockChanges
    .map(
      (change) =>
        `<p class="notice">${prose(
          `Clocks changed from ${change.from} to ${change.to}: the last reading at ${change.from} was ${change.lastBefore} ` +
            `and the first at ${change.to} was ${change.firstAfter}. Times are shown in the offset in force at each moment.`,
        )}</p>\n`,
    )
    .join("");
  const breaks = nightBreaks(gaps);
  const mixedNote = breaks.length
    ? `<p class="notice">${prose(
        `Warning: these readings look like ${breaks.length + 1} separate nights, not one. ` +
          `${breaks.map((gap) => `Nothing was recorded for ${duration(gap.missingSeconds)} between ${gap.before} and ${gap.after}`).join("; ")}. ` +
          "Levels, windows and sessions below are mixed across them; report each night from its own folder, " +
          "or give a parent folder of night folders.",
      )}</p>\n`
    : "";
  const cutNotes = cutFiles
    .map(
      ({ name, cut }) =>
        `<p class="notice">${escapeHtml(
          `${fileName(name)} ${CUT[cut]}. This can happen after a crash or a power cut.`,
        )}</p>\n`,
    )
    .join("");
  const cell = (value) => `<td>${escapeHtml(value)}</td>`;
  const level = (value) =>
    cell(value === null ? "—" : typeof value === "number" ? value.toFixed(1) : value);
  const sessionRows = sessions
    .map(
      (session) =>
        `<tr>${cell(session.start)}${cell(session.end)}${cell(duration(session.durationSeconds))}${level(session.laeq)}${level(session.lamax)}<td>${session.lateNight ? '<span class="badge">Late night</span>' : ""}${[
          session.uncertainStart && uncertainNote(session.uncertainStart),
          session.mayRun && widerNote(session.mayRun),
        ]
          .filter(Boolean)
          .map((note) => `<div style="white-space: normal; min-width: 18rem">${prose(note)}</div>`)
          .join("")}</td></tr>`,
    )
    .join("\n");
  const unresolvedNotes = unresolved
    .map(
      ({ start, end, toEnd, partlyCounted }) =>
        `<p class="notice">${prose(
          `Possible music not counted: the level was raised from ${start}, when recording resumed after a long gap, ` +
            `to ${toEnd ? "the end of the recording" : `${end}, when the next long gap began`}, with too little quiet to compare it with.` +
            (partlyCounted ? " Only the louder parts listed below were counted." : ""),
        )}</p>\n`,
    )
    .join("");
  // A "Files" column only when the night was joined from several files.
  const gapFiles = gaps.some((gap) => gap.beforeFile !== undefined || gap.afterFile !== undefined);
  const filesCell = (gap) => {
    const [before, after] = [gap.beforeFile, gap.afterFile].map((name) =>
      name === undefined ? "—" : fileName(name),
    );
    return cell(before === after ? before : `${before} → ${after}`);
  };
  const gapRows = gaps
    .map(
      (gap) =>
        `<tr>${cell(gap.before)}${cell(gap.after)}${cell(duration(gap.missingSeconds))}${gapFiles ? filesCell(gap) : ""}</tr>`,
    )
    .join("\n");
  const summaryRows = summary({
    sessions,
    unresolved,
    windows,
    gaps,
    period,
    lateHour,
    lateEndHour,
  })
    .map(([term, value]) => `<dt>${escapeHtml(term)}</dt><dd>${prose(value)}</dd>`)
    .join("\n");
  const windowRows = windows
    .map(
      (window) =>
        `<tr>${cell(window.start)}${cell(window.end)}${cell(window.count)}${level(window.laeq)}${level(window.lamax)}${level(window.la90)}${cell(window.complete ? "" : "Incomplete")}</tr>`,
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Noise monitoring report</title>
<style>
  body { font-family: system-ui, sans-serif; color: #222; background: #fff; margin: 2rem; line-height: 1.5; }
  main { max-width: 90rem; margin: auto; }
  h1, h2 { line-height: 1.2; }
  .notice { padding: 1rem; background: #f3f3f3; border-left: 4px solid #666; }
  .table-wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0 2rem; font-variant-numeric: tabular-nums; }
  caption { text-align: left; font-weight: bold; margin-bottom: .5rem; }
  th, td { padding: .6rem; border: 1px solid #ccc; text-align: left; }
  th { background: #f3f3f3; }
  /* Timestamps break at their hyphens otherwise; tables scroll inside .table-wrap instead. */
  .time { white-space: nowrap; }
  @media screen { td { white-space: nowrap; } }
  .summary { display: grid; grid-template-columns: max-content 1fr; gap: .4rem 1.5rem; margin: 1rem 0 2rem; }
  .summary dt { font-weight: bold; }
  .summary dd { margin: 0; overflow-wrap: break-word; }
  @media (max-width: 40rem) { .summary { grid-template-columns: 1fr; gap: 0; } .summary dd { margin-bottom: .6rem; } }
  .badge { display: inline-block; background: #E69F00; color: #222; padding: .15rem .5rem; border-radius: .25rem; white-space: nowrap; }
  @media print { body { margin: 0; font-size: 10pt; } .table-wrap { overflow: visible; } tr { break-inside: avoid; } }
</style>
</head>
<body><main>
<h1>Noise monitoring report</h1>
<p>${escapeHtml(sourceLine(source))}</p>
<p class="notice">${escapeHtml(
    calibrated === true
      ? "Levels are from a calibrated microphone."
      : "Levels are relative: readings come from an uncalibrated microphone.",
  )}</p>
${mixedNote}${clockNotes}${cutNotes}<h2>Summary</h2>
<dl class="summary">
${summaryRows}
</dl>
<h2>Music sessions</h2>
${sessions.length ? "" : "<p>No music sessions detected. If music played through the whole recording, with no quiet part to compare it with, it would not be detected.</p>"}
${unresolvedNotes}<div class="table-wrap"><table>
<caption>Detected music sessions</caption>
<thead><tr><th scope="col">Start</th><th scope="col">End (exclusive)</th><th scope="col">Duration</th><th scope="col">LAeq dB(A)</th><th scope="col">LAmax dB(A)</th><th scope="col">Note</th></tr></thead>
<tbody>${sessionRows}</tbody>
</table></div>
<h2>Recording gaps</h2>
${
  gaps.length
    ? `<div class="table-wrap"><table>
<caption>Gaps between readings (nothing was recorded)</caption>
<thead><tr><th scope="col">Last reading before</th><th scope="col">Next reading after</th><th scope="col">Missing</th>${gapFiles ? '<th scope="col">Files</th>' : ""}</tr></thead>
<tbody>${gapRows}</tbody>
</table></div>`
    : "<p>No recording gaps.</p>"
}
<h2>15-minute windows</h2>
<div class="table-wrap"><table>
<caption>Window levels (— means no readings)</caption>
<thead><tr><th scope="col">Start</th><th scope="col">End (exclusive)</th><th scope="col">Readings</th><th scope="col">LAeq dB(A)</th><th scope="col">LAmax dB(A)</th><th scope="col">LA90 dB(A)</th><th scope="col">Note</th></tr></thead>
<tbody>${windowRows}</tbody>
</table></div>
</main></body>
</html>`;
}
