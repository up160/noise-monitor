import assert from "node:assert/strict";
import test from "node:test";
import { nightFigures, renderTrends } from "../src/trends.js";

const night = (name, sessions) => ({ name, file: `${name}.html`, sessions, gaps: [], period: {} });
const session = (durationSeconds, laeq, lateNight = false) => ({ durationSeconds, laeq, lateNight });

test("night figures total the sessions and pick the loudest", () => {
  assert.deepEqual(nightFigures(night("a", [session(600, 50), session(1800, 62.5, true)])),
    { sessions: 2, musicSeconds: 2400, late: 1, loudest: 62.5 });
  assert.equal(nightFigures(night("a", [])).loudest, undefined);
});

test("the page has a table, two accessible charts and the relative-level notice", () => {
  const html = renderTrends([night("n1", [session(1200, 55)]), night("n2", []), { name: "n3", error: "bad" }], 22);
  assert.match(html, /<a href="n1\.html">n1<\/a><\/td><td>1<\/td><td>20\.0<\/td><td>0<\/td><td>55\.0<\/td>/);
  assert.match(html, /<td>0<\/td><td>0\.0<\/td><td>0<\/td><td>—<\/td>/);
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
  assert.doesNotMatch(html, /<svg[^>]*>\s*<text/);
});
