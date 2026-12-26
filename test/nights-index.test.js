import assert from "node:assert/strict";
import test from "node:test";
import { renderIndex } from "../src/nights-index.js";

const night = (overrides) => ({
  name: "n1",
  file: "n1.html",
  sessions: [],
  gaps: [],
  period: { first: "2026-10-23T19:00:00+01:00", last: "2026-10-24T01:00:00+01:00" },
  ...overrides,
});

test("the index links each night with its counts and loudest level", () => {
  const html = renderIndex([
    night({
      sessions: [
        { laeq: 61.2, lateNight: true },
        { laeq: 55, lateNight: false },
      ],
    }),
  ]);
  assert.match(html, /<a href="n1\.html">n1<\/a>/);
  assert.match(html, /<td>2<\/td><td>1<\/td><td>61\.2<\/td>/);
  assert.match(html, /uncalibrated/);
  assert.doesNotMatch(html, /Several nights/);
});

test("a night without sessions shows a dash, and a long gap is flagged", () => {
  const html = renderIndex([night({ gaps: [{ missingSeconds: 20000 }] })]);
  assert.match(html, /<td>0<\/td><td>0<\/td><td>—<\/td>/);
  assert.match(html, /Several nights\?/);
});

test("names, links and errors are escaped", () => {
  const html = renderIndex([
    night({ name: "<b>&", file: "a b&c.html" }),
    { name: "x", error: "<script>" },
  ]);
  assert.match(html, /href="a%20b%26c\.html"/);
  assert.match(html, /&lt;b&gt;&amp;/);
  assert.match(html, /Not reported: &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|<b>/);
});

test("the index column names the late hour in force", () => {
  assert.match(renderIndex([night({})]), /After 23:00/);
  assert.match(renderIndex([night({})], 21), /After 21:00/);
});

test("the index and trends name the late window when it does not end at 07:00", () => {
  assert.match(renderIndex([night({})], 21, 2), /Between 21:00 and 02:00/);
});
