import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownToHtml } from "../src/tools/tailor/pdfExport.ts";

test("markdownToHtml: headings, bullets, bold, italic, links", () => {
  const html = markdownToHtml("# Jane Doe\n**Senior Engineer**\n## Experience\n### Acme\n- Built **fast** things\n- Led *teams*\nSee [site](https://x.test/a?b=1&c=2)");
  assert.match(html, /<h1>Jane Doe<\/h1>/);
  assert.match(html, /<p class="sub">Senior Engineer<\/p>/);
  assert.match(html, /<h2>Experience<\/h2>/);
  assert.match(html, /<h3>Acme<\/h3>/);
  assert.match(html, /<ul>\n<li>Built <strong>fast<\/strong> things<\/li>\n<li>Led <em>teams<\/em><\/li>\n<\/ul>/);
  assert.match(html, /<a href="https:\/\/x\.test\/a\?b=1&amp;c=2">site<\/a>/);
});

test("markdownToHtml: escapes HTML, strips a code fence", () => {
  const html = markdownToHtml("```markdown\n# A <script>alert(1)</script> & B\n```");
  assert.match(html, /<h1>A &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; B<\/h1>/);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("```"));
});
