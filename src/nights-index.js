import { nightBreaks } from "./readings.js";
import { isUncertain, lateLabel, uncertainKey, UNCERTAIN_BADGE } from "./report.js";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

const capital = (text) => text[0].toUpperCase() + text.slice(1);

/**
 * Render an index of nights. Each night is { name, file, sessions, unresolved, gaps, period } or, if it could
 * not be read, { name, error }. Self-contained, with every value escaped.
 */
export function renderIndex(nights, lateHour = 23, lateEndHour = 7) {
  const cell = (value) => `<td>${escapeHtml(value)}</td>`;
  const rows = nights.map((night) => {
    if (night.error !== undefined) {
      return `<tr>${cell(night.name)}<td colspan="6">Not reported: ${escapeHtml(night.error)}</td></tr>`;
    }
    const late = night.sessions.filter((session) => session.lateNight).length;
    const loudest = night.sessions.reduce((best, session) => (best === undefined || session.laeq > best ? session.laeq : best), undefined);
    const long = nightBreaks(night.gaps).length;
    return `<tr><td><a href="${escapeHtml(encodeURIComponent(night.file))}">${escapeHtml(night.name)}</a></td>`
      + `<td class="time">${escapeHtml(night.period.first)}</td><td class="time">${escapeHtml(night.period.last)}</td>`
      + `${cell(night.sessions.length)}${cell(late)}${cell(loudest === undefined ? "—" : loudest.toFixed(1))}`
      + `<td>${[long && '<span class="badge">Several nights?</span>', isUncertain(night) && UNCERTAIN_BADGE].filter(Boolean).join(" ")}</td></tr>`;
  }).join("\n");
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Noise monitoring: nights</title>
<style>
  body { font-family: system-ui, sans-serif; color: #222; background: #fff; margin: 2rem; line-height: 1.5; }
  main { max-width: 90rem; margin: auto; }
  .notice { padding: 1rem; background: #f3f3f3; border-left: 4px solid #666; }
  .table-wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0 2rem; font-variant-numeric: tabular-nums; }
  caption { text-align: left; font-weight: bold; margin-bottom: .5rem; }
  th, td { padding: .6rem; border: 1px solid #ccc; text-align: left; }
  th { background: #f3f3f3; }
  .time, td a { white-space: nowrap; }
  .badge { display: inline-block; background: #E69F00; color: #222; padding: .15rem .5rem; border-radius: .25rem; white-space: nowrap; }
</style>
</head>
<body><main>
<h1>Noise monitoring: nights</h1>
<p class="notice">Levels are relative: readings come from an uncalibrated microphone.</p>
<p><a href="trends.html">Trends across these nights</a></p>
${uncertainKey(nights)}<div class="table-wrap"><table>
<caption>One report per night</caption>
<thead><tr><th scope="col">Night</th><th scope="col">First reading</th><th scope="col">Last reading</th><th scope="col">Music sessions</th><th scope="col">${capital(lateLabel(lateHour, lateEndHour))}</th><th scope="col">Loudest LAeq dB(A)</th><th scope="col">Note</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
</main></body>
</html>
`;
}
