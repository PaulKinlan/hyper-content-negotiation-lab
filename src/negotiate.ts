export type NegotiatedFormat = "html" | "markdown" | "jsonld" | "json";

export interface DocSection {
  heading: string;
  level: 2 | 3;
  paragraphs: string[];
}

export interface DocLink {
  label: string;
  href: string;
  rel?: string;
}

export interface StructuredDoc {
  slug: string;
  title: string;
  author: string;
  published: string;
  url: string;
  summary: string;
  headings: string[];
  sections: DocSection[];
  links: DocLink[];
  tags: string[];
  sourceHtmlBytes?: number;
  sourceFormat?: "builtin" | "remote";
}

export interface RenderedRepresentation {
  format: NegotiatedFormat;
  contentType: string;
  body: string;
  byteLength: number;
  estTokens: number;
}

export interface AcceptCandidateEvaluation {
  format: NegotiatedFormat;
  mediaType: string;
  matchedRange: string;
  q: number;
  specificity: number;
  serverPriority: number;
}

export interface AcceptNegotiationResult {
  format: NegotiatedFormat;
  contentType: string;
  q: number;
  matchedRange: string;
  source: "query" | "accept" | "default";
  acceptable: boolean;
  candidates: AcceptCandidateEvaluation[];
}

export type UrlValidationResult =
  | {
      ok: true;
      url: URL;
      normalizedUrl: string;
    }
  | {
      ok: false;
      error: string;
      code: "INVALID_URL" | "SSRF_BLOCKED";
    };

export const FORMAT_CONTENT_TYPES: Record<NegotiatedFormat, string> = {
  html: "text/html; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  jsonld: "application/ld+json; charset=utf-8",
  json: "application/json; charset=utf-8",
};

const QUERY_FORMAT_ALIASES: Record<string, NegotiatedFormat> = {
  html: "html",
  htm: "html",
  markdown: "markdown",
  md: "markdown",
  "text/markdown": "markdown",
  jsonld: "jsonld",
  "json-ld": "jsonld",
  ldjson: "jsonld",
  "application/ld+json": "jsonld",
  json: "json",
  "application/json": "json",
};

interface SupportedMediaType {
  format: NegotiatedFormat;
  mediaType: string;
  type: string;
  subtype: string;
  serverPriority: number;
  exactOnly?: boolean;
}

const SUPPORTED_MEDIA_TYPES: readonly SupportedMediaType[] = [
  { format: "html", mediaType: "text/html", type: "text", subtype: "html", serverPriority: 1 },
  {
    format: "html",
    mediaType: "application/xhtml+xml",
    type: "application",
    subtype: "xhtml+xml",
    serverPriority: 2,
    exactOnly: true,
  },
  { format: "markdown", mediaType: "text/markdown", type: "text", subtype: "markdown", serverPriority: 3 },
  {
    format: "markdown",
    mediaType: "text/x-markdown",
    type: "text",
    subtype: "x-markdown",
    serverPriority: 4,
    exactOnly: true,
  },
  {
    format: "markdown",
    mediaType: "application/markdown",
    type: "application",
    subtype: "markdown",
    serverPriority: 5,
    exactOnly: true,
  },
  {
    format: "jsonld",
    mediaType: "application/ld+json",
    type: "application",
    subtype: "ld+json",
    serverPriority: 6,
  },
  {
    format: "json",
    mediaType: "application/json",
    type: "application",
    subtype: "json",
    serverPriority: 7,
  },
  {
    format: "markdown",
    mediaType: "text/plain",
    type: "text",
    subtype: "plain",
    serverPriority: 8,
    exactOnly: true,
  },
];

export const BUILTIN_DOCS: readonly StructuredDoc[] = [
  {
    slug: "hyper-content-negotiation",
    title: "Hyper Content Negotiation: One Canonical URL, Multiple Representations",
    author: "Paul Kinlan",
    published: "2026-10-14",
    url: "https://aifoc.us/hyper-content-negotiation/",
    summary:
      "HTTP Accept negotiation enables a single canonical URI to deliver styled HTML to browsers, compact Markdown to text-oriented readers, and typed JSON-LD graphs to structured consumers without duplicate endpoints.",
    headings: [
      "The Token Overhead of HTML Chrome",
      "RFC 9110 Accept Header Mechanics",
      "Vary: Accept and Shared Edge Caching",
      "Discoverability via Link Alternates",
      "Failure Modes in Naive Content Proxies",
    ],
    sections: [
      {
        heading: "The Token Overhead of HTML Chrome",
        level: 2,
        paragraphs: [
          "Web pages built for interactive visual layout carry substantial structural overhead: stylesheet declarations, inline SVG icons, navigation bars, ARIA landmarks, wrapper elements, and script tags.",
          "When an automated client fetches a styled HTML page directly into a bounded context window, 65% to 85% of the transferred bytes and tokens describe presentation chrome rather than document prose or reference links.",
          "Stripping tags after fetching wastes both origin egress and client parser cycles, while fragile heuristics can drop headings, tables, or attribution metadata.",
        ],
      },
      {
        heading: "RFC 9110 Accept Header Mechanics",
        level: 2,
        paragraphs: [
          "RFC 9110 Section 12.5.1 defines proactive content negotiation via the Accept request header. Clients list acceptable media ranges accompanied by optional quality weights (q-values between 0.000 and 1.000).",
          "Specificity governs tie-breaking before server preference: an exact media type such as text/markdown outranks a type wildcard such as text/*, which outranks */*. A q-value of 0 explicitly excludes a representation.",
          "By evaluating Accept on the canonical resource URI /docs/:slug, one URL serves human browsers (text/html), text parsers (text/markdown), and linked-data pipelines (application/ld+json) without fragmenting URLs.",
        ],
      },
      {
        heading: "Vary: Accept and Shared Edge Caching",
        level: 2,
        paragraphs: [
          "A negotiated endpoint without a Vary: Accept response header causes cache poisoning across client classes: an edge cache storing text/markdown under the canonical key would serve Markdown bytes to the next browser request.",
          "Emitting Vary: Accept instructs intermediate CDNs and browser caches to partition cache entries by the negotiated Accept header value alongside the request URI.",
        ],
      },
      {
        heading: "Discoverability via Link Alternates",
        level: 2,
        paragraphs: [
          "Clients that cannot set custom Accept headers—such as browser address bars or static crawlers—rely on explicit hypermedia links. Responses include HTTP Link headers and HTML <link rel=\"alternate\"> elements pointing to ?format=markdown and ?format=jsonld.",
          "This preserves one primary URI as the canonical identifier while exposing deterministic format overrides for inspection and debugging.",
        ],
      },
      {
        heading: "Failure Modes in Naive Content Proxies",
        level: 2,
        paragraphs: [
          "Edge transformers that fetch arbitrary remote URLs without validating target hostnames and resolved IP ranges introduce Server-Side Request Forgery (SSRF) exposure against loopback interfaces and cloud metadata endpoints.",
          "Production edge negotiators enforce HTTPS-only transport, private CIDR rejection on every redirect hop, bounded read streams, and strict request timeouts.",
        ],
      },
    ],
    links: [
      { label: "Hyper Content Negotiation essay", href: "https://aifoc.us/hyper-content-negotiation/", rel: "canonical" },
      { label: "Hypermedia systems overview", href: "https://aifoc.us/hypermedia/", rel: "related" },
      { label: "A link is all you need", href: "https://aifoc.us/a-link-is-all-you-need/", rel: "related" },
      { label: "RFC 9110 Section 12.5.1 (Accept)", href: "https://www.rfc-editor.org/rfc/rfc9110#section-12.5.1", rel: "spec" },
      { label: "Schema.org Article vocabulary", href: "https://schema.org/Article", rel: "spec" },
    ],
    tags: ["http", "content-negotiation", "rfc-9110", "markdown", "json-ld", "hypermedia"],
    sourceFormat: "builtin",
  },
  {
    slug: "capability-islands",
    title: "Capability Islands: Declarative Actions Inside Bounded HTML",
    author: "Paul Kinlan",
    published: "2026-10-22",
    url: "https://aifoc.us/hypermedia/",
    summary:
      "Capability islands expose explicit server-verified actions and typed schemas within hypermedia documents, separating read representations from state-mutating operations.",
    headings: [
      "Separating Representation From Action",
      "Declarative Hypermedia Affordances",
      "Least-Privilege Scope and Origin Boundaries",
      "Deterministic Validation on the Server",
    ],
    sections: [
      {
        heading: "Separating Representation From Action",
        level: 2,
        paragraphs: [
          "Traditional single-page applications bundle application state, presentation markup, and mutation endpoints inside opaque client scripts. Automated tools inspecting those pages cannot distinguish read-only content from side-effectful controls.",
          "Capability islands anchor every permitted action in standard HTML forms, Link relations, or typed action descriptors serialized alongside the resource.",
        ],
      },
      {
        heading: "Declarative Hypermedia Affordances",
        level: 2,
        paragraphs: [
          "When a server renders a capability boundary declaratively—specifying HTTP method, target URI, required input schema, and media type—clients inspect the exact contract without executing untrusted imperative bundles.",
          "Negotiating the same URI as application/ld+json or text/markdown preserves the action inventory while eliminating visual layout markup.",
        ],
      },
      {
        heading: "Least-Privilege Scope and Origin Boundaries",
        level: 2,
        paragraphs: [
          "Each capability token or form endpoint binds strictly to its origin, path prefix, and expiry window. Cross-origin embedding relies on explicit Content-Security-Policy frame-ancestors directives rather than ambient cookies.",
        ],
      },
      {
        heading: "Deterministic Validation on the Server",
        level: 2,
        paragraphs: [
          "Client hints never substitute for server-side verification. Every form submission or API call validates schema constraints, authorization headers, and rate limits at the edge boundary before mutating state.",
        ],
      },
    ],
    links: [
      { label: "Hypermedia essay on aifoc.us", href: "https://aifoc.us/hypermedia/", rel: "canonical" },
      { label: "Hyper Content Negotiation", href: "https://aifoc.us/hyper-content-negotiation/", rel: "related" },
      { label: "RFC 8288 Web Linking", href: "https://www.rfc-editor.org/rfc/rfc8288", rel: "spec" },
      { label: "HTML Forms Standard", href: "https://html.spec.whatwg.org/multipage/forms.html", rel: "spec" },
    ],
    tags: ["hypermedia", "capabilities", "forms", "security", "http"],
    sourceFormat: "builtin",
  },
  {
    slug: "zero-js-wasm",
    title: "Zero-JS Wasm & Hypermedia: Deterministic Compute Without Hydration",
    author: "Paul Kinlan",
    published: "2026-11-03",
    url: "https://aifoc.us/a-link-is-all-you-need/",
    summary:
      "Combining server-negotiated hypermedia with portable edge computation removes client hydration overhead while retaining crisp interactive telemetry and verifiable wire contracts.",
    headings: [
      "Hydration Cost on Document Workloads",
      "Edge Transformation With Portable Modules",
      "Safe DOM Construction Without Template Injection",
      "Measurable Payload Budgets",
    ],
    sections: [
      {
        heading: "Hydration Cost on Document Workloads",
        level: 2,
        paragraphs: [
          "Shipping megabytes of framework runtime and duplicate JSON hydration state for predominantly textual resources delays interaction and inflates parse time across both browsers and headless fetchers.",
          "Moving format compilation and schema mapping to edge isolates delivers ready-to-read bytes over HTTP without client-side boot latency.",
        ],
      },
      {
        heading: "Edge Transformation With Portable Modules",
        level: 2,
        paragraphs: [
          "Pure transformation modules written in strict TypeScript or compiled WebAssembly execute identically across local Node test runners and edge worker isolates.",
          "Because the parser and serializer operate solely on deterministic inputs and standard Web APIs such as TextEncoder and CompressionStream, every output byte count is reproducible.",
        ],
      },
      {
        heading: "Safe DOM Construction Without Template Injection",
        level: 2,
        paragraphs: [
          "Interactive inspection surfaces require minimal client scripts that construct DOM nodes strictly through document.createElement and textContent, avoiding HTML string interpolation and innerHTML sinks.",
          "Strict Content-Security-Policy rules with script-src 'self' eliminate inline script execution surfaces while permitting live HTTP header inspection.",
        ],
      },
      {
        heading: "Measurable Payload Budgets",
        level: 2,
        paragraphs: [
          "Tracking raw UTF-8 byte length, gzip transfer size, and estimated token count (~chars/4) exposes the exact bandwidth and context cost of each media representation.",
          "Across typical technical essays, Markdown and JSON-LD representations reduce payload size by 65% to 80% relative to full HTML documents.",
        ],
      },
    ],
    links: [
      { label: "A link is all you need", href: "https://aifoc.us/a-link-is-all-you-need/", rel: "canonical" },
      { label: "Hyper Content Negotiation", href: "https://aifoc.us/hyper-content-negotiation/", rel: "related" },
      { label: "WebAssembly Core Specification", href: "https://webassembly.github.io/spec/core/", rel: "spec" },
      { label: "Fetch Living Standard", href: "https://fetch.spec.whatwg.org/", rel: "spec" },
    ],
    tags: ["wasm", "hypermedia", "edge", "performance", "security"],
    sourceFormat: "builtin",
  },
];

export function getBuiltinDoc(slug: string): StructuredDoc | undefined {
  const normalized = slug.trim().replace(/^\/+|\/+$/g, "");
  return BUILTIN_DOCS.find((doc) => doc.slug === normalized);
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

/**
 * Deterministic token heuristic (~chars/4) used to compare representation density.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export async function measureGzipBytes(text: string): Promise<number> {
  const raw = utf8Encoder.encode(text);
  if (typeof CompressionStream !== "function") {
    // Fallback deterministic estimate if CompressionStream is unavailable.
    return Math.max(20, Math.round(raw.byteLength * 0.48));
  }
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = await new Response(stream).arrayBuffer();
  return compressed.byteLength;
}

interface ParsedMediaRange {
  type: string;
  subtype: string;
  rawRange: string;
  q: number;
}

function splitAcceptEntries(header: string): string[] {
  const entries: string[] = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === "," && !inQuotes) {
      if (current.trim()) entries.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) entries.push(current.trim());
  return entries;
}

function parseMediaRange(entry: string): ParsedMediaRange | null {
  const parts = entry.split(";").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const mediaPart = parts[0].toLowerCase();
  const slashIdx = mediaPart.indexOf("/");
  if (slashIdx <= 0 || slashIdx === mediaPart.length - 1) return null;

  const type = mediaPart.slice(0, slashIdx).trim();
  const subtype = mediaPart.slice(slashIdx + 1).trim();
  if (!type || !subtype) return null;

  let q = 1.0;
  for (let i = 1; i < parts.length; i += 1) {
    const param = parts[i];
    const eqIdx = param.indexOf("=");
    if (eqIdx === -1) continue;
    const key = param.slice(0, eqIdx).trim().toLowerCase();
    const rawVal = param.slice(eqIdx + 1).trim().replace(/^"|"$/g, "");
    if (key === "q") {
      if (!/^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(rawVal)) {
        return null;
      }
      q = Number(rawVal);
    }
  }

  return {
    type,
    subtype,
    rawRange: `${type}/${subtype}`,
    q,
  };
}

function matchSpecificity(range: ParsedMediaRange, candidate: SupportedMediaType): number {
  if (range.type === candidate.type && range.subtype === candidate.subtype) return 3;
  if (candidate.exactOnly) return 0;
  if (range.type === candidate.type && range.subtype === "*") return 2;
  if (range.type === "*" && range.subtype === "*") return 1;
  return 0;
}

/**
 * Parses an HTTP Accept header (RFC 9110 Section 12.5.1) and optional ?format= override.
 */
export function parseAcceptHeader(
  acceptHeader: string | null | undefined,
  queryFormat?: string | null
): AcceptNegotiationResult {
  const normalizedQuery = queryFormat?.trim().toLowerCase() ?? "";
  if (normalizedQuery && normalizedQuery in QUERY_FORMAT_ALIASES) {
    const format = QUERY_FORMAT_ALIASES[normalizedQuery];
    return {
      format,
      contentType: FORMAT_CONTENT_TYPES[format],
      q: 1,
      matchedRange: `?format=${normalizedQuery}`,
      source: "query",
      acceptable: true,
      candidates: [],
    };
  }

  const rawAccept = acceptHeader?.trim() ?? "";
  if (!rawAccept) {
    return {
      format: "html",
      contentType: FORMAT_CONTENT_TYPES.html,
      q: 1,
      matchedRange: "*/*",
      source: "default",
      acceptable: true,
      candidates: [],
    };
  }

  const parsedRanges = splitAcceptEntries(rawAccept)
    .map(parseMediaRange)
    .filter((item): item is ParsedMediaRange => item !== null);

  if (parsedRanges.length === 0) {
    return {
      format: "html",
      contentType: FORMAT_CONTENT_TYPES.html,
      q: 1,
      matchedRange: "*/*",
      source: "default",
      acceptable: false,
      candidates: [],
    };
  }

  const evaluated: AcceptCandidateEvaluation[] = [];

  for (const candidate of SUPPORTED_MEDIA_TYPES) {
    let bestSpec = 0;
    let bestQ = -1;
    let bestRange = "";

    for (const range of parsedRanges) {
      const spec = matchSpecificity(range, candidate);
      if (spec === 0) continue;
      if (spec > bestSpec || (spec === bestSpec && range.q > bestQ)) {
        bestSpec = spec;
        bestQ = range.q;
        bestRange = range.rawRange;
      }
    }

    if (bestSpec > 0 && bestQ > 0) {
      evaluated.push({
        format: candidate.format,
        mediaType: candidate.mediaType,
        matchedRange: bestRange,
        q: bestQ,
        specificity: bestSpec,
        serverPriority: candidate.serverPriority,
      });
    }
  }

  if (evaluated.length === 0) {
    return {
      format: "html",
      contentType: FORMAT_CONTENT_TYPES.html,
      q: 0,
      matchedRange: rawAccept,
      source: "default",
      acceptable: false,
      candidates: [],
    };
  }

  evaluated.sort((a, b) => {
    if (b.q !== a.q) return b.q - a.q;
    if (b.specificity !== a.specificity) return b.specificity - a.specificity;
    return a.serverPriority - b.serverPriority;
  });

  const winner = evaluated[0];
  return {
    format: winner.format,
    contentType: FORMAT_CONTENT_TYPES[winner.format],
    q: winner.q,
    matchedRange: winner.matchedRange,
    source: winner.matchedRange === "*/*" && parsedRanges.length === 1 ? "default" : "accept",
    acceptable: true,
    candidates: evaluated,
  };
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function yamlSafeScalar(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function renderDocAsMarkdown(doc: StructuredDoc): RenderedRepresentation {
  const lines: string[] = [
    "---",
    `title: ${yamlSafeScalar(doc.title)}`,
    `author: ${yamlSafeScalar(doc.author)}`,
    `published: ${yamlSafeScalar(doc.published)}`,
    `url: ${yamlSafeScalar(doc.url)}`,
    `tags: [${doc.tags.map(yamlSafeScalar).join(", ")}]`,
    "---",
    "",
    `# ${doc.title}`,
    "",
  ];

  if (doc.summary) {
    lines.push(`> ${doc.summary}`, "");
  }

  for (const section of doc.sections) {
    const hashes = section.level === 3 ? "###" : "##";
    lines.push(`${hashes} ${section.heading}`, "");
    for (const paragraph of section.paragraphs) {
      lines.push(paragraph, "");
    }
  }

  if (doc.links.length > 0) {
    lines.push("## References", "");
    for (const link of doc.links) {
      const relNote = link.rel ? ` (${link.rel})` : "";
      lines.push(`- [${link.label}](${link.href})${relNote}`);
    }
    lines.push("");
  }

  const body = lines.join("\n").trimEnd() + "\n";
  return {
    format: "markdown",
    contentType: FORMAT_CONTENT_TYPES.markdown,
    body,
    byteLength: utf8ByteLength(body),
    estTokens: estimateTokens(body),
  };
}

function buildJsonLdObject(doc: StructuredDoc, canonicalUrl: string): Record<string, unknown> {
  const articleBody = doc.sections
    .map((sec) => `${sec.heading}\n\n${sec.paragraphs.join("\n\n")}`)
    .join("\n\n");

  return {
    "@context": "https://schema.org",
    "@type": "Article",
    "@id": canonicalUrl,
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": canonicalUrl,
    },
    url: doc.url,
    headline: doc.title,
    name: doc.title,
    description: doc.summary,
    datePublished: doc.published,
    author: {
      "@type": "Person",
      name: doc.author,
    },
    keywords: doc.tags,
    articleSection: doc.headings,
    hasPart: doc.sections.map((section, idx) => ({
      "@type": "WebPageElement",
      position: idx + 1,
      name: section.heading,
      text: section.paragraphs.join("\n\n"),
    })),
    citation: doc.links.map((link) => ({
      "@type": "CreativeWork",
      name: link.label,
      url: link.href,
    })),
    articleBody,
  };
}

export function renderDocAsJsonLd(doc: StructuredDoc, canonicalUrl: string): RenderedRepresentation {
  const payload = buildJsonLdObject(doc, canonicalUrl);
  const body = JSON.stringify(payload, null, 2) + "\n";
  return {
    format: "jsonld",
    contentType: FORMAT_CONTENT_TYPES.jsonld,
    body,
    byteLength: utf8ByteLength(body),
    estTokens: estimateTokens(body),
  };
}

export function renderDocAsJson(doc: StructuredDoc): RenderedRepresentation {
  const payload = {
    slug: doc.slug,
    title: doc.title,
    author: doc.author,
    published: doc.published,
    url: doc.url,
    summary: doc.summary,
    tags: doc.tags,
    headings: doc.headings,
    sections: doc.sections,
    links: doc.links,
  };
  const body = JSON.stringify(payload, null, 2) + "\n";
  return {
    format: "json",
    contentType: FORMAT_CONTENT_TYPES.json,
    body,
    byteLength: utf8ByteLength(body),
    estTokens: estimateTokens(body),
  };
}

export function renderDocAsHtml(doc: StructuredDoc, canonicalUrl: string): RenderedRepresentation {
  const jsonLdScript = JSON.stringify(buildJsonLdObject(doc, canonicalUrl))
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  const separator = canonicalUrl.includes("?") ? "&" : "?";
  const markdownUrl = `${canonicalUrl}${separator}format=markdown`;
  const jsonLdUrl = `${canonicalUrl}${separator}format=jsonld`;
  const jsonUrl = `${canonicalUrl}${separator}format=json`;

  const tocHtml = doc.sections
    .map((section, index) => `<li><a href="#section-${index + 1}">${escapeHtml(section.heading)}</a></li>`)
    .join("");

  const sectionsHtml = doc.sections
    .map((section, index) => {
      const tag = section.level === 3 ? "h3" : "h2";
      const paragraphsHtml = section.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n          ");
      return `
        <section id="section-${index + 1}" aria-labelledby="heading-${index + 1}">
          <${tag} id="heading-${index + 1}">${escapeHtml(section.heading)}</${tag}>
          ${paragraphsHtml}
        </section>`;
    })
    .join("\n");

  const tagsHtml = doc.tags.map((tag) => `<li class="tag-item">${escapeHtml(tag)}</li>`).join("");
  const linksHtml = doc.links
    .map(
      (link) =>
        `<li><a href="${escapeHtml(link.href)}" rel="${escapeHtml(link.rel ?? "noopener")}">${escapeHtml(link.label)}</a></li>`
    )
    .join("");

  const body = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(doc.title)} | Hyper Content Negotiation Lab</title>
  <meta name="description" content="${escapeHtml(doc.summary)}">
  <meta name="author" content="${escapeHtml(doc.author)}">
  <meta property="article:published_time" content="${escapeHtml(doc.published)}">
  <meta property="og:title" content="${escapeHtml(doc.title)}">
  <meta property="og:description" content="${escapeHtml(doc.summary)}">
  <meta property="og:type" content="article">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="alternate" type="text/markdown" href="${escapeHtml(markdownUrl)}" title="Markdown representation">
  <link rel="alternate" type="application/ld+json" href="${escapeHtml(jsonLdUrl)}" title="JSON-LD Schema.org representation">
  <link rel="alternate" type="application/json" href="${escapeHtml(jsonUrl)}" title="JSON representation">
  <script type="application/ld+json">${jsonLdScript}</script>
  <style>
    :root { --paper: #f6f3ec; --surface: #ffffff; --hairline: #e4dfd3; --ink: #161614; --muted: #57534e; --accent: #1d4ed8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--paper); color: var(--ink); line-height: 1.65; }
    header { background: var(--surface); border-bottom: 1px solid var(--hairline); padding: 1rem 1.5rem; }
    .topbar { max-width: 68rem; margin: 0 auto; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem; }
    nav ul { list-style: none; display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0; padding: 0; font-size: 0.875rem; }
    nav a { color: var(--accent); text-decoration: none; font-weight: 500; }
    nav a:hover { text-decoration: underline; }
    .layout { max-width: 68rem; margin: 2rem auto; padding: 0 1.5rem; display: grid; grid-template-columns: minmax(0, 1fr) 17rem; gap: 2rem; }
    @media (max-width: 820px) { .layout { grid-template-columns: 1fr; } }
    article { background: var(--surface); border: 1px solid var(--hairline); padding: 2rem; }
    h1 { margin-top: 0; font-family: Georgia, serif; font-size: 2rem; line-height: 1.2; }
    .meta { color: var(--muted); font-size: 0.9rem; border-bottom: 1px solid var(--hairline); padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; flex-wrap: wrap; gap: 1rem; }
    .summary { background: #faf8f4; border-left: 3px solid var(--accent); padding: 0.875rem 1rem; margin-bottom: 1.5rem; }
    h2, h3 { font-family: Georgia, serif; margin-top: 1.75rem; }
    aside { display: flex; flex-direction: column; gap: 1rem; }
    .panel { background: var(--surface); border: 1px solid var(--hairline); padding: 1rem 1.25rem; font-size: 0.9rem; }
    .panel h2 { font-size: 0.95rem; margin: 0 0 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .panel ul { margin: 0; padding-left: 1.1rem; display: grid; gap: 0.4rem; }
    .tag-list { list-style: none; padding: 0 !important; display: flex !important; flex-wrap: wrap; gap: 0.4rem; }
    .tag-item { border: 1px solid var(--hairline); background: #faf8f4; padding: 0.15rem 0.5rem; font-size: 0.8rem; font-family: ui-monospace, monospace; }
    footer { max-width: 68rem; margin: 0 auto 3rem; padding: 0 1.5rem; color: var(--muted); font-size: 0.875rem; }
  </style>
</head>
<body>
  <header>
    <div class="topbar">
      <div><strong>Hyper Content Negotiation Lab</strong> &middot; Canonical Resource</div>
      <nav aria-label="Alternate representations">
        <ul>
          <li><a href="/">Workbench</a></li>
          <li><a href="${escapeHtml(markdownUrl)}">View Markdown</a></li>
          <li><a href="${escapeHtml(jsonLdUrl)}">View JSON-LD</a></li>
          <li><a href="${escapeHtml(jsonUrl)}">View JSON</a></li>
          <li><a href="${escapeHtml(doc.url)}">Origin Essay</a></li>
        </ul>
      </nav>
    </div>
  </header>
  <div class="layout">
    <main id="main">
      <article>
        <h1>${escapeHtml(doc.title)}</h1>
        <div class="meta">
          <span>Author: ${escapeHtml(doc.author)}</span>
          <span>Published: <time datetime="${escapeHtml(doc.published)}">${escapeHtml(doc.published)}</time></span>
          <span>Slug: <code>${escapeHtml(doc.slug)}</code></span>
        </div>
        <p class="summary">${escapeHtml(doc.summary)}</p>
        ${sectionsHtml}
      </article>
    </main>
    <aside aria-label="Document navigation and references">
      <div class="panel">
        <h2>Outline</h2>
        <ul>${tocHtml}</ul>
      </div>
      <div class="panel">
        <h2>Tags</h2>
        <ul class="tag-list">${tagsHtml}</ul>
      </div>
      <div class="panel">
        <h2>References</h2>
        <ul>${linksHtml}</ul>
      </div>
    </aside>
  </div>
  <footer>
    Served via RFC 9110 content negotiation with <code>Vary: Accept</code>. Canonical URI: <code>${escapeHtml(canonicalUrl)}</code>
  </footer>
</body>
</html>
`;

  return {
    format: "html",
    contentType: FORMAT_CONTENT_TYPES.html,
    body,
    byteLength: utf8ByteLength(body),
    estTokens: estimateTokens(body),
  };
}

export function renderRepresentation(
  doc: StructuredDoc,
  format: NegotiatedFormat,
  canonicalUrl: string
): RenderedRepresentation {
  switch (format) {
    case "markdown":
      return renderDocAsMarkdown(doc);
    case "jsonld":
      return renderDocAsJsonLd(doc, canonicalUrl);
    case "json":
      return renderDocAsJson(doc);
    case "html":
      return renderDocAsHtml(doc, canonicalUrl);
  }
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  bull: "\u2022",
  middot: "\u00b7",
  rarr: "\u2192",
  larr: "\u2190",
  times: "\u00d7",
  divide: "\u00f7",
  plusmn: "\u00b1",
  deg: "\u00b0",
  sect: "\u00a7",
  para: "\u00b6",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:([a-zA-Z]+)|#(\d+)|#x([0-9a-fA-F]+));/g, (full, named, dec, hex) => {
    if (named) {
      const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
      return mapped ?? full;
    }
    const codePoint = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
      return full;
    }
    // Avoid surrogate range U+D800..U+DFFF.
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      return full;
    }
    return String.fromCodePoint(codePoint);
  });
}

function cleanText(rawHtmlFragment: string): string {
  const withoutTags = rawHtmlFragment.replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, " ").trim();
}

function parseAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrString)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(val.trim());
  }
  return attrs;
}

function extractMetaContent(html: string, keys: readonly string[]): string {
  const metaRegex = /<meta\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(html)) !== null) {
    const attrs = parseAttributes(match[1]);
    const nameOrProp = (attrs.name ?? attrs.property ?? "").toLowerCase();
    if (keys.includes(nameOrProp) && attrs.content) {
      return attrs.content.replace(/\s+/g, " ").trim();
    }
  }
  return "";
}

/**
 * Extracts structured document content (title, description, headings, paragraphs, links)
 * from raw remote HTML using deterministic regex scanning and single-pass entity decoding.
 */
export function extractStructuredFromRemoteHtml(html: string, targetUrl: string): StructuredDoc {
  const parsedTarget = new URL(targetUrl);
  const rawBytes = utf8ByteLength(html);

  const strippedHeadSafe = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const titleMatch = strippedHeadSafe.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch ? cleanText(titleMatch[1]) : "";

  const description = extractMetaContent(strippedHeadSafe, ["description", "og:description", "twitter:description"]);
  const authorMeta = extractMetaContent(strippedHeadSafe, ["author", "article:author"]);
  const publishedMeta = extractMetaContent(strippedHeadSafe, [
    "article:published_time",
    "date",
    "pubdate",
    "publish_date",
  ]);
  const keywordsMeta = extractMetaContent(strippedHeadSafe, ["keywords"]);

  const mainMatch =
    strippedHeadSafe.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ??
    strippedHeadSafe.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) ??
    strippedHeadSafe.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);

  const contentRegion = mainMatch ? mainMatch[1] : strippedHeadSafe;

  // Extract headings and paragraphs in document order.
  const blockRegex = /<(h[1-3]|p|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const sections: DocSection[] = [];
  const headings: string[] = [];
  let h1Text = "";
  let currentSection: DocSection | null = null;
  let totalParagraphs = 0;

  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(contentRegion)) !== null) {
    const tag = blockMatch[1].toLowerCase();
    const text = cleanText(blockMatch[2]);
    if (!text) continue;

    if (tag === "h1") {
      if (!h1Text) {
        h1Text = text;
        continue;
      }
      if (sections.length < 24) {
        headings.push(text);
        currentSection = { heading: text, level: 2, paragraphs: [] };
        sections.push(currentSection);
      }
    } else if (tag === "h2" || tag === "h3") {
      if (sections.length < 24) {
        headings.push(text);
        currentSection = {
          heading: text,
          level: tag === "h3" ? 3 : 2,
          paragraphs: [],
        };
        sections.push(currentSection);
      }
    } else if (tag === "p" || tag === "blockquote") {
      if (totalParagraphs >= 40) continue;
      if (!currentSection) {
        currentSection = { heading: "Overview", level: 2, paragraphs: [] };
        headings.push("Overview");
        sections.push(currentSection);
      }
      currentSection.paragraphs.push(text);
      totalParagraphs += 1;
    }
  }

  const cleanSections = sections.filter((s) => s.paragraphs.length > 0 || headings.includes(s.heading));
  const finalTitle = rawTitle || h1Text || parsedTarget.hostname;
  const firstPara = cleanSections.find((s) => s.paragraphs.length > 0)?.paragraphs[0] ?? "";
  const finalSummary = description || firstPara || `Extracted representation of ${parsedTarget.href}`;

  // Extract unique HTTP(S) links.
  const links: DocLink[] = [];
  const seenHrefs = new Set<string>();
  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(contentRegion)) !== null && links.length < 30) {
    const attrs = parseAttributes(linkMatch[1]);
    const hrefRaw = attrs.href ?? "";
    if (!hrefRaw || hrefRaw.startsWith("#") || /^(?:javascript|mailto|tel|data):/i.test(hrefRaw)) {
      continue;
    }
    try {
      const resolved = new URL(hrefRaw, parsedTarget.href);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      const href = resolved.href;
      if (seenHrefs.has(href)) continue;
      const label = cleanText(linkMatch[2]) || resolved.hostname + resolved.pathname;
      seenHrefs.add(href);
      links.push({ label: label.slice(0, 120), href, rel: attrs.rel });
    } catch {
      // Ignore malformed hrefs.
    }
  }

  const timeMatch = contentRegion.match(/<time\b[^>]*datetime\s*=\s*["']([^"']+)["'][^>]*>/i);
  const published = (publishedMeta || timeMatch?.[1] || "").slice(0, 32) || "unspecified";
  const slugPath = parsedTarget.pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
  const slug = slugPath || parsedTarget.hostname.replace(/[^a-zA-Z0-9_-]+/g, "-");

  const tags = keywordsMeta
    ? keywordsMeta
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10)
    : ["remote-html", parsedTarget.hostname];

  return {
    slug,
    title: finalTitle,
    author: authorMeta || parsedTarget.hostname,
    published,
    url: parsedTarget.href,
    summary: finalSummary,
    headings: cleanSections.map((s) => s.heading),
    sections:
      cleanSections.length > 0
        ? cleanSections
        : [
            {
              heading: "Extracted Text",
              level: 2,
              paragraphs: [finalSummary],
            },
          ],
    links,
    tags,
    sourceHtmlBytes: rawBytes,
    sourceFormat: "remote",
  };
}

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) {
    return false;
  }
  const octets = parts.map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return true;

  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved 224.0.0.0/4+
  return false;
}

function isBlockedIpv6(host: string): boolean {
  const stripped = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!stripped.includes(":")) return false;

  const withoutZone = stripped.split("%")[0];
  if (withoutZone === "::" || withoutZone === "::1" || withoutZone === "0:0:0:0:0:0:0:1") {
    return true;
  }
  if (withoutZone.startsWith("::ffff:") || withoutZone.startsWith("0:0:0:0:0:ffff:")) {
    return true; // IPv4-mapped IPv6 addresses
  }
  if (/^fe[89ab][0-9a-f]?:/i.test(withoutZone)) {
    return true; // Link-local fe80::/10
  }
  if (/^f[cd][0-9a-f]{0,2}:/i.test(withoutZone)) {
    return true; // Unique local fc00::/7 (fc.. and fd..)
  }
  if (/^ff[0-9a-f]{0,2}:/i.test(withoutZone)) {
    return true; // Multicast ff00::/8
  }
  if (withoutZone.startsWith("100::") || withoutZone.startsWith("2001:db8:")) {
    return true;
  }
  return false;
}

/**
 * Validates that a remote fetch target is a public HTTPS URL and blocks loopback,
 * link-local, private RFC1918/ULA ranges, and non-HTTPS schemes.
 */
export function validateRemoteHttpsUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "URL parameter is required.", code: "INVALID_URL" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Malformed URL.", code: "INVALID_URL" };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: `Blocked non-HTTPS protocol "${parsed.protocol}". Only https:// URLs are allowed.`,
      code: "SSRF_BLOCKED",
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      ok: false,
      error: "Blocked URL containing embedded credentials.",
      code: "SSRF_BLOCKED",
    };
  }

  if (parsed.port !== "" && parsed.port !== "443") {
    return {
      ok: false,
      error: `Blocked non-standard port ":${parsed.port}". Only default HTTPS port 443 is permitted.`,
      code: "SSRF_BLOCKED",
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) {
    return { ok: false, error: "Missing hostname.", code: "INVALID_URL" };
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".arpa")
  ) {
    return {
      ok: false,
      error: `Blocked internal or loopback hostname "${host}".`,
      code: "SSRF_BLOCKED",
    };
  }

  if (host.includes(":") || host.startsWith("[")) {
    if (isBlockedIpv6(host)) {
      return {
        ok: false,
        error: `Blocked private, loopback, or link-local IPv6 literal "${host}".`,
        code: "SSRF_BLOCKED",
      };
    }
    return { ok: true, url: parsed, normalizedUrl: parsed.href };
  }

  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) {
    return {
      ok: false,
      error: `Blocked numeric IP literal "${host}".`,
      code: "SSRF_BLOCKED",
    };
  }

  if (isBlockedIpv4(host)) {
    return {
      ok: false,
      error: `Blocked private, loopback, or metadata IPv4 address "${host}".`,
      code: "SSRF_BLOCKED",
    };
  }

  if (!host.includes(".")) {
    return {
      ok: false,
      error: `Blocked single-label internal hostname "${host}".`,
      code: "SSRF_BLOCKED",
    };
  }

  return { ok: true, url: parsed, normalizedUrl: parsed.href };
}

export interface CacheKeyAnalysis {
  coarseVaryHeader: string;
  coarseVariantCount: number;
  promptProvided: boolean;
  promptBytes: number;
  estimatedEntropyBits: number;
  promptPolicy: "not-sent" | "ignored-to-prevent-vary-collapse";
  hypotheticalVaryHeader: string;
  verdict: string;
}

/**
 * Evaluates CDN cache-key cardinality and fingerprinting surface when contrasting
 * coarse standard `Vary: Accept` against free-form custom headers like `Accept-Prompt`.
 */
export function analyzeCacheKeyImpact(
  acceptPromptHeader: string | null | undefined
): CacheKeyAnalysis {
  const prompt = (acceptPromptHeader ?? "").trim();
  if (!prompt) {
    return {
      coarseVaryHeader: "Accept",
      coarseVariantCount: 4,
      promptProvided: false,
      promptBytes: 0,
      estimatedEntropyBits: 0,
      promptPolicy: "not-sent",
      hypotheticalVaryHeader: "Accept",
      verdict:
        "Coarse RFC 9110 Accept negotiation keeps shared CDN caches bounded to 4 canonical variants (html, markdown, jsonld, json).",
    };
  }

  const promptBytes = utf8ByteLength(prompt);
  const freq = new Map<string, number>();
  for (const ch of prompt) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let bitsPerChar = 0;
  for (const count of freq.values()) {
    const p = count / prompt.length;
    bitsPerChar -= p * Math.log2(p);
  }
  const estimatedEntropyBits = Math.round(bitsPerChar * prompt.length * 10) / 10;

  return {
    coarseVaryHeader: "Accept",
    coarseVariantCount: 4,
    promptProvided: true,
    promptBytes,
    estimatedEntropyBits,
    promptPolicy: "ignored-to-prevent-vary-collapse",
    hypotheticalVaryHeader: "Accept, Accept-Prompt",
    verdict: `Vary: Accept, Accept-Prompt would fragment shared CDN caches into 1 unique key per user prompt (~${estimatedEntropyBits} bits of entropy across ${promptBytes} B) and expose user preferences on the first request. This origin ignores Accept-Prompt and holds Vary: Accept.`,
  };
}
