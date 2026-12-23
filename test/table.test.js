import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArticle } from "../dist/worker.js";

const render = (body) =>
  parseArticle(`<html><body>${body}</body></html>`, "https://example.com/").markdown;

const cases = [
  ["direct rows", "<table><tr><th>H</th></tr><tr><td>a</td></tr></table>", "| H |\n| --- |\n| a |"],
  ["thead and tbody", "<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>", "| H |\n| --- |\n| a |"],
  ["indented source with tfoot", "<table>\n  <thead>\n    <tr><th>A</th><th>B</th></tr>\n  </thead>\n  <tbody>\n    <tr><td>1</td><td>2</td></tr>\n  </tbody>\n  <tfoot>\n    <tr><td>3</td><td>4</td></tr>\n  </tfoot>\n</table>", "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |"],
  ["empty and hidden rows are not the header", '<table><tbody><tr></tr><tr aria-hidden="true"><td>x</td></tr><tr><th>H</th></tr><tr><td>a</td></tr></tbody></table>', "| H |\n| --- |\n| a |"],
  ["hidden section stays dropped", '<table><thead aria-hidden="true"><tr><th>x</th></tr></thead><tbody><tr><th>H</th></tr><tr><td>a</td></tr></tbody></table>', "| H |\n| --- |\n| a |"],
];

for (const [name, html, expected] of cases) {
  test(name, () => assert.equal(render(html), expected));
}
