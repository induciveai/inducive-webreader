import { parseArticle } from "../src/index.js";

const targets = [
  "https://en.wikipedia.org/wiki/Cloudflare",
  "https://blog.cloudflare.com/what-is-a-cloudflare-worker/",
  "https://www.theverge.com/2024/1/1/recommended",
];

for (const u of targets) {
  try {
    const resp = await fetch(u, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; WebReaderTest)" },
      redirect: "follow",
    });
    const html = await resp.text();
    const r = parseArticle(html, u);
    console.log("\n======================================");
    console.log("URL:", u);
    console.log("status:", resp.status);
    console.log("title:", r.title);
    console.log("author:", r.author);
    console.log("published_at:", r.published_at);
    console.log("image:", r.image);
    console.log("description:", r.description && r.description.slice(0, 160));
    console.log("word_count:", r.word_count);
    console.log("--- markdown head ---");
    console.log(r.markdown.slice(0, 800));
  } catch (e) {
    console.log("\nFAILED", u, e.message);
  }
}
