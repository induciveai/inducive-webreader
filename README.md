# WebReader API

Turn any URL into clean, LLM-ready Markdown plus structured metadata.

- **Endpoint:** `POST https://reader.inducive.ai/extract` with JSON `{"url": "https://example.com/article"}`.
- **Returns:** `markdown` (clean article body), `title`, `author`, `published_at`, `image`, `description`, `word_count`.
- **Cost:** pure fetch + parse in the request path — **no LLM call**, so marginal cost ≈ $0. Runs as a Cloudflare Worker.

## Example

```bash
curl -X POST https://reader.inducive.ai/extract \
  -H "content-type: application/json" \
  -d '{"url":"https://github.blog/2023-11-08-the-state-of-open-source-and-ai/"}'
```

```json
{
  "url": "https://github.blog/2023-11-08-the-state-of-open-source-and-ai/",
  "title": "Octoverse: The state of open source and rise of AI in 2023",
  "author": "Kyle Daigle",
  "published_at": "2023-11-08T17:10:15.000Z",
  "image": "https://blog.github.com/wp-content/uploads/2023/11/github-octoverse-hero-image-2023.png",
  "description": "In this year's Octoverse report, we study how open source activity around AI, the cloud, and Git are changing the developer experience.",
  "word_count": 4540,
  "markdown": "# Octoverse: The state of open source and rise of AI in 2023\n\nWhat does it mean for a new technology to go mainstream?\n..."
}
```

## How it works

1. Fetch the target URL with a browser-like user-agent (15s timeout, 5 MB cap).
2. Parse with a small, self-contained HTML pipeline (`htmlparser2` + a hand-rolled article extractor and Markdown renderer — the heavy entity tables are stubbed out to keep the bundle under 40 KB).
3. Extract metadata from `og:`/`meta` tags, locate the main content (`<article>` / `<main>` / heuristics), strip boilerplate (nav, sidebar, ads, cookie banners), and render to Markdown.

## Build & deploy

`npm run build` bundles `src/index.js` into `dist/worker.js` (esbuild, with `entities` stubbed — see `--alias` in `package.json`).

## Pricing

Listed on api.market: free tier 50 calls/month, then $0.02/call pay-as-you-go.
