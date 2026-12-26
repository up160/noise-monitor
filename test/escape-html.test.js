import assert from "node:assert/strict";
import test from "node:test";
import { escapeHtml } from "../src/escape-html.js";

test("every character that is special in HTML is escaped, and other values become text", () => {
  assert.equal(
    escapeHtml(`<a href="x">Tom & 'Jo'</a> &amp;`),
    "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jo&#39;&lt;/a&gt; &amp;amp;",
  );
  assert.equal(escapeHtml(1.5), "1.5");
});
