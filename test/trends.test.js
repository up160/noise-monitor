import assert from "node:assert/strict";
import test from "node:test";
import { chronological, nightFigures, renderTrends, shortDate } from "../src/trends.js";

const night = (name, sessions) => ({ name, file: `${name}.html`, sessions, gaps: [], period: {} });
const session = (durationSeconds, laeq, lateNight = false) => ({ durationSeconds, laeq, lateNight });

test("night figures total the sessions and pick the loudest", () => {
  assert.deepEqual(nightFigures(night("a", [session(600, 50), session(1800, 62.5, true)])),
    { sessions: 2, musicSeconds: 2400, late: 1, loudest: 62.5 });
  assert.equal(nightFigures(night("a", [])).loudest, undefined);
});

test("the page has a table, two accessible charts and the relative-level notice", () => {
  const html = renderTrends([night("n1", [session(1200, 55)]), night("n2", []), { name: "n3", error: "bad" }], 22);
  assert.match(html, /<a href="n1\.html">n1<\/a><\/td><td class="date">n1<\/td><td>1<\/td><td>20\.0<\/td><td>0<\/td><td>55\.0<\/td>/);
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
  assert.match(html, /<figcaption>Music minutes per night \(top of scale 20\.0 min\)<\/figcaption>/);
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
    dated("a", "2026-10-25T00:30:00+01:00"), night("z", []), dated("b", "2026-10-23T19:00:00+00:00"), night("y", []),
  ]).map((entry) => entry.name);
  assert.deepEqual(order, ["b", "a", "y", "z"]);
});

test("the table and chart axis show each night's date in date order", () => {
  const html = renderTrends([dated("b-late", "2026-10-25T19:00:00+00:00"), dated("a-early", "2026-10-02T19:00:00+00:00")]);
  assert.ok(html.indexOf("a-early.html") < html.indexOf("b-late.html"));
  assert.match(html, /<td class="date">2 Oct<\/td>/);
  assert.match(html, /<text[^>]*>2 Oct<\/text>[\s\S]*<text[^>]*>25 Oct<\/text>/);
});

test("many nights thin the axis labels instead of overlapping them", () => {
  const many = Array.from({ length: 60 }, (_, index) => dated(`n${index}`, `2026-10-${String(index % 28 + 1).padStart(2, "0")}T19:00:00+00:00`));
  const chart = renderTrends(many).split("<figure>")[1];
  const labels = chart.match(/<text/g).length;
  assert.ok(labels < 60 && labels > 3, labels);
});
