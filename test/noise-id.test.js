import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArticle } from "../dist/worker.js";

const filler = "<p>" + "Real article text that stays in the page. ".repeat(12) + "</p>";
const render = (body) =>
  parseArticle(`<html><body><article>${filler}${body}</article></body></html>`, "https://example.com/").markdown;

const kept = [
  ["h1 with a topic id", '<h1 id="cookie">Kept words</h1>'],
  ["h2 with a topic id", '<h2 id="pagination">Kept words</h2>'],
  ["h3 with a topic id", '<h3 id="s-search-widget">Kept words</h3>'],
  ["h4 with a chrome id", '<h4 id="comments">Kept words</h4>'],
  ["h5 with a topic id", '<h5 id="header">Kept words</h5>'],
  ["h6 with a topic id", '<h6 id="menu">Kept words</h6>'],
  ["Sphinx dt signature", '<dl><dt id="m.set_cookie">Kept words</dt><dd>Sets it.</dd></dl>'],
  ["dd with a topic id", '<dl><dt>t</dt><dd id="cookie-value">Kept words</dd></dl>'],
  ["pagination section", '<section id="s-pagination"><h2>Title</h2><p>Kept words</p></section>'],
  ["cookie section", '<section id="cookie-objects"><h2>Title</h2><p>Kept words</p></section>'],
  ["widget section", '<section id="widget"><h2>Title</h2><p>Kept words</p></section>'],
  ["header section", '<section id="header-fields"><h3>Title</h3><p>Kept words</p></section>'],
  ["search section with a nested heading", '<section id="search"><div><h2>Title</h2></div><p>Kept words</p></section>'],
];

const dropped = [
  ["cookie banner div", '<div id="cookie-banner"><p>Dropped words</p></div>'],
  ["cookie banner div with a heading", '<div id="cookie-banner"><h2>Dropped words</h2></div>'],
  ["cookie banner section", '<section id="cookie-banner"><p>Dropped words</p></section>'],
  ["cookie banner section with a heading", '<section id="cookie-banner"><h2>Title</h2><p>Dropped words</p></section>'],
  ["cookie consent section with a heading", '<section id="cookie-consent"><h2>Title</h2><p>Dropped words</p></section>'],
  ["cookie notice section with a heading", '<section id="cookie-notice"><h2>Title</h2><p>Dropped words</p></section>'],
  ["comments section", '<section id="comments"><p>Dropped words</p></section>'],
  ["comments section with a heading", '<section id="comments"><h2>Title</h2><p>Dropped words</p></section>'],
  ["related section with a heading", '<section id="related-posts"><h2>Title</h2><p>Dropped words</p></section>'],
  ["topic id section without a heading", '<section id="search"><p>Dropped words</p></section>'],
  ["noise class on a heading", '<h2 class="widget">Dropped words</h2>'],
  ["noise class on a dt", '<dl><dt class="share">Dropped words</dt></dl>'],
  ["noise class on a section with a heading", '<section class="sidebar" id="intro"><h2>Title</h2><p>Dropped words</p></section>'],
  ["hidden heading", '<h2 id="pagination" aria-hidden="true">Dropped words</h2>'],
];

for (const [name, body] of kept) {
  test(`keeps: ${name}`, () => assert.match(render(body), /Kept words/));
}

for (const [name, body] of dropped) {
  test(`drops: ${name}`, () => assert.doesNotMatch(render(body), /Dropped words/));
}

test("keeps a Sphinx method signature", () =>
  assert.match(render('<dl><dt id="m.set_cookie">set_cookie()</dt><dd>Sets it.</dd></dl>'), /set_cookie\(\)/));
