import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArticle } from "../dist/worker.js";

const render = (body) =>
  parseArticle(`<html><body>${body}</body></html>`, "https://example.com/").markdown;

const cases = [
  ["link", '<p>create a <a href="/venv">virtual environment</a>, now</p>', "create a [virtual environment](https://example.com/venv), now"],
  ["anchor link keeps text only", '<p>see <a href="#x">below</a></p>', "see below"],
  ["entities in link and image URLs are decoded", '<p><a href="/s?a=1&amp;b=2">q</a> <img src="/i?c=3&amp;d=4" alt="x"></p>', "[q](https://example.com/s?a=1&b=2) ![x](https://example.com/i?c=3&d=4)"],
  ["bold", "<p>a <strong>bold</strong> and <b>b</b> word</p>", "a **bold** and **b** word"],
  ["italic", "<p>an <em>em</em> and <i>i</i> word</p>", "an *em* and *i* word"],
  ["inline code", "<p>the <code>.venv</code> folder</p>", "the `.venv` folder"],
  ["code with nested spans and link", '<p><code><a href="/v"><span>venv</span></a></code></p>', "`venv`"],
  ["sup sub mark u small", "<p>x<sup>2</sup> H<sub>2</sub>O <mark>m</mark> <u>u</u> <small>s</small></p>", "x2 H2O m u s"],
  ["nested", '<p><a href="/a"><strong><em>deep <code>x</code></em></strong></a></p>', "[***deep `x`***](https://example.com/a)"],
  ["spaces inside markers move outside", "<p>one<em> two </em>three</p>", "one *two* three"],
  ["list item", '<ul><li><a href="/l">linked</a> <strong>item</strong></li></ul>', "- [linked](https://example.com/l) **item**"],
  ["heading anchor mark is dropped", '<h2>Title<a href="#title">¶</a></h2>', "## Title"],
  ["empty inline tags add nothing", '<p>a <strong></strong><a href="/n"></a>b</p>', "a b"],
];

for (const [name, html, expected] of cases) {
  test(name, () => assert.equal(render(html), expected));
}

const page = (html) => parseArticle(html, "https://docs.example.com/3/library/venv.html");

const urlCases = [
  ["parent-relative link", '<p><a href="../glossary.html#term-venv">venv</a></p>', "[venv](https://docs.example.com/3/glossary.html#term-venv)"],
  ["protocol-relative link", '<p><a href="//cdn.example.org/a">a</a></p>', "[a](https://cdn.example.org/a)"],
  ["absolute link is kept", '<p><a href="https://other.example.org/x?y=1">x</a></p>', "[x](https://other.example.org/x?y=1)"],
  ["data link becomes text", '<p>get <a href=" DATA:text/plain;base64,aGk=">the file</a> now</p>', "get the file now"],
  ["javascript link split by a newline becomes text", '<p><a href="java&#10;script:alert(1)">run</a></p>', "run"],
  ["mailto link stays text", '<p><a href="mailto:a@example.com">mail</a></p>', "mail"],
  ["unparseable link becomes text", '<p><a href="http://[bad">bad</a></p>', "bad"],
  ["inline image resolves", '<p><img src="img/a.png" alt="a"></p>', "![a](https://docs.example.com/3/library/img/a.png)"],
  ["block image resolves and decodes", '<div><img src="/i?a=1&amp;b=2" alt="a"></div>', "![alt: a](https://docs.example.com/i?a=1&b=2)"],
  ["data image is dropped", '<p>a<img src="data:image/gif;base64,R0lGOD" alt="x">b</p><div><img src="data:image/gif;base64,R0lGOD"></div>', "ab"],
  ["image without a source adds nothing", '<p>a<img src="" alt="x">b</p>', "ab"],
];

for (const [name, html, expected] of urlCases) {
  test(name, () => assert.equal(page(`<html><body>${html}</body></html>`).markdown, expected));
}

test("base href sets the base for links and images", () => {
  const html = '<html><head><base href="/v2/"></head><body><p><a href="a.html">a</a> <img src="b.png" alt="b"></p></body></html>';
  assert.equal(page(html).markdown, "[a](https://docs.example.com/v2/a.html) ![b](https://docs.example.com/v2/b.png)");
});

test("main image skips data placeholders", () => {
  const html = '<html><body><img src="data:image/gif;base64,R0lGOD"><img src="../hero.png"></body></html>';
  assert.equal(page(html).image, "https://docs.example.com/3/hero.png");
});

const blockCases = [
  ["adjacent divs", "<div>encyclopedia</div><div>Plain text</div>", "encyclopedia\n\nPlain text"],
  ["sections and headers", "<header>a</header><section>b</section><aside>c</aside>", "a\n\nb\n\nc"],
  ["list after stray text", "<div><h2>See also</h2><span>[edit]</span></div><ul><li>Comparison</li></ul>", "## See also\n[edit]\n\n- Comparison"],
  ["text before and after a block", "<div>before<div>inside</div>after</div>", "before\ninside\nafter"],
  ["line break outside a paragraph", "<div>one<br>two</div>", "one\ntwo"],
  ["blocks in a list item", "<ul><li><div>one</div><div>two</div></li></ul>", "- one two"],
  ["blocks in a table cell", "<table><tr><td><div>one</div><div>two</div></td></tr></table>", "| one two |\n| --- |"],
];

for (const [name, html, expected] of blockCases) {
  test(name, () => assert.equal(render(html), expected));
}

test("table row groups do not split the table", () => {
  const html = "<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody><tfoot><tr><td>c</td><td>d</td></tr></tfoot></table>";
  assert.equal(render(html), "| H1 | H2 |\n| --- | --- |\n| a | b |\n| c | d |");
});

test("block's direct text keeps spaces around inline elements (ENG-57)", () => {
  assert.equal(render("<div>hello <span>big</span> world</div>"), "hello big world");
});

const flowCases = [
  ["direct link and bold in a block (ENG-57)", '<div>see <a href="/x">docs</a> and <b>bold</b> now</div>', "see [docs](https://example.com/x) and **bold** now"],
  ["direct text in a blockquote", "<blockquote>hello <em>big</em> world</blockquote>", "> hello *big* world"],
  ["line break inside an inline wrapper", "<div>one <span>two<br>three</span> four</div>", "one two\nthree four"],
  ["image inside an inline wrapper keeps the text around it", '<div>a <span><img src="/i.png" alt="i"> b</span> c</div>', "a\n\n![alt: i](https://example.com/i.png)\nb c"],
  ["image without a source does not split a run", '<div>a <img alt="x"> b</div>', "a b"],
  ["hidden and noise elements stay out of a run", '<div>a <span aria-hidden="true">x</span><a href="/l">b <span class="share">y</span></a> <code>c<i aria-hidden="true">z</i></code></div>', "a [b](https://example.com/l) `c`"],
  ["adjacent figures", "<figure>a</figure><figure>b</figure>", "a\n\nb"],
  ["adjacent definition lists", "<dl>a</dl><dl>b</dl>", "a\n\nb"],
];

for (const [name, html, expected] of flowCases) {
  test(name, () => assert.equal(render(html), expected));
}
