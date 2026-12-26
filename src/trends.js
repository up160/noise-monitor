import { escapeHtml } from "./escape-html.js";
import { badgeKeys, lateLabel, nightBadges } from "./report.js";

const BADGE_STYLE =
  "  .badge { display: inline-block; background: #E69F00; color: #222; padding: .15rem .5rem; border-radius: .25rem; white-space: nowrap; }\n";

const capital = (text) => text[0].toUpperCase() + text.slice(1);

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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "23 Oct" from the date at the start of a timestamp as written, or undefined. */
export function shortDate(timestamp) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(String(timestamp ?? ""));
  return match && Number(match[2]) >= 1 && Number(match[2]) <= 12
    ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]}`
    : undefined;
}

/** Order nights by the instant of their first reading; unreadable periods go last, by name. */
export function chronological(nights) {
  const start = (night) => Date.parse(night.period?.first);
  return [...nights].sort((a, b) => {
    const [x, y] = [start(a), start(b)];
    if (Number.isNaN(x) || Number.isNaN(y))
      return Number.isNaN(x) - Number.isNaN(y) || a.name.localeCompare(b.name);
    return x - y || a.name.localeCompare(b.name);
  });
}

/**
 * A bar chart as inline SVG. `values` are numbers or undefined (no bar). Bars start from zero,
 * or from a round number below the lowest value when that is negative.
 */
function barChart(title, labels, values, unit, scaleText) {
  const width = 640;
  const left = 8;
  const barArea = width - left * 2;
  const step = barArea / Math.max(values.length, 1);
  const barWidth = Math.max(Math.min(step * 0.7, 60), 2);
  const height = 190;
  const top = 6;
  const base = height - 24;
  // Label every nth bar so labels, about 80 units wide, never overlap.
  const every = Math.max(Math.ceil(80 / step), 1);
  const known = values.filter((value) => value !== undefined);
  const lowest = Math.min(...known, 0);
  // At least 1 below the lowest value, so that its bar can still be seen.
  const bottom = lowest < 0 ? Math.floor((lowest - 1) / 10) * 10 : 0;
  const highest = Math.max(...known, bottom);
  const max = highest > bottom ? highest : bottom + 1;
  const bars = values
    .map((value, index) => {
      const x = left + index * step + (step - barWidth) / 2;
      // A label is at most about 10 units wide per character; keep the end ones inside the chart.
      const half = String(labels[index]).length * 5;
      const labelX = Math.max(Math.min(x + barWidth / 2, width - half), half);
      const label =
        index % every === 0
          ? `<text x="${labelX.toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="18" fill="#222">${escapeHtml(labels[index])}</text>`
          : "";
      if (value === undefined) {
        return `${label}<text x="${(x + barWidth / 2).toFixed(1)}" y="${base - 4}" text-anchor="middle" font-size="14">–</text>`;
      }
      const h = Math.max(((value - bottom) / (max - bottom)) * (base - top), 1);
      return (
        `${label}<rect x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" fill="#0072B2">` +
        `<title>${escapeHtml(`${labels[index]}: ${value.toFixed(1)} ${unit}`)}</title></rect>`
      );
    })
    .join("");
  return (
    `<figure><figcaption>${escapeHtml(`${title} (${scaleText(bottom.toFixed(1), max.toFixed(1))} ${unit})`)}</figcaption>` +
    `<svg role="img" aria-label="${escapeHtml(`${title}; the table above gives each value`)}" viewBox="0 0 ${width} ${height}">${bars}</svg></figure>`
  );
}

/**
 * Render a trend page. Nights are { name, file, sessions, unresolved, gaps, period, cutFiles } or { name, error }, in
 * the order to show. Self-contained, with every value escaped.
 */
export function renderTrends(nights, lateHour = 23, lateEndHour = 7) {
  const cell = (value) => `<td>${escapeHtml(value)}</td>`;
  const ordered = [
    ...chronological(nights.filter((night) => night.error === undefined)),
    ...nights.filter((night) => night.error !== undefined),
  ];
  const read = ordered
    .filter((night) => night.error === undefined)
    .map((night) => ({ night, ...nightFigures(night) }));
  const dateOf = (night) => shortDate(night.period?.first) ?? night.name;
  const rows = ordered
    .map((night) => {
      if (night.error !== undefined) {
        return `<tr>${cell(night.name)}<td colspan="5">Not reported: ${escapeHtml(night.error)}</td></tr>`;
      }
      const figures = nightFigures(night);
      return (
        `<tr><td><a href="${escapeHtml(encodeURIComponent(night.file))}">${escapeHtml(night.name)}</a>${nightBadges(
          night,
        )
          .map((badge) => ` ${badge}`)
          .join("")}</td>` +
        `<td class="date">${escapeHtml(dateOf(night))}</td>${cell(figures.sessions)}${cell((figures.musicSeconds / 60).toFixed(1))}${cell(figures.late)}` +
        `${cell(figures.loudest === undefined ? "—" : figures.loudest.toFixed(1))}</tr>`
      );
    })
    .join("\n");
  const labels = read.map(({ night }) => dateOf(night));
  const charts = read.length
    ? barChart(
        "Music minutes per night",
        labels,
        read.map((item) => item.musicSeconds / 60),
        "min",
        (_, top) => `top of scale ${top}`,
      ) +
      barChart(
        "Loudest session LAeq per night, dB(A)",
        labels,
        read.map((item) => item.loudest),
        "dB(A)",
        (bottom, top) => `scale from ${bottom} to ${top}`,
      )
    : "";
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
  td a, td.date { white-space: nowrap; }
${badgeKeys(nights) && BADGE_STYLE}</style>
</head>
<body><main>
<h1>Noise monitoring: trends</h1>
<p class="notice">Levels are relative: readings come from an uncalibrated microphone. Nights are in date order, by the first reading of each; compare them only if the microphone stayed in the same place.</p>
<p><a href="index.html">Back to the list of nights</a></p>
${badgeKeys(nights)}<div class="table-wrap"><table>
<caption>Music per night</caption>
<thead><tr><th scope="col">Night</th><th scope="col">Date</th><th scope="col">Music sessions</th><th scope="col">Music minutes</th><th scope="col">${escapeHtml(capital(lateLabel(lateHour, lateEndHour)))}</th><th scope="col">Loudest LAeq dB(A)</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
${charts}
</main></body>
</html>
`;
}
