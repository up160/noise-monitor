import { hourLabel } from "./report.js";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

/** Per-night figures from detected sessions. */
export function nightFigures(night) {
  const music = night.sessions.reduce((total, session) => total + session.durationSeconds, 0);
  const levels = night.sessions.map((session) => session.laeq);
  return {
    sessions: night.sessions.length,
    musicSeconds: music,
    late: night.sessions.filter((session) => session.lateNight).length,
    loudest: levels.length ? Math.max(...levels) : undefined,
  };
}

/** A horizontal-axis bar chart as inline SVG. `values` are numbers or undefined (no bar). */
function barChart(title, labels, values, unit) {
  const width = 640;
  const left = 8;
  const barArea = width - left * 2;
  const step = barArea / Math.max(values.length, 1);
  const barWidth = Math.max(Math.min(step * 0.7, 60), 2);
  const height = 160;
  const top = 6;
  const base = height - 4;
  const max = Math.max(...values.filter((value) => value !== undefined), 0) || 1;
  const bars = values.map((value, index) => {
    const x = left + index * step + (step - barWidth) / 2;
    if (value === undefined) {
      return `<text x="${(x + barWidth / 2).toFixed(1)}" y="${base - 4}" text-anchor="middle" font-size="10">–</text>`;
    }
    const h = Math.max((value / max) * (base - top), 1);
    return `<rect x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" fill="#0072B2">`
      + `<title>${escapeHtml(`${labels[index]}: ${value.toFixed(1)} ${unit}`)}</title></rect>`;
  }).join("");
  return `<figure><figcaption>${escapeHtml(`${title} (top of scale ${max.toFixed(1)} ${unit})`)}</figcaption>`
    + `<svg role="img" aria-label="${escapeHtml(`${title}; the table above gives each value`)}" viewBox="0 0 ${width} ${height}">${bars}</svg></figure>`;
}

/**
 * Render a trend page. Nights are { name, file, sessions, gaps, period } or { name, error }, in
 * the order to show. Self-contained, with every value escaped.
 */
export function renderTrends(nights, lateHour = 23) {
  const cell = (value) => `<td>${escapeHtml(value)}</td>`;
  const read = nights.filter((night) => night.error === undefined).map((night) => ({ night, ...nightFigures(night) }));
  const rows = nights.map((night) => {
    if (night.error !== undefined) {
      return `<tr>${cell(night.name)}<td colspan="4">Not reported: ${escapeHtml(night.error)}</td></tr>`;
    }
    const figures = nightFigures(night);
    return `<tr><td><a href="${escapeHtml(encodeURIComponent(night.file))}">${escapeHtml(night.name)}</a></td>`
      + `${cell(figures.sessions)}${cell((figures.musicSeconds / 60).toFixed(1))}${cell(figures.late)}`
      + `${cell(figures.loudest === undefined ? "—" : figures.loudest.toFixed(1))}</tr>`;
  }).join("\n");
  const labels = read.map(({ night }) => night.name);
  const charts = read.length ? barChart("Music minutes per night", labels, read.map((item) => item.musicSeconds / 60), "min")
    + barChart("Loudest session LAeq per night, dB(A)", labels, read.map((item) => item.loudest), "dB(A)") : "";
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Noise monitoring: trends</title>
<style>
  body { font-family: system-ui, sans-serif; color: #222; background: #fff; margin: 2rem; line-height: 1.5; }
  main { max-width: 90rem; margin: auto; }
  .notice { padding: 1rem; background: #f3f3f3; border-left: 4px solid #666; }
  .table-wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0 2rem; font-variant-numeric: tabular-nums; }
  caption { text-align: left; font-weight: bold; margin-bottom: .5rem; }
  th, td { padding: .6rem; border: 1px solid #ccc; text-align: left; }
  th { background: #f3f3f3; }
  figure { margin: 1rem 0; max-width: 40rem; }
  figcaption { font-weight: bold; }
  svg { display: block; width: 100%; height: auto; }
  td a { white-space: nowrap; }
</style>
</head>
<body><main>
<h1>Noise monitoring: trends</h1>
<p class="notice">Levels are relative: readings come from an uncalibrated microphone. Nights are in folder-name order; compare them only if the microphone stayed in the same place.</p>
<p><a href="index.html">Back to the list of nights</a></p>
<div class="table-wrap"><table>
<caption>Music per night</caption>
<thead><tr><th scope="col">Night</th><th scope="col">Music sessions</th><th scope="col">Music minutes</th><th scope="col">After ${escapeHtml(hourLabel(lateHour))}</th><th scope="col">Loudest LAeq dB(A)</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
${charts}
</main></body>
</html>
`;
}
