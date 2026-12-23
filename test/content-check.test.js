import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert, EXPECTED, missingFrom, PAGE } from "../scripts/content-check.mjs";

const html = readFileSync(new URL("fixtures/iana-reserved.html", import.meta.url), "utf8");

async function missingFor(t, page) {
  t.mock.method(globalThis, "fetch", async () => new Response(page, { headers: { "content-type": "text/html" } }));
  return missingFrom(await convert(PAGE));
}

test("the saved page passes the content check", async (t) => {
  assert.deepEqual(await missingFor(t, html), []);
});

for (const name of ["first sentence", "later sentence"]) {
  test(`removing the ${name} fails the content check`, async (t) => {
    const sentence = new RegExp(EXPECTED[name].replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[“”]/g, "[^\\s,]{1,8}?").replace(/ /g, "\\s+"));
    assert.match(html, sentence);
    assert.deepEqual(await missingFor(t, html.replace(sentence, "")), [name]);
  });
}
