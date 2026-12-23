import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArticle } from "../dist/worker.js";

const extract = (body) => parseArticle(`<html><body>${body}</body></html>`, "https://example.com/").markdown;
const prose = (word) => `<p>${`${word} `.repeat(80)}</p>`;

test("MDN reference page extracts the whole article", () => {
  const html = readFileSync(new URL("./fixtures/mdn-a-element.html", import.meta.url), "utf8");
  const { markdown, word_count } = parseArticle(
    html,
    "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a"
  );
  assert.ok(word_count > 2000, `word_count ${word_count}`);
  for (const heading of ["Attributes", "Accessibility", "Examples", "Security and privacy", "See also"]) {
    assert.match(markdown, new RegExp(`^## ${heading}$`, "m"));
  }
  assert.match(markdown, /creates a hyperlink to web pages/i);
  assert.doesNotMatch(markdown, /\.content-feedback\{/);
});

test("CSS inside a template does not win content selection", () => {
  const markdown = extract(
    `<main>${prose("article")}</main><div class="content-widget"><template><style>${".a{margin:0}".repeat(900)}</style></template><p>Was this helpful?</p></div>`
  );
  assert.match(markdown, /article article/);
});

test("a wrapper the renderer drops as noise is never selected", () => {
  const markdown = extract(
    `<div class="has-sidebar-content">${prose("menu").repeat(8)}</div><article>${prose("body")}</article>`
  );
  assert.match(markdown, /body body/);
});

test("one section of a sectioned article widens to the whole article", () => {
  const section = (content) => `<section class="content-section">${content}</section>`;
  const code = section(`<pre>${"x = 1; ".repeat(300)}</pre>`);
  const others = ["intro", "usage", "notes"].map((word) => section(prose(word).repeat(3))).join("");
  const markdown = extract(`<main>${code}${others}</main>`);
  for (const word of ["intro", "usage", "notes"]) assert.match(markdown, new RegExp(`${word} ${word}`));
});

test("a header wrapping the article's h1 is kept, other headers are dropped", () => {
  const markdown = extract(
    `<main><div class="layout__header"><h1>Title</h1><section class="content-section">${prose("intro")}</section></div>` +
      `<div class="table-header"><p>chrome</p></div>${prose("body").repeat(4)}</main>`
  );
  assert.match(markdown, /# Title/);
  assert.match(markdown, /intro intro/);
  assert.doesNotMatch(markdown, /chrome/);
});
