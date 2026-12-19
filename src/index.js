// WebReader API — Inducive (inducive.ai)
// POST a URL -> clean, LLM-ready Markdown + structured metadata.
// Pure fetch + parse in the request path. No LLM call -> marginal cost ~ $0.
//
// Self-contained: only htmlparser2 for parsing; extraction + Markdown are hand-rolled
// to keep the bundle small (deployable through the Cloudflare MCP execute path).

import { parseDocument } from "htmlparser2";

const USER_AGENT =
  "Mozilla/5.0 (compatible; WebReaderBot/1.0; +https://inducive.ai) AppleWebKit/537.36";
const MAX_BYTES = 5 * 1024 * 1024;

// ---------- helpers ----------

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, GET, OPTIONS",
      "access-control-allow-headers": "content-type",
    },
  });
}

const isElement = (n) => n && n.type === "tag" && typeof n.name === "string";
const tagName = (n) => (n.name || "").toLowerCase();

// Iterative pre-order traversal (no recursion -> survives arbitrarily deep DOM).
function forEachNode(root, fn) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (!n) continue;
    fn(n);
    const children = n.children;
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }
}

function findAll(root, match) {
  const out = [];
  forEachNode(root, (n) => {
    if (match(n)) out.push(n);
  });
  return out;
}

function findFirst(root, match) {
  let found = null;
  const stack = [root];
  while (stack.length && !found) {
    const n = stack.pop();
    if (n && n !== root && match(n)) {
      found = n;
      break;
    }
    const children = (n && n.children) || [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return found;
}

function textLen(node) {
  let len = 0;
  forEachNode(node, (n) => {
    if (n.type === "text") len += n.data.replace(/\s+/g, " ").trim().length;
  });
  return len;
}

function attr(n, name) {
  if (!n.attribs) return null;
  const v = n.attribs[name];
  return v == null ? null : String(v);
}

function metaContent(root, names, props) {
  const metas = findAll(root, (n) => isElement(n) && tagName(n) === "meta");
  for (const m of metas) {
    const key = attr(m, "property") || attr(m, "name") || "";
    const lc = key.toLowerCase();
    if (
      (names && names.includes(attr(m, "name") || "")) ||
      (props && props.includes(lc))
    ) {
      const c = attr(m, "content");
      if (c && c.trim()) return decodeEntities(c.trim());
    }
  }
  return null;
}

function textOf(node) {
  let s = "";
  forEachNode(node, (n) => {
    if (n.type === "text") s += decodeEntities(n.data);
  });
  return s;
}

// ---------- metadata ----------

function extractTitle(root) {
  const og = metaContent(root, null, ["og:title"]);
  if (og) return og;
  const t = findFirst(root, (n) => isElement(n) && tagName(n) === "title");
  if (t) return textOf(t).replace(/\s+/g, " ").trim();
  return null;
}

function extractAuthor(root) {
  const direct = metaContent(
    root,
    ["author", "byl", "parsely-author", "dc.creator", "article:author"],
    ["article:author", "og:article:author"]
  );
  if (direct) return direct;
  const a = findFirst(
    root,
    (n) => isElement(n) && tagName(n) === "a" && (attr(n, "rel") || "").includes("author")
  );
  return a ? textOf(a).replace(/\s+/g, " ").trim() : null;
}

function extractDate(root) {
  const raw = metaContent(
    root,
    [
      "date",
      "pubdate",
      "publish_date",
      "dc.date",
      "parsely-pub-date",
      "datePublished",
      "citation_date",
      "article:published_time",
    ],
    [
      "article:published_time",
      "og:article:published_time",
      "article_published_time",
      "datePublished",
    ]
  );
  if (raw) return raw;
  const t = findFirst(
    root,
    (n) => isElement(n) && tagName(n) === "time" && (attr(n, "datetime") || attr(n, "pubdate"))
  );
  if (t) return attr(t, "datetime") || attr(t, "pubdate");
  return null;
}

function extractImage(root, base) {
  const link = findFirst(
    root,
    (n) => isElement(n) && tagName(n) === "link" && (attr(n, "rel") || "").toLowerCase().includes("image_src")
  );
  const og =
    metaContent(root, ["twitter:image"], ["og:image", "og:image:url"]) ||
    (link && attr(link, "href"));
  if (og) return absUrl(og, base);
  const img = findFirst(root, (n) => isElement(n) && tagName(n) === "img" && attr(n, "src"));
  return img ? absUrl(attr(img, "src"), base) : null;
}

function extractDescription(root) {
  return metaContent(root, ["description", "twitter:description"], ["og:description"]) || null;
}

function absUrl(raw, base) {
  if (!raw) return null;
  try {
    return new URL(raw, base).toString();
  } catch {
    return raw;
  }
}

// ---------- main content extraction ----------

const SKIP_TAGS = new Set([
  "script", "style", "noscript", "iframe", "svg", "canvas", "form", "template",
  "input", "button", "select", "textarea", "object", "embed", "link", "meta", "head",
]);
const SKIP_ROLE = new Set(["navigation", "complementary", "banner", "contentinfo", "search", "dialog"]);
// noise words matched on class/id tokens
const NOISE_WORDS = new Set([
  "nav", "navigation", "menu", "sidebar", "footer", "header", "related", "share",
  "social", "comment", "comments", "advert", "ad", "ads", "sponsor", "promo",
  "popup", "cookie", "banner", "newsletter", "subscribe", "pagination",
  "breadcrumb", "toolbar", "widget", "search", "login", "signup", "masthead",
  "aside", "sticky", "recirculation", "recommendation",
]);
// content-prefixed tokens must NOT be treated as noise: article-footer, entry-header,
// post-navigation, etc. are part of the article body on many sites.
const CONTENT_WORDS = new Set([
  "article", "post", "entry", "content", "story", "body", "main", "page", "single",
]);

function classHasNoise(cls) {
  const tokens = cls.toLowerCase().split(/[\s\-_:]+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (NOISE_WORDS.has(t) && !CONTENT_WORDS.has(tokens[i - 1])) return true;
  }
  return false;
}

function isNoiseElement(n) {
  const name = tagName(n);
  if (SKIP_TAGS.has(name)) return true;
  const role = (attr(n, "role") || "").toLowerCase();
  if (SKIP_ROLE.has(role)) return true;
  const cls = (attr(n, "class") || "") + " " + (attr(n, "id") || "");
  if (cls.trim() && classHasNoise(cls)) return true;
  if ((attr(n, "aria-hidden") || "").toLowerCase() === "true") return true;
  return false;
}

const BLOCK = /^h[1-6]$|^p$|^div$|^section$|^article$|^blockquote$|^pre$|^ul$|^ol$|^li$|^table$|^tr$|^figure$|^td$|^th$|^dl$|^dt$|^dd$/;

function scoreContent(el) {
  const txt = textLen(el);
  if (txt < 250) return -1;
  let p = 0;
  let tagCount = 1;
  forEachNode(el, (n) => {
    if (isElement(n)) {
      tagCount++;
      if (tagName(n) === "p") p++;
    }
  });
  const density = txt / Math.max(1, tagCount);
  // paragraphs matter most, then tight text density, then a mild log length bonus
  return p * 50 + density * 40 + Math.log10(txt + 1) * 100;
}

const CONTENT_CLASS_RE = /(^|[\s\-_])(article|post|entry|content|story|main|body)([\s\-_]|$)/i;

function findMainContent(root) {
  let best = null;
  let bestScore = 0;
  const candidates = findAll(root, (n) => {
    if (!isElement(n)) return false;
    const name = tagName(n);
    if (name === "html" || name === "head" || name === "body") return false;
    if (name === "article" || name === "main") return true;
    const cls = (attr(n, "class") || "") + " " + (attr(n, "id") || "");
    return CONTENT_CLASS_RE.test(cls);
  });
  for (const c of candidates) {
    const s = scoreContent(c);
    if (s > bestScore) {
      bestScore = s;
      best = c;
    }
  }
  if (best && bestScore > 0) return best;
  return findFirst(root, (n) => isElement(n) && tagName(n) === "body") || root;
}

// ---------- markdown rendering ----------

function decodeEntitiesClean(s) {
  return decodeEntities(String(s));
}

// Complete enough named + numeric entity decoder (decodeEntities:false leaves entities raw).
const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  nbsp: "\u00a0", shy: "\u00ad",
  ndash: "\u2013", mdash: "\u2014", lsquo: "\u2018", rsquo: "\u2019", sbquo: "\u201a",
  ldquo: "\u201c", rdquo: "\u201d", bdquo: "\u201e", dagger: "\u2020", Dagger: "\u2021",
  bull: "\u2022", hellip: "\u2026", permil: "\u2030", prime: "\u2032", Prime: "\u2033",
  lsaquo: "\u2039", rsaquo: "\u203a", oline: "\u203e", frasl: "\u2044",
  middot: "\u00b7", iexcl: "\u00a1", iquest: "\u00bf", laquo: "\u00ab", raquo: "\u00bb",
  cent: "\u00a2", pound: "\u00a3", yen: "\u00a5", euro: "\u20ac", curren: "\u00a4",
  sect: "\u00a7", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", deg: "\u00b0",
  plusmn: "\u00b1", sup1: "\u00b9", sup2: "\u00b2", sup3: "\u00b3", micro: "\u00b5",
  para: "\u00b6", macr: "\u00af", cedil: "\u00b8", ordf: "\u00aa", ordm: "\u00ba",
  times: "\u00d7", divide: "\u00f7", frac14: "\u00bc", frac12: "\u00bd", frac34: "\u00be",
  minus: "\u2212", not: "\u00ac", le: "\u2264", ge: "\u2265", ne: "\u2260",
  equiv: "\u2261", sim: "\u223c", asymp: "\u2248", prop: "\u221d", infin: "\u221e",
  radic: "\u221a", ang: "\u2220", and: "\u2227", or: "\u2228", cap: "\u2229",
  cup: "\u222a", int: "\u222b", there4: "\u2234", sum: "\u2211", prod: "\u220f",
  partial: "\u2202", nabla: "\u2207", isin: "\u2208", notin: "\u2209", ni: "\u220b",
  loz: "\u25ca", spades: "\u2660", clubs: "\u2663", hearts: "\u2665", diams: "\u2666",
  check: "\u2713", cross: "\u2717", star: "\u2606",
  larr: "\u2190", uarr: "\u2191", rarr: "\u2192", darr: "\u2193", harr: "\u2194",
  crarr: "\u21b5", lArr: "\u21d0", uArr: "\u21d1", rArr: "\u21d2", dArr: "\u21d3", hArr: "\u21d4",
  // Latin-1 letters (uppercase)
  Agrave: "\u00c0", Aacute: "\u00c1", Acirc: "\u00c2", Atilde: "\u00c3", Auml: "\u00c4",
  Aring: "\u00c5", AElig: "\u00c6", Ccedil: "\u00c7", Egrave: "\u00c8", Eacute: "\u00c9",
  Ecirc: "\u00ca", Euml: "\u00cb", Igrave: "\u00cc", Iacute: "\u00cd", Icirc: "\u00ce",
  Iuml: "\u00cf", ETH: "\u00d0", Ntilde: "\u00d1", Ograve: "\u00d2", Oacute: "\u00d3",
  Ocirc: "\u00d4", Otilde: "\u00d5", Ouml: "\u00d6", Oslash: "\u00d8", Ugrave: "\u00d9",
  Uacute: "\u00da", Ucirc: "\u00db", Uuml: "\u00dc", Yacute: "\u00dd", THORN: "\u00de",
  // Latin-1 letters (lowercase)
  agrave: "\u00e0", aacute: "\u00e1", acirc: "\u00e2", atilde: "\u00e3", auml: "\u00e4",
  aring: "\u00e5", aelig: "\u00e6", ccedil: "\u00e7", egrave: "\u00e8", eacute: "\u00e9",
  ecirc: "\u00ea", euml: "\u00eb", igrave: "\u00ec", iacute: "\u00ed", icirc: "\u00ee",
  iuml: "\u00ef", eth: "\u00f0", ntilde: "\u00f1", ograve: "\u00f2", oacute: "\u00f3",
  ocirc: "\u00f4", otilde: "\u00f5", ouml: "\u00f6", oslash: "\u00f8", ugrave: "\u00f9",
  uacute: "\u00fa", ucirc: "\u00fb", uuml: "\u00fc", yacute: "\u00fd", thorn: "\u00fe",
  yuml: "\u00ff", szlig: "\u00df",
};

function decodeEntities(s) {
  if (!s || s.indexOf("&") === -1) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const cp = parseInt(h, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (m, d) => {
      const cp = Number(d);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m, name) =>
      Object.prototype.hasOwnProperty.call(NAMED, name) ? NAMED[name] : m
    );
}

// inline render with a depth cap to survive pathological nesting
function inlineRender(n, out, depth = 0) {
  if (!n || depth > 200) {
    if (n && n.type === "text") out.push(decodeEntitiesClean(n.data));
    return;
  }
  if (n.type === "text") {
    out.push(decodeEntitiesClean(n.data));
    return;
  }
  if (!isElement(n)) return;
  const name = tagName(n);
  switch (name) {
    case "br":
      out.push(" ");
      return;
    case "a": {
      const href = attr(n, "href");
      const txt = inlineText(n, depth + 1);
      if (!txt) return;
      if (href && !/^(javascript:|mailto:|#)/i.test(href) && href.trim())
        out.push(`[${txt}](${href.trim()})`);
      else out.push(txt);
      return;
    }
    case "img": {
      const src = attr(n, "src");
      const alt = (attr(n, "alt") || "").trim();
      if (src && !/^data:/i.test(src)) out.push(` ![${alt}](${src}) `);
      return;
    }
    case "strong":
    case "b": {
      const t = inlineText(n, depth + 1);
      if (t) out.push(`**${t}**`);
      return;
    }
    case "em":
    case "i": {
      const t = inlineText(n, depth + 1);
      if (t) out.push(`*${t}*`);
      return;
    }
    case "code": {
      const t = inlineText(n, depth + 1);
      if (t) out.push(`\`${t}\``);
      return;
    }
    case "mark":
    case "sup":
    case "sub":
    case "u":
    case "small": {
      const t = inlineText(n, depth + 1);
      if (t) out.push(t);
      return;
    }
    default:
      for (const c of n.children || []) inlineRender(c, out, depth + 1);
  }
}

function inlineText(n, depth = 0) {
  const out = [];
  inlineRender(n, out, depth);
  return out.join("").replace(/\s+/g, " ").trim();
}

let listStack = [];

function renderNode(n, out, depth = 0) {
  if (!n) return;
  if (depth > 200) return; // defensive: never stack-overflow on pathological pages
  if (n.type === "text") {
    const t = decodeEntities(n.data).replace(/\s+/g, " ").trim();
    if (t) out.push(t);
    return;
  }
  if (!isElement(n)) return;
  if (isNoiseElement(n)) return;
  const name = tagName(n);

  if (/^h[1-6]$/.test(name)) {
    const level = Number(name[1]);
    const t = inlineText(n);
    if (t) out.push("\n\n" + "#".repeat(level) + " " + t + "\n");
    return;
  }
  if (name === "p") {
    const t = inlineText(n);
    if (t) out.push("\n\n" + t + "\n");
    return;
  }
  if (name === "blockquote") {
    const inner = [];
    for (const c of n.children || []) renderNode(c, inner, depth + 1);
    const lines = inner.join("").split("\n").filter((l) => l.trim());
    if (lines.length) out.push("\n\n" + lines.map((l) => "> " + l.trim()).join("\n") + "\n");
    return;
  }
  if (name === "pre") {
    let codeText = textOf(n).replace(/\n[ \t]+$/g, "");
    const codeEl = findFirst(n, (c) => isElement(c) && tagName(c) === "code");
    let lang = "";
    if (codeEl && attr(codeEl, "class")) {
      const m = /language-([\w-]+)/.exec(attr(codeEl, "class"));
      if (m) lang = m[1];
    }
    out.push("\n\n```" + lang + "\n" + codeText.replace(/\n+$/, "") + "\n```\n");
    return;
  }
  if (name === "ul" || name === "ol") {
    listStack.push({ type: name, index: 0 });
    const before = out.length;
    for (const c of n.children || []) renderNode(c, out, depth + 1);
    listStack.pop();
    if (out.length === before) return;
    out.push("\n");
    return;
  }
  if (name === "li") {
    if (listStack.length) {
      const top = listStack[listStack.length - 1];
      const marker = top.type === "ol" ? `${++top.index}.` : "-";
      const inner = [];
      for (const c of n.children || []) {
        if (isElement(c) && (tagName(c) === "ul" || tagName(c) === "ol")) renderNode(c, inner, depth + 1);
        else inlineRender(c, inner, depth + 1);
      }
      const txt = inner.join("").replace(/\s+/g, " ").trim();
      if (txt) out.push(`${marker} ${txt}\n`);
    } else {
      const t = inlineText(n);
      if (t) out.push("\n- " + t + "\n");
    }
    return;
  }
  if (name === "hr") {
    out.push("\n\n---\n");
    return;
  }
  if (name === "img") {
    const src = attr(n, "src");
    const alt = (attr(n, "alt") || "").trim();
    if (src && !/^data:/i.test(src)) out.push("\n\n![alt: " + alt + "](" + src + ")\n");
    return;
  }
  if (name === "td" || name === "th") {
    out.push(" " + (inlineText(n) || "") + " |");
    return;
  }
  if (name === "tr") {
    const cells = (n.children || []).filter(
      (c) => isElement(c) && (tagName(c) === "td" || tagName(c) === "th")
    );
    const vals = cells.map((c) => inlineText(c).replace(/\|/g, "\\|"));
    if (vals.length) out.push("\n| " + vals.join(" | ") + " |");
    return;
  }
  if (name === "table") {
    let firstTr = null;
    for (const c of n.children || []) {
      if (isElement(c) && tagName(c) === "tr") {
        firstTr = c;
        break;
      }
    }
    for (const c of n.children || []) renderNode(c, out, depth + 1);
    if (firstTr) {
      const cells = (firstTr.children || []).filter(
        (c) => isElement(c) && (tagName(c) === "td" || tagName(c) === "th")
      );
      if (cells.length) out.push("\n|" + cells.map(() => " --- |").join(""));
    }
    out.push("\n");
    return;
  }
  if (name === "figure") {
    for (const c of n.children || []) renderNode(c, out, depth + 1);
    return;
  }
  if (name === "figcaption") {
    const t = inlineText(n);
    if (t) out.push("\n*" + t + "*\n");
    return;
  }
  if (name === "dl") {
    for (const c of n.children || []) renderNode(c, out, depth + 1);
    return;
  }
  if (name === "dt" || name === "dd") {
    const t = inlineText(n);
    if (t) out.push("\n**" + t + "**\n");
    return;
  }
  // any other element: recurse children
  for (const c of n.children || []) renderNode(c, out, depth + 1);
}

function nodeToMarkdown(contentNode) {
  listStack = [];
  const out = [];
  renderNode(contentNode, out);
  let md = out.join("");
  md = md.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  return md;
}

// ---------- main parse ----------

export function parseArticle(html, baseUrl) {
  const doc = parseDocument(html, { decodeEntities: false });
  const title = extractTitle(doc);
  const author = extractAuthor(doc);
  const publishedAt = extractDate(doc);
  const image = extractImage(doc, baseUrl);
  const description = extractDescription(doc);

  const content = findMainContent(doc);
  let markdown = nodeToMarkdown(content);

  if (title && !markdown.startsWith("# ")) {
    markdown = `# ${title.replace(/\s+/g, " ").trim()}\n\n${markdown}`;
  }

  return {
    title,
    author,
    published_at: publishedAt,
    image,
    description,
    markdown,
    word_count: markdown.split(/\s+/).filter(Boolean).length,
  };
}

// ---------- worker ----------

async function resolveBody(request) {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const b = await request.json().catch(() => null);
    return b && typeof b === "object" ? b.url : null;
  }
  const form = await request.formData().catch(() => null);
  return form ? form.get("url") : null;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return json({ ok: true });
    if (request.method === "GET") {
      return json({
        name: "WebReader API",
        description:
          "POST a URL to get clean LLM-ready Markdown plus structured metadata (title, author, published date, main image, description).",
        endpoint: url.origin + "/extract",
        usage: {
          method: "POST",
          body: { url: "https://example.com/article" },
          example:
            'curl -X POST ' +
            url.origin +
            '/extract -H "content-type: application/json" -d \'{"url":"https://example.com/article"}\'',
        },
      });
    }
    if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);

    const target = await resolveBody(request);
    if (!target || typeof target !== "string" || !target.trim())
      return json({ error: 'Missing "url". Send JSON {"url":"https://..."} or form field "url".' }, 400);

    let parsed;
    try {
      parsed = new URL(target.trim());
    } catch {
      return json({ error: "Invalid URL." }, 400);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return json({ error: "Only http/https URLs are allowed." }, 400);

    let resp;
    try {
      resp = await fetch(parsed.toString(), {
        method: "GET",
        headers: {
          "user-agent": USER_AGENT,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "en-US,en;q=0.9",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      return json({ error: "Fetch failed: " + (e.message || e), url: parsed.toString() }, 502);
    }
    if (!resp.ok) return json({ error: "Upstream returned HTTP " + resp.status, url: parsed.toString() }, 502);

    const contentType = resp.headers.get("content-type") || "";
    if (!contentType.includes("html") && !contentType.includes("xml") && !contentType.includes("text/plain"))
      return json({ error: "URL did not return HTML (content-type: " + contentType + ")" }, 415);

    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) return json({ error: "Page too large (> 5 MB)." }, 413);
    const body = new TextDecoder("utf-8").decode(buf);

    const result = parseArticle(body, parsed.toString());
    return json({ url: parsed.toString(), ...result });
  },
};
