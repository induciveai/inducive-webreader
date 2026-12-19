# WebReader API

Turn any URL into clean, LLM-ready Markdown plus structured metadata.

> **This API is sold through api.market only.** Every call must go through the
> api.market gateway, which meters and bills it. The backend origin is private
> and rejects any request that does not come through the gateway.

- **Endpoint (via api.market):**
  `POST https://prod.api.market/api/v1/inducive/webreader/extract`
- **Auth:** send your api.market key in the `x-api-market-key` header.
- **Body:** JSON `{"url": "https://example.com/article"}`
- **Returns:** `markdown` (clean article body), `title`, `author`, `published_at`,
  `image`, `description`, `word_count`.
- **Cost to us:** pure fetch + parse in the request path — **no LLM call**, so
  marginal cost ≈ $0. Runs as a Cloudflare Worker.
- **Listing:** https://api.market/store/inducive/webreader

The origin `reader.inducive.ai` is **not a public endpoint** — it is the backend
api.market calls. Calling it directly returns `401 {"error":"Use this API through
https://api.market/store/inducive/webreader"}`. Only `GET /health` is public.

## Example

```bash
curl -X POST https://prod.api.market/api/v1/inducive/webreader/extract \
  -H "x-api-market-key: <your api.market key>" \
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

1. The api.market gateway authenticates the caller (api.market key), meters the
   call, and forwards it to the backend with a shared secret header.
2. The Worker verifies that header; without it the request is rejected (401).
3. The Worker fetches the target URL with a browser-like user-agent (10 s timeout,
   5 MB cap) after refusing private / loopback / link-local / internal addresses.
4. It parses with a small, self-contained HTML pipeline (`htmlparser2` + a
   hand-rolled article extractor and Markdown renderer) and extracts metadata
   from `og:`/`meta` tags, locating the main content and stripping boilerplate.

## Security

- Only `GET /health` is public. Every other route requires the shared secret the
  api.market gateway injects (`x-inducive-webreader-secret`), else 401.
- The secret lives only as a Cloudflare Worker secret and in the api.market Seller
  Console backend-auth config — never in git.
- SSRF guard: only `http`/`https`; localhost, private (RFC1918), link-local,
  loopback, and Cloudflare-internal hosts are refused; redirects are re-validated.
- 10 s fetch timeout and a 5 MB response cap.

## Build & deploy

`npm run build` bundles `src/index.js` into `dist/worker.js` (esbuild, with
`entities` stubbed). Deploy is via wrangler:

```bash
npm install
npm run build
printf '%s' "$GATEWAY_SECRET" | npx wrangler secret put GATEWAY_SECRET
npx wrangler deploy
```

The `GATEWAY_SECRET` Worker secret must match the value set in the api.market
Seller Console under the API source's **Authentication → API Key** (header
`x-inducive-webreader-secret`). See
https://docs.api.market/seller-docs/importing-an-api-source (Step 5, "Option 2 —
API Key").

## Pricing

Listed on api.market: free tier 50 calls/month, then $0.02/call pay-as-you-go
(plus a free 1,000-call trial).
