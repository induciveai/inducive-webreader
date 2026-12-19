import { parseArticle } from "../src/index.js";
const targets = [
  "https://github.blog/2023-11-08-the-state-of-open-source-and-ai/",
  "https://developer.mozilla.org/en-US/docs/Learn/Getting_started_with_the_web/HTML_basics",
  "https://www.bbc.com/news/technology-67823019",
];
for (const u of targets) {
  try {
    const resp = await fetch(u, { headers: {"user-agent":"Mozilla/5.0 (compatible; WebReaderTest)"}, redirect:"follow" });
    const html = await resp.text();
    const r = parseArticle(html, u);
    console.log("\n=====");
    console.log("URL:", u, "status:", resp.status);
    console.log("title:", r.title);
    console.log("author:", r.author);
    console.log("date:", r.published_at);
    console.log("image:", r.image);
    console.log("desc:", r.description && r.description.slice(0,140));
    console.log("words:", r.word_count, "| md head:", JSON.stringify(r.markdown.slice(0,180)));
  } catch (e) { console.log("\nFAIL", u, e.message); }
}
