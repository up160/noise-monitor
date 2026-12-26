import assert from "node:assert/strict";
import test from "node:test";
import { chronological, nightFigures, renderTrends, shortDate } from "../src/trends.js";

const night = (name, sessions) => ({ name, file: `${name}.html`, sessions, gaps: [], period: {} });
const session = (durationSeconds, laeq, lateNight = false) => ({
  durationSeconds,
  laeq,
  lateNight,
});

test("night figures total the sessions and pick the loudest", () => {
  assert.deepEqual(nightFigures(night("a", [session(600, 50), session(1800, 62.5, true)])), {
    sessions: 2,
    musicSeconds: 2400,
    late: 1,
    loudest: 62.5,
  });
  assert.equal(nightFigures(night("a", [])).loudest, undefined);
});

test("the page has a table, two accessible charts and the relative-level notice", () => {
  const html = renderTrends(
    [night("n1", [session(1200, 55)]), night("n2", []), { name: "n3", error: "bad" }],
    22,
  );
  assert.match(
    html,
    /<a href="n1\.html">n1<\/a><\/td><td class="date">n1<\/td><td>1<\/td><td>20\.0<\/td><td>0<\/td><td>55\.0<\/td>/,
  );
  assert.match(html, /<td class="date">n2<\/td><td>0<\/td><td>0\.0<\/td><td>0<\/td><td>—<\/td>/);
  assert.match(html, /Not reported: bad/);
  assert.match(html, /After 22:00/);
  assert.equal(html.match(/<svg role="img" aria-label="[^"]+the table above/g).length, 2);
  assert.match(html, /uncalibrated/);
  assert.doesNotMatch(html, /fill="#?(red|green)/i);
});

test("with no readable night there are no charts, and text is escaped", () => {
  const html = renderTrends([{ name: "<x>", error: "<script>" }]);
  assert.doesNotMatch(html, /<svg/);
  assert.match(html, /&lt;x&gt;/);
  assert.doesNotMatch(html, /<script>|<x>/);
});

test("charts keep their aspect ratio and carry their title outside the SVG", () => {
  const html = renderTrends([night("n1", [session(1200, 55)])]);
  assert.doesNotMatch(html, /preserveAspectRatio/);
  assert.match(
    html,
    /<figcaption>Music minutes per night \(top of scale 20\.0 min\)<\/figcaption>/,
  );
  assert.doesNotMatch(html, /<text[^>]*>Music minutes/);
});

const dated = (name, first) => ({ ...night(name, [session(600, 50)]), period: { first } });

test("short dates are read as written, and unreadable ones are undefined", () => {
  assert.equal(shortDate("2026-10-03T19:00:00+01:00"), "3 Oct");
  assert.equal(shortDate("2026-13-03T19:00:00Z"), undefined);
  assert.equal(shortDate(undefined), undefined);
  assert.equal(shortDate("x"), undefined);
});

test("nights are ordered by first reading, not name, with unreadable periods last", () => {
  const order = chronological([
    dated("a", "2026-10-25T00:30:00+01:00"),
    night("z", []),
    dated("b", "2026-10-23T19:00:00+00:00"),
    night("y", []),
  ]).map((entry) => entry.name);
  assert.deepEqual(order, ["b", "a", "y", "z"]);
});

test("the table and chart axis show each night's date in date order", () => {
  const html = renderTrends([
    dated("b-late", "2026-10-25T19:00:00+00:00"),
    dated("a-early", "2026-10-02T19:00:00+00:00"),
  ]);
  assert.ok(html.indexOf("a-early.html") < html.indexOf("b-late.html"));
  assert.match(html, /<td class="date">2 Oct<\/td>/);
  assert.match(html, /<text[^>]*>2 Oct<\/text>[\s\S]*<text[^>]*>25 Oct<\/text>/);
});

test("many nights thin the axis labels instead of overlapping them", () => {
  const many = Array.from({ length: 60 }, (_, index) =>
    dated(`n${index}`, `2026-10-${String((index % 28) + 1).padStart(2, "0")}T19:00:00+00:00`),
  );
  const chart = renderTrends(many).split("<figure>")[1];
  const labels = chart.match(/<text/g).length;
  assert.ok(labels < 60 && labels > 3, labels);
});

const chart = (nights, index) => renderTrends(nights).split("<figure>")[index + 1];
const heights = (svg) =>
  [...svg.matchAll(/<rect[^>]* height="([\d.]+)"/g)].map(([, height]) => Number(height));

test("negative levels draw bars that show the difference, and the caption gives both ends of the scale", () => {
  const levels = chart([night("n1", [session(600, -45)]), night("n2", [session(600, -25)])], 1);
  const [quieter, louder] = heights(levels);
  assert.match(levels, /\(scale from -50\.0 to -25\.0 dB\(A\)\)<\/figcaption>/);
  assert.equal(louder, 160);
  assert.equal(quieter, 32);
  // Negative and positive nights share one scale, in order, each bar visible.
  const mixed = heights(
    chart(
      [-40, -10, 0, 12].map((level) => night("n", [session(600, level)])),
      1,
    ),
  );
  assert.deepEqual(
    mixed,
    [...mixed].sort((a, b) => a - b),
  );
  assert.equal(new Set(mixed).size, 4);
  assert.ok(mixed[0] > 1);
});

test("levels that are not negative, and music minutes, still start from zero", () => {
  const nights = [night("n1", [session(600, 30)]), night("n2", [session(1200, 60)])];
  assert.match(chart(nights, 1), /\(scale from 0\.0 to 60\.0 dB\(A\)\)/);
  assert.deepEqual(heights(chart(nights, 1)), [80, 160]);
  const negative = [night("n1", [session(600, -45)]), night("n2", [session(1200, -25)])];
  assert.deepEqual(heights(chart(negative, 0)), [80, 160]);
});

test("a night with no sessions shows a dash among negative levels, not a bar", () => {
  const levels = chart([night("n1", [session(600, -45)]), night("n2", [])], 1);
  assert.equal(heights(levels).length, 1);
  assert.match(levels, />–<\/text>/);
  assert.doesNotMatch(chart([night("n1", []), night("n2", [])], 1), /<rect|NaN|Infinity/);
});

for (const count of [1, 17, 30, 60]) {
  test(`with ${count} night(s) every date label lies inside the chart and clear of the next`, () => {
    const nights = Array.from({ length: count }, (_, index) =>
      dated(`n${index}`, new Date(Date.UTC(2026, 9, 10 + index, 19)).toISOString()),
    );
    const labels = [
      ...chart(nights, 0).matchAll(/<text x="([\d.]+)"[^>]*font-size="18"[^>]*>([^<]+)</g),
    ]
      // A browser draws "10 Oct" about 55 units wide at this size; allow 10 a character.
      .map(([, x, text]) => ({
        text,
        left: Number(x) - text.length * 5,
        right: Number(x) + text.length * 5,
      }));
    assert.equal(labels[0].text, "10 Oct");
    labels.forEach(({ text, left, right }, index) => {
      assert.ok(left >= 0 && right <= 640, `${text}: ${left} to ${right}`);
      if (index) assert.ok(left > labels[index - 1].right, `${text} overlaps the label before it`);
    });
  });
}
