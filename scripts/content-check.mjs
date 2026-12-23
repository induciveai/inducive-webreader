import { pathToFileURL } from "node:url";
import worker from "../dist/worker.js";

export const PAGE = "https://www.iana.org/domains/reserved";

export const EXPECTED = {
  "first sentence": "Certain domains are set aside, and nominally registered to “IANA”, for specific policy or technical purposes.",
  "later sentence": "They are not available for registration or transfer.",
  link: "[RFC 2606](https://www.iana.org/go/rfc2606)",
  "table header": "| Domain | Domain (A-label) | Language | Script |\n| --- | --- | --- | --- |",
  "table row": "| 测试 | xn--0zwm56d | Chinese | Han (Simplified variant) |",
};

export async function convert(url) {
  const secret = "content-check";
  const request = new Request("https://reader.inducive.ai/extract", {
    method: "POST",
    headers: { "content-type": "application/json", "x-inducive-webreader-secret": secret },
    body: JSON.stringify({ url }),
  });
  const response = await worker.fetch(request, { GATEWAY_SECRET: secret });
  const body = await response.json();
  if (!response.ok) throw new Error(`extract returned ${response.status}: ${body.error}`);
  return body.markdown;
}

export function missingFrom(markdown) {
  return Object.keys(EXPECTED).filter((name) => !markdown.includes(EXPECTED[name]));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = missingFrom(await convert(PAGE));
  if (missing.length) {
    console.error(`FAIL ${PAGE}: missing ${missing.join(", ")}`);
    process.exit(1);
  }
  console.log(`OK ${PAGE}: ${Object.keys(EXPECTED).length} expected pieces present`);
}
