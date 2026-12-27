import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../dist/worker.js";

const env = { GATEWAY_SECRET: "test" };

async function extract(url, redirects = {}) {
  const requested = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target) => {
    requested.push(target);
    if (redirects[target]) return new Response(null, { status: 302, headers: { location: redirects[target] } });
    return new Response("<html><body><p>Public documentation page.</p></body></html>", {
      headers: { "content-type": "text/html" },
    });
  };
  try {
    const response = await worker.fetch(
      new Request("https://reader.inducive.ai/extract", {
        method: "POST",
        headers: { "content-type": "application/json", "x-inducive-webreader-secret": "test" },
        body: JSON.stringify({ url }),
      }),
      env
    );
    return { status: response.status, requested };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const allowed = [
  "https://go.dev/doc/effective_go",
  "https://react.dev/learn",
  "https://web.dev/articles/vitals",
  "https://pkg.go.dev/net/http",
  "https://developers.cloudflare.com/workers/",
  "https://developers.cloudflare.com./workers/",
  "https://docs.github.com/en",
];

const refusedHosts = [
  "workers.dev", "x.workers.dev", "pages.dev", "x.pages.dev", "r2.dev", "pub-1.r2.dev",
  "tunnel.dev", "x.tunnel.dev", "ngrok.dev", "x.ngrok.dev", "ngrok-free.dev", "x.ngrok-free.dev",
  "app.github.dev", "name-8080.app.github.dev", "x.trycloudflare.com", "x.cfargotunnel.com",
  "x.cloudflareaccess.com", "x.cloudflareclient.com", "x.cloudflarewarp.com",
  "cloudflare.com", "api.cloudflare.com", "dash.cloudflare.com", "x.developers.cloudflare.com",
  "cloudflare-dns.com", "one.cloudflare-dns.com",
  "localhost", "a.localhost", "metadata", "metadata.google.internal", "db.internal", "nas.local",
];

const refused = [
  ...refusedHosts.flatMap((h) => [`https://${h}/`, `https://${h}./`]),
  "http://localhost../",
  "http://127.0.0.1/",
  "http://127.0.0.1./",
  "http://2130706433/",
  "http://0x7f.1/",
  "http://10.0.0.1/",
  "http://172.16.0.1/",
  "http://192.168.1.1/",
  "http://169.254.169.254/latest/meta-data/",
  "http://[::1]/",
  "http://[::ffff:127.0.0.1]/",
  "http://[fd00::1]/",
];

for (const url of allowed)
  test(`allows ${url}`, async () => {
    const { status, requested } = await extract(url);
    assert.equal(status, 200);
    assert.equal(requested.length, 1);
  });

for (const url of refused)
  test(`refuses ${url}`, async () => {
    const { status, requested } = await extract(url);
    assert.equal(status, 403);
    assert.deepEqual(requested, []);
  });

for (const url of refused)
  test(`refuses a redirect to ${url}`, async () => {
    const start = "https://go.dev/start";
    const { status, requested } = await extract(start, { [start]: url });
    assert.equal(status, 403);
    assert.deepEqual(requested, [start]);
  });
