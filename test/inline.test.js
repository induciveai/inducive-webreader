import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArticle } from "../dist/worker.js";

const render = (body) =>
  parseArticle(`<html><body>${body}</body></html>`, "https://example.com/").markdown;

const cases = [
  ["link", '<p>create a <a href="/venv">virtual environment</a>, now</p>', "create a [virtual environment](/venv), now"],
  ["anchor link keeps text only", '<p>see <a href="#x">below</a></p>', "see below"],
  ["entities in link and image URLs are decoded", '<p><a href="/s?a=1&amp;b=2">q</a> <img src="/i?c=3&amp;d=4" alt="x"></p>', "[q](/s?a=1&b=2) ![x](/i?c=3&d=4)"],
  ["bold", "<p>a <strong>bold</strong> and <b>b</b> word</p>", "a **bold** and **b** word"],
  ["italic", "<p>an <em>em</em> and <i>i</i> word</p>", "an *em* and *i* word"],
  ["inline code", "<p>the <code>.venv</code> folder</p>", "the `.venv` folder"],
  ["code with nested spans and link", '<p><code><a href="/v"><span>venv</span></a></code></p>', "`venv`"],
  ["sup sub mark u small", "<p>x<sup>2</sup> H<sub>2</sub>O <mark>m</mark> <u>u</u> <small>s</small></p>", "x2 H2O m u s"],
  ["nested", '<p><a href="/a"><strong><em>deep <code>x</code></em></strong></a></p>', "[***deep `x`***](/a)"],
  ["spaces inside markers move outside", "<p>one<em> two </em>three</p>", "one *two* three"],
  ["list item", '<ul><li><a href="/l">linked</a> <strong>item</strong></li></ul>', "- [linked](/l) **item**"],
  ["heading anchor mark is dropped", '<h2>Title<a href="#title">¶</a></h2>', "## Title"],
  ["empty inline tags add nothing", '<p>a <strong></strong><a href="/n"></a>b</p>', "a b"],
];

for (const [name, html, expected] of cases) {
  test(name, () => assert.equal(render(html), expected));
}
