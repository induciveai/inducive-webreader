// WebReader API — Inducive (inducive.ai)
// POST a URL -> clean, LLM-ready Markdown + structured metadata.
// Pure fetch + parse in the request path. No LLM call -> marginal cost ~ $0.
//
// Self-contained: only htmlparser2 for parsing; extraction + Markdown are hand-rolled
// to keep the bundle small (deployable through the Cloudflare MCP execute path).

import { DomHandler, Parser } from "htmlparser2";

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

function measureRendered(root) {
  let textLength = 0;
  let paragraphs = 0;
  let elements = 0;
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === "text") textLength += n.data.replace(/\s+/g, " ").trim().length;
    if (isElement(n)) {
      if (SKIP_TAGS.has(tagName(n))) continue;
      elements++;
      if (tagName(n) === "p") paragraphs++;
    }
    for (const child of n.children || []) stack.push(child);
  }
  return { textLength, paragraphs, elements };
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

// ---------- parsing ----------

const CELL_RULE = { closes: ["td", "th"], within: ["tr", "table", "template"] };
const ROW_RULE = {
  closes: ["tr", "caption", "colgroup"],
  within: ["thead", "tbody", "tfoot", "table", "template"],
};
const SECTION_RULE = {
  closes: ["thead", "tbody", "tfoot", "tr", "caption", "colgroup"],
  within: ["table", "template"],
};
const TABLE_RULES = new Map([
  ["td", CELL_RULE],
  ["th", CELL_RULE],
  ["tr", ROW_RULE],
  ["thead", SECTION_RULE],
  ["tbody", SECTION_RULE],
  ["tfoot", SECTION_RULE],
]);

class TableAwareParser extends Parser {
  emitOpenTag(name) {
    const rule = TABLE_RULES.get(name);
    if (rule) this.closeOpenTableParts(rule);
    super.emitOpenTag(name);
  }

  closeOpenTableParts({ closes, within }) {
    let count = 0;
    for (let i = 0; i < this.stack.length && !within.includes(this.stack[i]); i++) {
      if (closes.includes(this.stack[i])) count = i + 1;
    }
    for (let i = 0; i < count; i++) this.cbs.onclosetag(this.stack.shift(), true);
  }
}

function parseHtml(html) {
  const handler = new DomHandler();
  new TableAwareParser(handler, { decodeEntities: false }).end(html);
  return handler.root;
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
  const declared = resolveUrl(
    metaContent(root, ["twitter:image"], ["og:image", "og:image:url"]) ||
      (link && decodeEntities(attr(link, "href"))),
    base
  );
  if (declared) return declared;
  const srcUrl = (n) => resolveUrl(decodeEntities(attr(n, "src")), base);
  const img = findFirst(root, (n) => isElement(n) && tagName(n) === "img" && srcUrl(n));
  return img ? srcUrl(img) : null;
}

function extractDescription(root) {
  return metaContent(root, ["description", "twitter:description"], ["og:description"]) || null;
}

function resolveUrl(raw, base) {
  if (!raw || !raw.trim()) return null;
  try {
    const url = new URL(raw, base);
    return url.protocol === "data:" || url.protocol === "javascript:" ? null : url.toString();
  } catch {
    return null;
  }
}

function documentBase(root, pageUrl) {
  const base = findFirst(root, (n) => isElement(n) && tagName(n) === "base" && attr(n, "href"));
  return (base && resolveUrl(decodeEntities(attr(base, "href")), pageUrl)) || pageUrl;
}

function absolutizeUrls(root, base) {
  forEachNode(root, (n) => {
    if (!isElement(n)) return;
    const name = tagName(n);
    if (name === "a") {
      const href = decodeEntities(attr(n, "href") || "").trim();
      const url = href.startsWith("#") ? href : resolveUrl(href, base);
      n.attribs.href = url && !url.startsWith("mailto:") ? url : "";
    } else if (name === "img") {
      n.attribs.src = resolveUrl(decodeEntities(attr(n, "src")), base) || "";
    }
  });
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

function classHasNoise(cls, exemptWord) {
  const tokens = cls.toLowerCase().split(/[\s\-_:]+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t !== exemptWord && NOISE_WORDS.has(t) && !CONTENT_WORDS.has(tokens[i - 1])) return true;
  }
  return false;
}

const HEADING = /^h[1-6]$/;
const HEADING_OR_TERM = /^(h[1-6]|dt|dd)$/;
const CHROME_ID_WORDS = new Set([
  "banner", "comment", "comments", "related", "share", "social", "newsletter", "subscribe",
  "promo", "sponsor", "advert", "ad", "ads", "popup", "recommendation", "recirculation",
  "sidebar", "footer", "consent", "notice",
]);

const hasChromeWord = (id) => id.toLowerCase().split(/[\s\-_:]+/).some((word) => CHROME_ID_WORDS.has(word));

const isHeading = (n) => isElement(n) && HEADING.test(tagName(n));

function idNamesContentTopic(n, id) {
  if (!classHasNoise(id)) return false;
  const name = tagName(n);
  if (HEADING_OR_TERM.test(name)) return true;
  return name === "section" && !hasChromeWord(id) && Boolean(findFirst(n, isHeading));
}

const isLandmark = (n) => isElement(n) && (tagName(n) === "article" || tagName(n) === "main");

function closestLandmark(n) {
  let p = n.parent;
  while (p && !isLandmark(p)) p = p.parent;
  return p;
}

function isArticleHeader(n) {
  return Boolean(closestLandmark(n) && findFirst(n, (c) => isElement(c) && tagName(c) === "h1"));
}

function isInsideDefinition(n) {
  for (let p = n.parent; p; p = p.parent) {
    if (isElement(p) && tagName(p) === "dd") return true;
  }
  return false;
}

function isNoiseElement(n) {
  const name = tagName(n);
  if (SKIP_TAGS.has(name)) return true;
  const role = (attr(n, "role") || "").toLowerCase();
  if (SKIP_ROLE.has(role)) return true;
  const id = attr(n, "id") || "";
  const cls = (attr(n, "class") || "") + " " + (idNamesContentTopic(n, id) ? "" : id);
  if (cls.trim() && classHasNoise(cls) && !isInsideDefinition(n) && (classHasNoise(cls, "header") || !isArticleHeader(n))) return true;
  if ((attr(n, "aria-hidden") || "").toLowerCase() === "true") return true;
  return false;
}

const BLOCK = /^(h[1-6]|p|div|section|article|main|header|footer|aside|nav|blockquote|pre|ul|ol|li|table|caption|tr|td|th|figure|figcaption|dl|dt|dd|address|details|summary|center|hr)$/;

function scoreContent(el) {
  const { textLength, paragraphs, elements } = measureRendered(el);
  if (textLength < 250) return -1;
  const density = textLength / Math.max(1, elements);
  // paragraphs matter most, then tight text density, then a mild log length bonus
  return paragraphs * 50 + density * 40 + Math.log10(textLength + 1) * 100;
}

function widenFragmentToLandmark(el) {
  if (isLandmark(el)) return el;
  const landmark = closestLandmark(el);
  if (!landmark || isNoiseElement(landmark)) return el;
  const isFragment = measureRendered(el).textLength < measureRendered(landmark).textLength / 2;
  return isFragment ? landmark : el;
}

const CONTENT_CLASS_RE = /(^|[\s\-_])(article|post|entry|content|story|main|body)([\s\-_]|$)/i;

function findMainContent(root) {
  let best = null;
  let bestScore = 0;
  const candidates = findAll(root, (n) => {
    if (!isElement(n)) return false;
    const name = tagName(n);
    if (name === "html" || name === "body") return false;
    const cls = (attr(n, "class") || "") + " " + (attr(n, "id") || "");
    return (isLandmark(n) || CONTENT_CLASS_RE.test(cls)) && !isNoiseElement(n);
  });
  for (const c of candidates) {
    const s = scoreContent(c);
    if (s > bestScore) {
      bestScore = s;
      best = c;
    }
  }
  if (best && bestScore > 0) return widenFragmentToLandmark(best);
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

const HEADING_ANCHOR_MARK = /^[¶#§]$/;

function renderChildren(n, depth) {
  const out = [];
  for (const c of n.children || []) inlineRender(c, out, depth + 1);
  return out.join("");
}

function pushTrimmed(out, raw, wrap) {
  const spaced = raw.replace(/\s+/g, " ");
  const text = spaced.trim();
  if (!text) {
    out.push(spaced);
    return;
  }
  const before = spaced.startsWith(" ") ? " " : "";
  const after = spaced.endsWith(" ") ? " " : "";
  out.push(before + wrap(text) + after);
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
      const href = attr(n, "href") || "";
      const inner = renderChildren(n, depth);
      if (href.startsWith("#") && HEADING_ANCHOR_MARK.test(inner.trim())) return;
      const isLinkable = href && !href.startsWith("#");
      pushTrimmed(out, inner, (text) => (isLinkable ? `[${text}](${href})` : text));
      return;
    }
    case "img": {
      const src = attr(n, "src");
      const alt = (attr(n, "alt") || "").trim();
      if (src) out.push(` ![${alt}](${src}) `);
      return;
    }
    case "strong":
    case "b":
      pushTrimmed(out, renderChildren(n, depth), (text) => `**${text}**`);
      return;
    case "em":
    case "i":
      pushTrimmed(out, renderChildren(n, depth), (text) => `*${text}*`);
      return;
    case "code":
      pushTrimmed(out, textOf(n), (text) => `\`${text}\``);
      return;
    default: {
      const gap = BLOCK.test(name) ? " " : "";
      out.push(gap);
      for (const c of n.children || []) inlineRender(c, out, depth + 1);
      out.push(gap);
    }
  }
}

function inlineText(n, depth = 0) {
  const out = [];
  inlineRender(n, out, depth);
  return out.join("").replace(/\s+/g, " ").trim();
}

const breaksRun = (n) => isElement(n) && (BLOCK.test(tagName(n)) || tagName(n) === "br" || tagName(n) === "img");

const isVisible = (n) =>
  n.type === "text" || (isElement(n) && !isNoiseElement(n) && (tagName(n) !== "img" || Boolean(attr(n, "src"))));

function visibleCopy(n, depth) {
  if (!isElement(n) || depth > 200) return n;
  const children = (n.children || []).filter(isVisible).map((c) => visibleCopy(c, depth + 1));
  return { type: n.type, name: n.name, attribs: n.attribs, children };
}

function flowNodes(n, depth) {
  if (depth > 200) return [];
  return (n.children || []).filter(isVisible).flatMap((c) => {
    if (c.type === "text" || breaksRun(c)) return [c];
    return findFirst(c, breaksRun) ? flowNodes(c, depth + 1) : [visibleCopy(c, depth + 1)];
  });
}

function renderFlow(n, out, depth) {
  let run = [];
  const flush = () => {
    const text = run.join("").replace(/\s+/g, " ").trim();
    if (text) out.push(text);
    run = [];
  };
  for (const c of flowNodes(n, depth)) {
    if (breaksRun(c)) {
      flush();
      renderNode(c, out, depth + 1);
    } else inlineRender(c, run, depth + 1);
  }
  flush();
}

function tableCells(row) {
  return (row.children || []).filter(
    (c) => isElement(c) && (tagName(c) === "td" || tagName(c) === "th")
  );
}

function unwrapTableSection(node) {
  if (!isElement(node) || !/^(thead|tbody|tfoot)$/.test(tagName(node))) return [node];
  return isNoiseElement(node) ? [] : node.children || [];
}

function isHeaderCandidate(node) {
  return isElement(node) && tagName(node) === "tr" && !isNoiseElement(node) && tableCells(node).length > 0;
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
    renderFlow(n, inner, depth);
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
    out.splice(before, 0, "\n");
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
    if (src) out.push("\n\n![alt: " + alt + "](" + src + ")\n");
    return;
  }
  if (name === "td" || name === "th") {
    out.push(" " + (inlineText(n) || "") + " |");
    return;
  }
  if (name === "tr") {
    const vals = tableCells(n).map((c) => inlineText(c).replace(/\|/g, "\\|"));
    if (vals.length) out.push("\n| " + vals.join(" | ") + " |");
    return;
  }
  if (name === "table") {
    const parts = (n.children || []).flatMap(unwrapTableSection);
    const headerRow = parts.find((c) => isHeaderCandidate(c));
    for (const c of parts) {
      renderNode(c, out, depth + 1);
      if (c === headerRow) out.push("\n|" + tableCells(c).map(() => " --- |").join(""));
    }
    out.push("\n");
    return;
  }
  if (name === "figcaption") {
    const t = inlineText(n);
    if (t) out.push("\n*" + t + "*\n");
    return;
  }
  if (name === "dt") {
    const t = inlineText(n);
    if (t) out.push("\n**" + t + "**\n");
    return;
  }
  if (name === "br") {
    out.push("\n");
    return;
  }
  const edge = BLOCK.test(name) ? "\n" : "";
  out.push(edge);
  renderFlow(n, out, depth);
  out.push(edge);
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
  const doc = parseHtml(html);
  const title = extractTitle(doc);
  const author = extractAuthor(doc);
  const publishedAt = extractDate(doc);
  const base = documentBase(doc, baseUrl);
  const image = extractImage(doc, base);
  const description = extractDescription(doc);

  const content = findMainContent(doc);
  absolutizeUrls(content, base);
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

const SECRET_HEADER = "x-inducive-webreader-secret";
const FETCH_TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 5;

// Hostnames we refuse outright (checked before any network access).
const BLOCKED_HOST_EXACT = new Set([
  "localhost", "metadata", "metadata.google.internal",
  "cloudflare.com", "workers.dev", "pages.dev", "cloudflare-dns.com",
  "r2.dev", "tunnel.dev", "ngrok.dev", "ngrok-free.dev", "app.github.dev",
]);
const ALLOWED_HOST_EXACT = new Set(["developers.cloudflare.com"]);
const BLOCKED_HOST_SUFFIXES = [
  ".localhost", ".local", ".internal", ".home", ".lan", ".corp", ".test",
  ".example", ".invalid", ".onion",
  // Cloudflare-internal / selector hosts
  ".workers.dev", ".pages.dev", ".cloudflare.com", ".cloudflare-dns.com",
  ".cloudflareclient.com", ".cloudflareaccess.com", ".trycloudflare.com",
  ".tunnel.dev", ".cloudflarewarp.com", ".cfargotunnel.com", ".r2.dev",
  ".ngrok.dev", ".ngrok-free.dev", ".app.github.dev",
];

function isIPv4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = [m[1], m[2], m[3], m[4]].map((x) => parseInt(x, 10));
  if (o.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return o;
}

function ipv4Private(o) {
  const [a, b, c, d] = o;
  if (a === 0 || a === 10 || a === 127) return true; // 0/8, 10/8, 127/8 loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  if (a === 169 && b === 254) return true; // 169.254/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 0) return true; // 192.0.0/24 + 192.0.2/24
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113/24
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function ipv6Private(addr) {
  const a = addr.toLowerCase();
  if (a === "::" || a === "::1") return true; // unspecified + loopback
  if (/^fe[89ab]/.test(a)) return true; // fe80::/10 link-local
  if (/^f[cd]/.test(a)) return true; // fc00::/7 ULA
  if (/^ff/.test(a)) return true; // multicast
  if (a.startsWith("::ffff:")) return true; // IPv4-mapped
  if (a.includes("2001:db8")) return true; // documentation
  return false;
}

// Integer form e.g. http://2130706433 => 127.0.0.1
function intToIPv4(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

function hostBlocked(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;
  if (/^\d+$/.test(h)) {
    const n = Number(h);
    if (n <= 0xffffffff) return ipv4Private(intToIPv4(n));
    return true;
  }
  const v4 = isIPv4(h);
  if (v4) return ipv4Private(v4);
  if (h.includes(":")) return ipv6Private(h);
  if (!h.includes(".")) return true; // a bare single-label host (e.g. "intranet")
  if (ALLOWED_HOST_EXACT.has(h)) return false;
  if (BLOCKED_HOST_EXACT.has(h)) return true;
  for (const s of BLOCKED_HOST_SUFFIXES) if (h.endsWith(s)) return true;
  return false;
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Parse + validate a target URL. Throws {status,message} on any refusal.
function validateTarget(raw) {
  const text = String(raw || "").trim();
  if (!text) throw httpError(400, 'Missing "url". Send JSON {"url":"https://..."} or form field "url".');
  let u;
  try {
    u = new URL(text);
  } catch {
    throw httpError(400, "Invalid URL.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw httpError(400, "Only http/https URLs are allowed.");
  if (u.username || u.password)
    throw httpError(400, "URLs with embedded credentials are not allowed.");
  if (hostBlocked(u.hostname))
    throw httpError(403, "Refusing to fetch this address (private, link-local or internal network).");
  return u;
}

// Constant-time string compare (never leaks the secret length/diffs via timing).
function safeEqual(a, b) {
  const la = a.length, lb = b.length;
  let diff = la ^ lb;
  const max = Math.max(la, lb);
  for (let i = 0; i < max; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function resolveBody(request) {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const b = await request.json().catch(() => null);
    return b && typeof b === "object" ? b.url : null;
  }
  const form = await request.formData().catch(() => null);
  return form ? form.get("url") : null;
}

function infoPayload(origin) {
  return json({
    name: "WebReader API",
    description:
      "POST a URL to get clean LLM-ready Markdown plus structured metadata (title, author, published date, main image, description).",
    gateway: "https://api.market/store/inducive/webreader",
    usage: {
      method: "POST",
      body: { url: "https://example.com/article" },
      example:
        'curl -X POST https://prod.api.market/api/v1/inducive/webreader/extract -H "x-api-market-key: <your key>" -H "content-type: application/json" -d \'{"url":"https://example.com/article"}\'',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return json({ ok: true });

    // Health check stays public.
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "webreader" });
    }

    // Every other request must carry the shared secret the api.market gateway
    // injects as a backend-authentication header. Anyone calling this Worker
    // directly is told to go through the paid gateway.
    const secret = (env && (env.GATEWAY_SECRET || "")) || "";
    const provided = request.headers.get(SECRET_HEADER) || "";
    if (!secret || !provided || !safeEqual(provided, secret)) {
      return json(
        { error: "Use this API through https://api.market/store/inducive/webreader" },
        401
      );
    }

    if (request.method === "GET") return infoPayload(url.origin);
    if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);

    const target = await resolveBody(request);
    let current;
    try {
      current = validateTarget(target);
    } catch (e) {
      return json({ error: e.message }, e.status || 400);
    }

    let resp;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        resp = await fetch(current.toString(), {
          method: "GET",
          headers: {
            "user-agent": USER_AGENT,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "en-US,en;q=0.9",
          },
          redirect: "manual",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get("location");
          if (!loc) break;
          if (hop === MAX_REDIRECTS) throw httpError(502, "Too many redirects.");
          let next;
          try {
            next = new URL(loc, current);
          } catch {
            break;
          }
          current = validateTarget(next.toString()); // re-validate every hop
          continue;
        }
        break;
      }
    } catch (e) {
      if (e && e.status) return json({ error: e.message }, e.status);
      return json(
        { error: "Fetch failed: " + (e && e.message ? e.message : e), url: current && current.toString() },
        502
      );
    }
    if (!resp.ok) return json({ error: "Upstream returned HTTP " + resp.status, url: current.toString() }, 502);

    const contentType = resp.headers.get("content-type") || "";
    if (!contentType.includes("html") && !contentType.includes("xml") && !contentType.includes("text/plain"))
      return json({ error: "URL did not return HTML (content-type: " + contentType + ")", url: current.toString() }, 415);

    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) return json({ error: "Page too large (> 5 MB).", url: current.toString() }, 413);
    const body = new TextDecoder("utf-8").decode(buf);

    const result = parseArticle(body, current.toString());
    return json({ url: current.toString(), ...result });
  },
};
