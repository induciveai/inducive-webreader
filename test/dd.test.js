import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArticle } from "../dist/worker.js";

const render = (body) =>
  parseArticle(`<html><body>${body}</body></html>`, "https://example.com/").markdown;

const cases = [
  [
    "plain dd is not bold, dt is",
    "<dl><dt><code>href</code></dt><dd>The URL.</dd></dl>",
    "**`href`**\n\nThe URL.",
  ],
  [
    "inline content stays one paragraph with links and spaces",
    '<dl><dt>t</dt><dd>See <a href="/a">the guide</a> and <strong>this</strong> <code>x</code>.</dd></dl>',
    "**t**\n\nSee [the guide](https://example.com/a) and **this** `x`.",
  ],
  [
    "paragraphs and lists stay separate blocks",
    '<dl><dt>t</dt><dd><p>One <a href="/1">first</a>.</p><p>Two.</p><ul><li>a</li><li>b</li></ul></dd></dl>',
    "**t**\n\nOne [first](https://example.com/1).\n\nTwo.\n\n- a\n- b",
  ],
  [
    "text before a block is its own paragraph",
    "<dl><dt>t</dt><dd>Values:<ul><li>a</li></ul>Default is a.</dd></dl>",
    "**t**\n\nValues:\n\n- a\n\nDefault is a.",
  ],
  [
    "code block inside dd is kept",
    '<dl><dt>t</dt><dd><pre><code class="language-js">a();\nb();</code></pre></dd></dl>',
    "**t**\n\n```js\na();\nb();\n```",
  ],
  [
    "container inside dd keeps bare links",
    '<dl><dt>t</dt><dd><div>See <a href="/a">this</a> now</div><div>Then stop</div></dd></dl>',
    "**t**\n\nSee [this](https://example.com/a) now\n\nThen stop",
  ],
  [
    "nested definition list",
    "<dl><dt>a</dt><dd>Outer<dl><dt>b</dt><dd>Inner</dd></dl></dd></dl>",
    "**a**\n\nOuter\n\n**b**\n\nInner",
  ],
  [
    "hidden content inside dd is dropped",
    '<dl><dt>t</dt><dd>Seen<span aria-hidden="true">no</span><script>no()</script></dd></dl>',
    "**t**\n\nSeen",
  ],
  [
    "api names with noise words inside dd are kept",
    '<dl><dt>Jar</dt><dd><dl><dt id="jar.set_cookie">set_cookie</dt><dd>Sets it.</dd></dl><ul><li class="table-header-group">header group</li></ul></dd></dl>',
    "**Jar**\n\n**set_cookie**\n\nSets it.\n\n- header group",
  ],
  [
    "table inside dd has its delimiter row after the header",
    "<dl><dt>t</dt><dd><table><thead><tr><th>H</th></tr></thead><tbody><tr><td>a</td></tr><tr><td>b</td></tr></tbody></table></dd></dl>",
    "**t**\n\n| H |\n| --- |\n| a |\n| b |",
  ],
];

for (const [name, html, expected] of cases) {
  test(name, () => assert.equal(render(html), expected));
}
