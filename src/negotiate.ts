export type NegotiatedFormat = "html" | "markdown" | "jsonld" | "json";

export type DocBlock =
  | { type: "paragraph"; text: string }
  | { type: "blockquote"; text: string }
  | { type: "code"; language?: string; code: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] };

export interface DocSection {
  heading: string;
  level: 2 | 3;
  paragraphs: string[];
  blocks?: DocBlock[];
}

export interface DocLink {
  label: string;
  href: string;
  rel?: string;
}

export interface ExtractionElementCounts {
  headings: number;
  paragraphs: number;
  blockquotes: number;
  codeBlocks: number;
  lists: number;
  tables: number;
  links: number;
  images: number;
}

export interface ExtractionAudit {
  parser: "htmlrewriter" | "structured-fallback";
  source: ExtractionElementCounts;
  retained: ExtractionElementCounts;
  dropped: ExtractionElementCounts;
  totalSourceBlocks: number;
  totalRetainedBlocks: number;
  fidelityPct: number;
  notes: string[];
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
  extractionAudit?: ExtractionAudit;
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
          "When an automated client fetches a styled HTML page directly into a bounded context window, a large share of the transferred bytes and tokens describe presentation chrome rather than document prose or reference links.",
          "Stripping tags after fetching wastes both origin egress and client parser cycles, while regex-only extractors frequently drop code blocks, lists, tables, or attribution metadata.",
        ],
      },
      {
        heading: "RFC 9110 Accept Header Mechanics",
        level: 2,
        paragraphs: [
          "RFC 9110 Section 12.5.1 defines proactive content negotiation via the Accept request header. Clients list acceptable media ranges accompanied by optional quality weights (q-values between 0.000 and 1.000).",
          "Specificity governs tie-breaking before server preference: an exact media type such as text/markdown outranks a type wildcard such as text/*, which outranks */*. A q-value of 0 explicitly excludes a representation.",
          "By evaluating Accept on the canonical resource URI /docs/:slug, one URL serves browsers (text/html), text parsers (text/markdown), and linked-data pipelines (application/ld+json) without fragmenting URLs. Strict servers return 406 Not Acceptable when no supported representation matches.",
        ],
      },
      {
        heading: "Vary: Accept and Shared Edge Caching",
        level: 2,
        paragraphs: [
          "A negotiated endpoint without a Vary: Accept response header causes cache poisoning across client classes: an edge cache storing text/markdown under the canonical key would serve Markdown bytes to the next browser request.",
          "Emitting Vary: Accept and Content-Location instructs intermediate CDNs and browser caches to partition cache entries across a bounded set of representations without collapsing cache hit rates on free-form request headers.",
        ],
      },
      {
        heading: "Discoverability via Link Alternates",
        level: 2,
        paragraphs: [
          'Clients that cannot set custom Accept headers—such as browser address bars or static crawlers—rely on explicit hypermedia links. Responses include HTTP Link headers and HTML <link rel="alternate"> elements pointing to ?format=markdown and ?format=jsonld.',
          "This preserves one primary URI as the canonical identifier while exposing deterministic format overrides for inspection and debugging.",
        ],
      },
      {
        heading: "Failure Modes in Naive Content Proxies",
        level: 2,
        paragraphs: [
          "Edge transformers that fetch arbitrary remote URLs without validating target hostnames and IP literals introduce Server-Side Request Forgery (SSRF) exposure against loopback interfaces and cloud metadata endpoints.",
          "Production edge negotiators enforce HTTPS-only transport, URL-level private CIDR rejection on every redirect hop alongside Workers runtime private-egress blocking, bounded read streams, and strict request timeouts.",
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
          "Strict Content-Security-Policy rules with script-src 'self' and style-src 'self' eliminate inline script and inline style execution surfaces while permitting live HTTP header inspection.",
        ],
      },
      {
        heading: "Measurable Payload Budgets",
        level: 2,
        paragraphs: [
          "Tracking raw UTF-8 byte length, measured gzip transfer size, and estimated token count (~chars/4) exposes the exact bandwidth and context cost of each media representation.",
          "Separating full-page HTML chrome removal from semantic tag-syntax overhead prevents inflated reduction claims and measures true wire savings.",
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
  const parts = entry
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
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

interface GenericNegotiationResult<F extends string> {
  format: F;
  contentType: string;
  q: number;
  matchedRange: string;
  source: "query" | "accept" | "default";
  acceptable: boolean;
  candidates: Array<{
    format: F;
    mediaType: string;
    matchedRange: string;
    q: number;
    specificity: number;
    serverPriority: number;
  }>;
}

interface GenericSupportedMediaType<F extends string> {
  format: F;
  mediaType: string;
  type: string;
  subtype: string;
  serverPriority: number;
  exactOnly?: boolean;
}

function matchSpecificityGeneric<F extends string>(
  range: ParsedMediaRange,
  candidate: GenericSupportedMediaType<F>
): number {
  if (range.type === candidate.type && range.subtype === candidate.subtype) return 3;
  if (candidate.exactOnly) return 0;
  if (range.type === candidate.type && range.subtype === "*") return 2;
  if (range.type === "*" && range.subtype === "*") return 1;
  return 0;
}

/**
 * Generic RFC 9110 Section 12.5.1 proactive negotiation core shared by the text-only
 * parser (`parseAcceptHeader`) and the multi-modal parser (`parseUniversalAccept`).
 */
function negotiateAgainst<F extends string>(
  acceptHeader: string | null | undefined,
  queryFormat: string | null | undefined,
  supported: readonly GenericSupportedMediaType<F>[],
  aliases: Record<string, F>,
  contentTypes: Record<F, string>,
  defaultFormat: F
): GenericNegotiationResult<F> {
  const normalizedQuery = queryFormat?.trim().toLowerCase() ?? "";
  if (normalizedQuery && Object.prototype.hasOwnProperty.call(aliases, normalizedQuery)) {
    const format = aliases[normalizedQuery];
    return {
      format,
      contentType: contentTypes[format],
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
      format: defaultFormat,
      contentType: contentTypes[defaultFormat],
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
      format: defaultFormat,
      contentType: contentTypes[defaultFormat],
      q: 1,
      matchedRange: "*/*",
      source: "default",
      acceptable: false,
      candidates: [],
    };
  }

  const evaluated: GenericNegotiationResult<F>["candidates"] = [];

  for (const candidate of supported) {
    let bestSpec = 0;
    let bestQ = -1;
    let bestRange = "";

    for (const range of parsedRanges) {
      const spec = matchSpecificityGeneric(range, candidate);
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
      format: defaultFormat,
      contentType: contentTypes[defaultFormat],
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
    contentType: contentTypes[winner.format],
    q: winner.q,
    matchedRange: winner.matchedRange,
    source: winner.matchedRange === "*/*" && parsedRanges.length === 1 ? "default" : "accept",
    acceptable: true,
    candidates: evaluated,
  };
}

/**
 * Parses an HTTP Accept header (RFC 9110 Section 12.5.1) and optional ?format= override
 * against the four text representations only.
 */
export function parseAcceptHeader(
  acceptHeader: string | null | undefined,
  queryFormat?: string | null
): AcceptNegotiationResult {
  return negotiateAgainst<NegotiatedFormat>(
    acceptHeader,
    queryFormat,
    SUPPORTED_MEDIA_TYPES,
    QUERY_FORMAT_ALIASES,
    FORMAT_CONTENT_TYPES,
    "html"
  );
}

/* ------------------------------------------------------------------------------------------
 * Multi-modal (universal) negotiation: text + image + audio + timed text + storyboard.
 * ---------------------------------------------------------------------------------------- */

export type MediaFormat = "png" | "svg" | "wav" | "vtt" | "storyboard";
export type UniversalFormat = NegotiatedFormat | MediaFormat;

export const MEDIA_FORMATS: readonly MediaFormat[] = ["png", "svg", "wav", "vtt", "storyboard"];
export const TEXT_FORMATS: readonly NegotiatedFormat[] = ["html", "markdown", "jsonld", "json"];
export const UNIVERSAL_FORMATS: readonly UniversalFormat[] = [...TEXT_FORMATS, ...MEDIA_FORMATS];

export const STORYBOARD_MEDIA_TYPE = "application/vnd.aifocus.storyboard+json";

export const UNIVERSAL_CONTENT_TYPES: Record<UniversalFormat, string> = {
  ...FORMAT_CONTENT_TYPES,
  png: "image/png",
  svg: "image/svg+xml; charset=utf-8",
  wav: "audio/wav",
  vtt: "text/vtt; charset=utf-8",
  storyboard: `${STORYBOARD_MEDIA_TYPE}; charset=utf-8`,
};

/** Bare media type (no parameters) for each format, as advertised in Link and 300/406 bodies. */
export const UNIVERSAL_MEDIA_TYPES: Record<UniversalFormat, string> = {
  html: "text/html",
  markdown: "text/markdown",
  jsonld: "application/ld+json",
  json: "application/json",
  png: "image/png",
  svg: "image/svg+xml",
  wav: "audio/wav",
  vtt: "text/vtt",
  storyboard: STORYBOARD_MEDIA_TYPE,
};

const UNIVERSAL_QUERY_ALIASES: Record<string, UniversalFormat> = {
  ...QUERY_FORMAT_ALIASES,
  png: "png",
  poster: "png",
  "image/png": "png",
  svg: "svg",
  card: "svg",
  "image/svg+xml": "svg",
  wav: "wav",
  audio: "wav",
  "audio/wav": "wav",
  vtt: "vtt",
  webvtt: "vtt",
  captions: "vtt",
  "text/vtt": "vtt",
  storyboard: "storyboard",
  reel: "storyboard",
  [STORYBOARD_MEDIA_TYPE]: "storyboard",
};

const UNIVERSAL_SUPPORTED_MEDIA_TYPES: readonly GenericSupportedMediaType<UniversalFormat>[] = [
  ...SUPPORTED_MEDIA_TYPES,
  { format: "png", mediaType: "image/png", type: "image", subtype: "png", serverPriority: 20 },
  { format: "svg", mediaType: "image/svg+xml", type: "image", subtype: "svg+xml", serverPriority: 21 },
  { format: "wav", mediaType: "audio/wav", type: "audio", subtype: "wav", serverPriority: 22 },
  { format: "wav", mediaType: "audio/wave", type: "audio", subtype: "wave", serverPriority: 23, exactOnly: true },
  { format: "wav", mediaType: "audio/x-wav", type: "audio", subtype: "x-wav", serverPriority: 24, exactOnly: true },
  { format: "wav", mediaType: "audio/vnd.wave", type: "audio", subtype: "vnd.wave", serverPriority: 25, exactOnly: true },
  { format: "vtt", mediaType: "text/vtt", type: "text", subtype: "vtt", serverPriority: 26 },
  {
    format: "storyboard",
    mediaType: STORYBOARD_MEDIA_TYPE,
    type: "application",
    subtype: "vnd.aifocus.storyboard+json",
    serverPriority: 27,
  },
];

export type UniversalNegotiationResult = GenericNegotiationResult<UniversalFormat>;

/**
 * RFC 9110 proactive negotiation across all nine representations. Text formats keep a
 * lower server priority so browser wildcards (`*\/*`) still resolve to `text/html`.
 */
export function parseUniversalAccept(
  acceptHeader: string | null | undefined,
  queryFormat?: string | null
): UniversalNegotiationResult {
  return negotiateAgainst<UniversalFormat>(
    acceptHeader,
    queryFormat,
    UNIVERSAL_SUPPORTED_MEDIA_TYPES,
    UNIVERSAL_QUERY_ALIASES,
    UNIVERSAL_CONTENT_TYPES,
    "html"
  );
}

export function isMediaFormat(format: UniversalFormat): format is MediaFormat {
  return (MEDIA_FORMATS as readonly string[]).includes(format);
}

/* ------------------------------------------------------------------------------------------
 * RFC 7240 Prefer + Client Hints (Save-Data, Sec-CH-Prefers-Color-Scheme).
 * ---------------------------------------------------------------------------------------- */

export interface ClientPreferences {
  /** `Prefer: return=minimal` or `?prefer=minimal`. */
  minimal: boolean;
  /** `Save-Data: on`. */
  saveData: boolean;
  /** `Sec-CH-Prefers-Color-Scheme` or `?theme=`. */
  colorScheme: "light" | "dark";
  colorSchemeSource: "client-hint" | "query" | "default";
  /** Request hint/preference headers that were present, for echoing back. */
  hintsReceived: string[];
  /** Tokens for the `Preference-Applied` response header (RFC 7240 Section 3). */
  preferenceApplied: string[];
  /** Hints that changed the representation (`save-data`, `prefers-color-scheme=dark`). */
  hintsApplied: string[];
}

function parsePreferTokens(preferHeader: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const rawPart of preferHeader.split(",")) {
    const pref = rawPart.split(";")[0]?.trim() ?? "";
    if (!pref) continue;
    const eq = pref.indexOf("=");
    const key = (eq === -1 ? pref : pref.slice(0, eq)).trim().toLowerCase();
    const value = eq === -1 ? "" : pref.slice(eq + 1).trim().replace(/^"|"$/g, "").toLowerCase();
    if (key && !tokens.has(key)) tokens.set(key, value);
  }
  return tokens;
}

export function parseClientPreferences(headers: Headers, searchParams?: URLSearchParams): ClientPreferences {
  const hintsReceived: string[] = [];
  const preferenceApplied: string[] = [];
  const hintsApplied: string[] = [];

  const preferHeader = headers.get("Prefer") ?? "";
  const preferTokens = parsePreferTokens(preferHeader);
  if (preferHeader) hintsReceived.push(`Prefer: ${preferHeader.slice(0, 120)}`);
  const queryPrefer = (searchParams?.get("prefer") ?? "").trim().toLowerCase();
  const minimal = preferTokens.get("return") === "minimal" || queryPrefer === "minimal";
  if (minimal) preferenceApplied.push("return=minimal");

  const saveDataHeader = (headers.get("Save-Data") ?? "").trim();
  if (saveDataHeader) hintsReceived.push(`Save-Data: ${saveDataHeader.slice(0, 16)}`);
  const saveData = saveDataHeader.toLowerCase() === "on";
  if (saveData) hintsApplied.push("save-data");

  const chScheme = (headers.get("Sec-CH-Prefers-Color-Scheme") ?? "").trim().replace(/^"|"$/g, "").toLowerCase();
  if (chScheme) hintsReceived.push(`Sec-CH-Prefers-Color-Scheme: ${chScheme.slice(0, 16)}`);
  const queryTheme = (searchParams?.get("theme") ?? "").trim().toLowerCase();

  let colorScheme: "light" | "dark" = "light";
  let colorSchemeSource: ClientPreferences["colorSchemeSource"] = "default";
  if (chScheme === "dark" || chScheme === "light") {
    colorScheme = chScheme;
    colorSchemeSource = "client-hint";
  } else if (queryTheme === "dark" || queryTheme === "light") {
    colorScheme = queryTheme;
    colorSchemeSource = "query";
  }
  if (colorScheme === "dark") hintsApplied.push("prefers-color-scheme=dark");

  return {
    minimal,
    saveData,
    colorScheme,
    colorSchemeSource,
    hintsReceived,
    preferenceApplied,
    hintsApplied,
  };
}

function firstSentence(text: string, maxChars = 220): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^[\s\S]*?[.!?](?=\s|$)/);
  const sentence = match ? match[0] : trimmed;
  return sentence.length > maxChars ? `${sentence.slice(0, maxChars - 1).trimEnd()}\u2026` : sentence;
}

/**
 * Applies `Prefer: return=minimal` / `Save-Data: on` by trimming each section to its first
 * sentence and dropping code/table blocks, while keeping headings, links, and metadata.
 */
export function applyMinimalPreference(doc: StructuredDoc): StructuredDoc {
  return {
    ...doc,
    sections: doc.sections.map((section) => {
      const firstText =
        section.paragraphs.find((p) => p.trim().length > 0) ??
        section.blocks?.find((b): b is { type: "paragraph"; text: string } => b.type === "paragraph")?.text ??
        "";
      return {
        heading: section.heading,
        level: section.level,
        paragraphs: firstText ? [firstSentence(firstText)] : [],
      };
    }),
    links: doc.links.slice(0, 8),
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

function escapeMarkdownTableCell(cell: string): string {
  return cell.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

function formatBlockAsMarkdown(block: DocBlock): string {
  switch (block.type) {
    case "paragraph":
      return block.text;
    case "blockquote":
      return block.text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "code": {
      const fence = block.code.includes("```") ? "````" : "```";
      const lang = block.language ? block.language.replace(/[^a-zA-Z0-9_+-]/g, "") : "";
      return `${fence}${lang}\n${block.code}\n${fence}`;
    }
    case "list":
      return block.items
        .map((item, idx) => (block.ordered ? `${idx + 1}. ${item}` : `- ${item}`))
        .join("\n");
    case "table": {
      const colCount = Math.max(
        block.headers.length,
        ...block.rows.map((r) => r.length),
        1
      );
      const padRow = (cells: string[]): string[] => {
        const padded = cells.slice(0, colCount).map(escapeMarkdownTableCell);
        while (padded.length < colCount) padded.push("");
        return padded;
      };
      const headerRow =
        block.headers.length > 0
          ? padRow(block.headers)
          : block.rows.length > 0
            ? padRow(block.rows[0])
            : padRow([]);
      const bodyRows =
        block.headers.length > 0 ? block.rows.map(padRow) : block.rows.slice(1).map(padRow);
      const separator = Array.from({ length: colCount }, () => "---");
      const lines = [
        `| ${headerRow.join(" | ")} |`,
        `| ${separator.join(" | ")} |`,
        ...bodyRows.map((r) => `| ${r.join(" | ")} |`),
      ];
      return lines.join("\n");
    }
  }
}

function formatBlockAsPlainText(block: DocBlock): string {
  switch (block.type) {
    case "paragraph":
    case "blockquote":
      return block.text;
    case "code":
      return block.code;
    case "list":
      return block.items.map((item, idx) => (block.ordered ? `${idx + 1}. ${item}` : `- ${item}`)).join("\n");
    case "table": {
      const lines: string[] = [];
      if (block.headers.length > 0) {
        lines.push(block.headers.join(" | "));
      }
      for (const row of block.rows) {
        lines.push(row.join(" | "));
      }
      return lines.join("\n");
    }
  }
}

function formatBlockAsHtml(block: DocBlock): string {
  switch (block.type) {
    case "paragraph":
      return `<p>${escapeHtml(block.text)}</p>`;
    case "blockquote":
      return `<blockquote><p>${escapeHtml(block.text)}</p></blockquote>`;
    case "code": {
      const langClass = block.language
        ? ` class="language-${escapeHtml(block.language.replace(/[^a-zA-Z0-9_+-]/g, ""))}"`
        : "";
      return `<pre><code${langClass}>${escapeHtml(block.code)}</code></pre>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const itemsHtml = block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
      return `<${tag}>${itemsHtml}</${tag}>`;
    }
    case "table": {
      const thead =
        block.headers.length > 0
          ? `<thead><tr>${block.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>`
          : "";
      const tbody =
        block.rows.length > 0
          ? `<tbody>${block.rows
              .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
              .join("")}</tbody>`
          : "";
      return `<div class="table-wrap"><table>${thead}${tbody}</table></div>`;
    }
  }
}

function sectionTextForJsonLd(section: DocSection): string {
  if (section.blocks && section.blocks.length > 0) {
    return section.blocks.map(formatBlockAsPlainText).join("\n\n");
  }
  return section.paragraphs.join("\n\n");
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
    if (section.blocks && section.blocks.length > 0) {
      for (const block of section.blocks) {
        lines.push(formatBlockAsMarkdown(block), "");
      }
    } else {
      for (const paragraph of section.paragraphs) {
        lines.push(paragraph, "");
      }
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

/**
 * Full Schema.org Article JSON-LD graph for application/ld+json responses.
 * Serializes section prose once inside hasPart[].text without duplicating it in articleBody.
 */
function buildJsonLdObject(doc: StructuredDoc, canonicalUrl: string): Record<string, unknown> {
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
      text: sectionTextForJsonLd(section),
    })),
    citation: doc.links.map((link) => ({
      "@type": "CreativeWork",
      name: link.label,
      url: link.href,
    })),
  };
}

/**
 * Compact Schema.org metadata block embedded in HTML <head> without duplicating article prose.
 */
function buildHtmlHeadJsonLdObject(doc: StructuredDoc, canonicalUrl: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    "@id": canonicalUrl,
    url: doc.url,
    headline: doc.title,
    description: doc.summary,
    datePublished: doc.published,
    author: {
      "@type": "Person",
      name: doc.author,
    },
    keywords: doc.tags,
    articleSection: doc.headings,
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
  const payload: Record<string, unknown> = {
    slug: doc.slug,
    title: doc.title,
    author: doc.author,
    published: doc.published,
    url: doc.url,
    summary: doc.summary,
    tags: doc.tags,
    headings: doc.headings,
    sections: doc.sections.map((section) =>
      section.blocks && section.blocks.length > 0
        ? {
            heading: section.heading,
            level: section.level,
            blocks: section.blocks,
          }
        : {
            heading: section.heading,
            level: section.level,
            paragraphs: section.paragraphs,
          }
    ),
    links: doc.links,
  };
  if (doc.extractionAudit) {
    payload.extractionAudit = doc.extractionAudit;
  }
  const body = JSON.stringify(payload, null, 2) + "\n";
  return {
    format: "json",
    contentType: FORMAT_CONTENT_TYPES.json,
    body,
    byteLength: utf8ByteLength(body),
    estTokens: estimateTokens(body),
  };
}

function renderArticleSectionsHtml(doc: StructuredDoc): string {
  return doc.sections
    .map((section, index) => {
      const tag = section.level === 3 ? "h3" : "h2";
      const contentHtml =
        section.blocks && section.blocks.length > 0
          ? section.blocks.map(formatBlockAsHtml).join("\n          ")
          : section.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n          ");
      return `
        <section id="section-${index + 1}" aria-labelledby="heading-${index + 1}">
          <${tag} id="heading-${index + 1}">${escapeHtml(section.heading)}</${tag}>
          ${contentHtml}
        </section>`;
    })
    .join("\n");
}

/**
 * Renders only the stripped semantic <article> markup (no <head>, CSS, header, aside, or footer)
 * so comparisons can separate layout chrome removal from HTML tag-syntax overhead.
 */
export function renderSemanticArticleHtml(doc: StructuredDoc): string {
  const sectionsHtml = renderArticleSectionsHtml(doc);
  const linksHtml = doc.links
    .map(
      (link) =>
        `<li><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`
    )
    .join("");
  return `<article>
        <h1>${escapeHtml(doc.title)}</h1>
        <p>${escapeHtml(doc.summary)}</p>
        ${sectionsHtml}
        <section><h2>References</h2><ul>${linksHtml}</ul></section>
      </article>\n`;
}

export function renderDocAsHtml(doc: StructuredDoc, canonicalUrl: string): RenderedRepresentation {
  const jsonLdScript = JSON.stringify(buildHtmlHeadJsonLdObject(doc, canonicalUrl))
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  const separator = canonicalUrl.includes("?") ? "&" : "?";
  const markdownUrl = `${canonicalUrl}${separator}format=markdown`;
  const jsonLdUrl = `${canonicalUrl}${separator}format=jsonld`;
  const jsonUrl = `${canonicalUrl}${separator}format=json`;

  const tocHtml = doc.sections
    .map((section, index) => `<li><a href="#section-${index + 1}">${escapeHtml(section.heading)}</a></li>`)
    .join("");

  const sectionsHtml = renderArticleSectionsHtml(doc);

  const tagsHtml = doc.tags.map((tag) => `<li class="tag-item">${escapeHtml(tag)}</li>`).join("");
  const linksHtml = doc.links
    .map(
      (link) =>
        `<li><a href="${escapeHtml(link.href)}" rel="${escapeHtml(link.rel ?? "noopener noreferrer")}">${escapeHtml(link.label)}</a></li>`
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
    :root { color-scheme: light dark; --paper: light-dark(#f6f3ec, #1c1a17); --surface: light-dark(#ffffff, #25221e); --subtle: light-dark(#faf8f4, #2e2a25); --hairline: light-dark(#e4dfd3, #3d3832); --ink: light-dark(#161614, #e8e4dc); --muted: light-dark(#57534e, #b3aca0); --accent: light-dark(#1d4ed8, #60a5fa); }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--paper); color: var(--ink); line-height: 1.65; }
    header { background: var(--surface); border-bottom: 1px solid var(--hairline); padding: 1rem 1.5rem; }
    .topbar { max-width: 68rem; margin: 0 auto; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem; }
    nav ul { list-style: none; display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0; padding: 0; font-size: 0.875rem; }
    nav a { color: var(--accent); text-decoration: none; font-weight: 500; }
    nav a:hover { text-decoration: underline; }
    .layout { max-width: 68rem; margin: 2rem auto; padding: 0 1.5rem; display: grid; grid-template-columns: minmax(0, 1fr) 17rem; gap: 2rem; }
    @media (max-width: 820px) { .layout { grid-template-columns: 1fr; } }
    article { background: var(--surface); border: 1px solid var(--hairline); padding: 2rem; min-width: 0; }
    h1 { margin-top: 0; font-family: Georgia, serif; font-size: 2rem; line-height: 1.2; }
    .meta { color: var(--muted); font-size: 0.9rem; border-bottom: 1px solid var(--hairline); padding-bottom: 1rem; margin-bottom: 1.5rem; display: flex; flex-wrap: wrap; gap: 1rem; }
    .summary { background: var(--subtle); border-left: 3px solid var(--accent); padding: 0.875rem 1rem; margin-bottom: 1.5rem; }
    h2, h3 { font-family: Georgia, serif; margin-top: 1.75rem; }
    pre { background: #18181b; color: #f4f4f5; padding: 0.85rem 1rem; overflow-x: auto; max-inline-size: 100%; border-radius: 4px; font-size: 0.85rem; }
    .table-wrap { overflow-x: auto; max-inline-size: 100%; -webkit-overflow-scrolling: touch; margin: 1rem 0; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { border: 1px solid var(--hairline); padding: 0.45rem 0.65rem; text-align: left; }
    th { background: var(--subtle); white-space: nowrap; overflow-wrap: normal; word-break: normal; }
    td { overflow-wrap: break-word; word-break: normal; font-variant-numeric: tabular-nums; }
    blockquote { margin: 1rem 0; padding: 0.5rem 1rem; border-left: 3px solid var(--hairline); color: var(--muted); }
    aside { display: flex; flex-direction: column; gap: 1rem; }
    .panel { background: var(--surface); border: 1px solid var(--hairline); padding: 1rem 1.25rem; font-size: 0.9rem; }
    .panel h2 { font-size: 0.95rem; margin: 0 0 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .panel ul { margin: 0; padding-left: 1.1rem; display: grid; gap: 0.4rem; }
    .tag-list { list-style: none; padding: 0 !important; display: flex !important; flex-wrap: wrap; gap: 0.4rem; }
    .tag-item { border: 1px solid var(--hairline); background: var(--subtle); padding: 0.15rem 0.5rem; font-size: 0.8rem; font-family: ui-monospace, monospace; }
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
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  mldr: "\u2026",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  sbquo: "\u201a",
  bdquo: "\u201e",
  laquo: "\u00ab",
  raquo: "\u00bb",
  lsaquo: "\u2039",
  rsaquo: "\u203a",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  bull: "\u2022",
  middot: "\u00b7",
  rarr: "\u2192",
  larr: "\u2190",
  uarr: "\u2191",
  darr: "\u2193",
  harr: "\u2194",
  rArr: "\u21d2",
  lArr: "\u21d0",
  hArr: "\u21d4",
  times: "\u00d7",
  divide: "\u00f7",
  plusmn: "\u00b1",
  minus: "\u2212",
  ne: "\u2260",
  le: "\u2264",
  ge: "\u2265",
  approx: "\u2248",
  equiv: "\u2261",
  infin: "\u221e",
  deg: "\u00b0",
  sect: "\u00a7",
  para: "\u00b6",
  prime: "\u2032",
  Prime: "\u2033",
  dagger: "\u2020",
  Dagger: "\u2021",
  permil: "\u2030",
  euro: "\u20ac",
  pound: "\u00a3",
  yen: "\u00a5",
  cent: "\u00a2",
  frac12: "\u00bd",
  frac14: "\u00bc",
  frac34: "\u00be",
  sup1: "\u00b9",
  sup2: "\u00b2",
  sup3: "\u00b3",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:([a-zA-Z][a-zA-Z0-9]*)|#(\d+)|#x([0-9a-fA-F]+));/g, (full, named, dec, hex) => {
    if (named) {
      const mapped = NAMED_HTML_ENTITIES[named] ?? NAMED_HTML_ENTITIES[named.toLowerCase()];
      return mapped !== undefined ? mapped : full;
    }
    const codePoint = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
      return full;
    }
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      return full;
    }
    return String.fromCodePoint(codePoint);
  });
}

function normalizeInlineText(decoded: string): string {
  return decoded
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+([.,;:!?)\]])/g, "$1")
    .replace(/([(\[])\s+/g, "$1");
}

function cleanText(rawHtmlFragment: string): string {
  // Replace explicit line/block breaks with spaces, strip inline tags without injecting stray spaces.
  const withoutTags = rawHtmlFragment
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(?:p|div|li|tr|td|th|h[1-6]|blockquote|pre)>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return normalizeInlineText(decodeHtmlEntities(withoutTags));
}

function cleanCodeText(rawCodeFragment: string): string {
  const withoutTags = rawCodeFragment
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  const decoded = decodeHtmlEntities(withoutTags).replace(/\r\n?/g, "\n");
  // Trim leading/trailing blank lines while preserving internal indentation.
  return decoded.replace(/^\n+|\n+$/g, "");
}

function extractCodeLanguage(classAttr: string | null | undefined): string | undefined {
  if (!classAttr) return undefined;
  const match = classAttr.match(/(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+-]+)/i);
  return match ? match[1].toLowerCase() : undefined;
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

function createEmptyCounts(): ExtractionElementCounts {
  return {
    headings: 0,
    paragraphs: 0,
    blockquotes: 0,
    codeBlocks: 0,
    lists: 0,
    tables: 0,
    links: 0,
    images: 0,
  };
}

function sumBlockCounts(counts: ExtractionElementCounts): number {
  return (
    counts.headings +
    counts.paragraphs +
    counts.blockquotes +
    counts.codeBlocks +
    counts.lists +
    counts.tables
  );
}

interface ExtractedItem {
  kind: "h1" | "h2" | "h3" | "paragraph" | "blockquote" | "code" | "list" | "table";
  text?: string;
  language?: string;
  ordered?: boolean;
  items?: string[];
  headers?: string[];
  rows?: string[][];
}

interface RawLinkCandidate {
  href: string;
  label: string;
  rel?: string;
}

interface ExtractionRegionData {
  items: ExtractedItem[];
  sourceCounts: ExtractionElementCounts;
  rawLinks: RawLinkCandidate[];
  timeDatetime: string;
}

function createRegionData(): ExtractionRegionData {
  return {
    items: [],
    sourceCounts: createEmptyCounts(),
    rawLinks: [],
    timeDatetime: "",
  };
}

const MAX_EXTRACTED_SECTIONS = 32;
const MAX_EXTRACTED_BLOCKS = 80;
const MAX_EXTRACTED_LINKS = 40;

function finalizeExtractedDoc(
  parser: "htmlrewriter" | "structured-fallback",
  targetUrl: string,
  rawBytes: number,
  meta: {
    rawTitle: string;
    description: string;
    author: string;
    published: string;
    keywords: string;
  },
  region: ExtractionRegionData
): StructuredDoc {
  const parsedTarget = new URL(targetUrl);
  const sections: DocSection[] = [];
  const headings: string[] = [];
  const retained = createEmptyCounts();
  let h1Text = "";
  let currentSection: DocSection | null = null;
  let totalBlocks = 0;

  const ensureSection = (): DocSection => {
    if (!currentSection) {
      currentSection = { heading: "Overview", level: 2, paragraphs: [], blocks: [] };
      headings.push("Overview");
      sections.push(currentSection);
    }
    return currentSection;
  };

  const pushBlock = (block: DocBlock): boolean => {
    if (totalBlocks >= MAX_EXTRACTED_BLOCKS) return false;
    const sec = ensureSection();
    if (!sec.blocks) sec.blocks = [];
    sec.blocks.push(block);
    sec.paragraphs.push(formatBlockAsPlainText(block));
    totalBlocks += 1;
    return true;
  };

  for (const item of region.items) {
    if (item.kind === "h1") {
      const text = item.text ?? "";
      if (!text) continue;
      if (!h1Text) {
        h1Text = text;
        retained.headings += 1;
        continue;
      }
      if (sections.length < MAX_EXTRACTED_SECTIONS) {
        headings.push(text);
        currentSection = { heading: text, level: 2, paragraphs: [], blocks: [] };
        sections.push(currentSection);
        retained.headings += 1;
      }
    } else if (item.kind === "h2" || item.kind === "h3") {
      const text = item.text ?? "";
      if (!text) continue;
      if (sections.length < MAX_EXTRACTED_SECTIONS) {
        headings.push(text);
        currentSection = {
          heading: text,
          level: item.kind === "h3" ? 3 : 2,
          paragraphs: [],
          blocks: [],
        };
        sections.push(currentSection);
        retained.headings += 1;
      }
    } else if (item.kind === "paragraph") {
      const text = item.text ?? "";
      if (!text) continue;
      if (pushBlock({ type: "paragraph", text })) {
        retained.paragraphs += 1;
      }
    } else if (item.kind === "blockquote") {
      const text = item.text ?? "";
      if (!text) continue;
      if (pushBlock({ type: "blockquote", text })) {
        retained.blockquotes += 1;
      }
    } else if (item.kind === "code") {
      const code = item.text ?? "";
      if (!code) continue;
      if (pushBlock({ type: "code", language: item.language, code })) {
        retained.codeBlocks += 1;
      }
    } else if (item.kind === "list") {
      const listItems = (item.items ?? []).filter(Boolean);
      if (listItems.length === 0) continue;
      if (pushBlock({ type: "list", ordered: Boolean(item.ordered), items: listItems })) {
        retained.lists += 1;
      }
    } else if (item.kind === "table") {
      const headers = item.headers ?? [];
      const rows = item.rows ?? [];
      if (headers.length === 0 && rows.length === 0) continue;
      if (pushBlock({ type: "table", headers, rows })) {
        retained.tables += 1;
      }
    }
  }

  const cleanSections = sections.filter(
    (s) => (s.blocks && s.blocks.length > 0) || s.paragraphs.length > 0 || headings.includes(s.heading)
  );
  const finalTitle = meta.rawTitle || h1Text || parsedTarget.hostname;
  const firstPara = cleanSections.find((s) => s.paragraphs.length > 0)?.paragraphs[0] ?? "";
  const finalSummary = meta.description || firstPara || `Extracted representation of ${parsedTarget.href}`;

  const links: DocLink[] = [];
  const seenHrefs = new Set<string>();
  let uniqueSourceLinks = 0;

  for (const cand of region.rawLinks) {
    const hrefRaw = cand.href.trim();
    if (!hrefRaw || hrefRaw.startsWith("#") || /^(?:javascript|mailto|tel|data):/i.test(hrefRaw)) {
      continue;
    }
    try {
      const resolved = new URL(hrefRaw, parsedTarget.href);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      const href = resolved.href;
      if (seenHrefs.has(href)) continue;
      seenHrefs.add(href);
      uniqueSourceLinks += 1;
      if (links.length < MAX_EXTRACTED_LINKS) {
        const label = cand.label || resolved.hostname + resolved.pathname;
        links.push({ label: label.slice(0, 120), href, rel: cand.rel });
      }
    } catch {
      // Ignore malformed hrefs.
    }
  }

  const sourceCounts: ExtractionElementCounts = {
    ...region.sourceCounts,
    links: uniqueSourceLinks,
  };
  retained.links = links.length;
  retained.images = 0;

  const dropped: ExtractionElementCounts = {
    headings: Math.max(0, sourceCounts.headings - retained.headings),
    paragraphs: Math.max(0, sourceCounts.paragraphs - retained.paragraphs),
    blockquotes: Math.max(0, sourceCounts.blockquotes - retained.blockquotes),
    codeBlocks: Math.max(0, sourceCounts.codeBlocks - retained.codeBlocks),
    lists: Math.max(0, sourceCounts.lists - retained.lists),
    tables: Math.max(0, sourceCounts.tables - retained.tables),
    links: Math.max(0, sourceCounts.links - retained.links),
    images: sourceCounts.images,
  };

  const totalSourceBlocks = sumBlockCounts(sourceCounts);
  const totalRetainedBlocks = sumBlockCounts(retained);
  const fidelityPct =
    totalSourceBlocks > 0
      ? Math.round((totalRetainedBlocks / totalSourceBlocks) * 1000) / 10
      : 100;

  const notes: string[] = [];
  if (dropped.codeBlocks > 0) notes.push(`${dropped.codeBlocks} <pre> code block(s) dropped by cap or empty content.`);
  if (dropped.tables > 0) notes.push(`${dropped.tables} <table> element(s) dropped by cap or empty content.`);
  if (dropped.lists > 0) notes.push(`${dropped.lists} list(s) dropped by cap or empty content.`);
  if (dropped.paragraphs > 0) notes.push(`${dropped.paragraphs} <p> block(s) omitted beyond the ${MAX_EXTRACTED_BLOCKS}-block cap.`);
  if (dropped.links > 0) notes.push(`${dropped.links} unique link(s) omitted beyond the ${MAX_EXTRACTED_LINKS}-link cap.`);
  if (sourceCounts.images > 0) {
    notes.push(`${sourceCounts.images} <img> element(s) present in source HTML are not embedded in text representations.`);
  }
  if (notes.length === 0) {
    notes.push("All detected headings, paragraphs, code blocks, lists, tables, and links were retained.");
  }

  const published = (meta.published || region.timeDatetime || "").slice(0, 32) || "unspecified";
  const slugPath = parsedTarget.pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
  const slug = slugPath || parsedTarget.hostname.replace(/[^a-zA-Z0-9_-]+/g, "-");

  const tags = meta.keywords
    ? meta.keywords
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10)
    : ["remote-html", parsedTarget.hostname];

  return {
    slug,
    title: finalTitle,
    author: meta.author || parsedTarget.hostname,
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
              blocks: [{ type: "paragraph", text: finalSummary }],
            },
          ],
    links,
    tags,
    sourceHtmlBytes: rawBytes,
    sourceFormat: "remote",
    extractionAudit: {
      parser,
      source: sourceCounts,
      retained,
      dropped,
      totalSourceBlocks,
      totalRetainedBlocks,
      fidelityPct,
      notes,
    },
  };
}

/**
 * Finds the inner HTML of the first occurrence of `<tagName ...>...</tagName>` respecting nested tags.
 */
function findElementInnerHtml(html: string, tagName: string): string | null {
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, "i");
  const openMatch = openRe.exec(html);
  if (!openMatch) return null;

  const contentStart = openMatch.index + openMatch[0].length;
  const tagTokenRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, "gi");
  tagTokenRe.lastIndex = contentStart;

  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tagTokenRe.exec(html)) !== null) {
    if (m[1] === "/") {
      depth -= 1;
      if (depth === 0) {
        return html.slice(contentStart, m.index);
      }
    } else if (!m[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return html.slice(contentStart);
}

/**
 * Finds the matching closing tag index for an element starting at `innerStart`.
 */
function findMatchingClose(
  html: string,
  tagName: string,
  innerStart: number
): { innerHtml: string; endIndex: number } {
  const tokenRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, "gi");
  tokenRe.lastIndex = innerStart;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    if (m[1] === "/") {
      depth -= 1;
      if (depth === 0) {
        return {
          innerHtml: html.slice(innerStart, m.index),
          endIndex: m.index + m[0].length,
        };
      }
    } else if (!m[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return {
    innerHtml: html.slice(innerStart),
    endIndex: html.length,
  };
}

function parseListItems(listInnerHtml: string): string[] {
  const items: string[] = [];
  const liOpenRe = /<li\b[^>]*>/gi;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = liOpenRe.exec(listInnerHtml)) !== null) {
    if (m.index < cursor) continue;
    const innerStart = m.index + m[0].length;
    const { innerHtml, endIndex } = findMatchingClose(listInnerHtml, "li", innerStart);
    cursor = endIndex;
    liOpenRe.lastIndex = endIndex;
    const text = cleanText(innerHtml);
    if (text) items.push(text);
  }
  return items;
}

function parseTableData(tableInnerHtml: string): { headers: string[]; rows: string[][] } {
  const headers: string[] = [];
  const rows: string[][] = [];
  const trOpenRe = /<tr\b[^>]*>/gi;
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = trOpenRe.exec(tableInnerHtml)) !== null) {
    if (m.index < cursor) continue;
    const innerStart = m.index + m[0].length;
    const { innerHtml: trHtml, endIndex } = findMatchingClose(tableInnerHtml, "tr", innerStart);
    cursor = endIndex;
    trOpenRe.lastIndex = endIndex;

    const cells: string[] = [];
    let hasTh = false;
    let hasTd = false;
    const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(trHtml)) !== null) {
      const cellTag = cellMatch[1].toLowerCase();
      if (cellTag === "th") hasTh = true;
      else hasTd = true;
      cells.push(cleanText(cellMatch[2]));
    }
    if (cells.length === 0) continue;
    if (headers.length === 0 && hasTh && !hasTd) {
      headers.push(...cells);
    } else {
      rows.push(cells);
    }
  }

  return { headers, rows };
}

/**
 * Synchronous structured HTML extractor (used directly in Node tests and as fallback
 * when Cloudflare Workers' streaming HTMLRewriter is unavailable).
 * Preserves headings, paragraphs, blockquotes, <pre><code> blocks, <ul>/<ol> lists,
 * <table> data, links, named HTML entities (including &mldr;), and emits a fidelity audit.
 */
export function extractStructuredFromRemoteHtml(html: string, targetUrl: string): StructuredDoc {
  const rawBytes = utf8ByteLength(html);

  const strippedHeadSafe = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const titleMatch = strippedHeadSafe.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch ? cleanText(titleMatch[1]) : "";

  const description = extractMetaContent(strippedHeadSafe, ["description", "og:description", "twitter:description"]);
  const author = extractMetaContent(strippedHeadSafe, ["author", "article:author"]);
  const published = extractMetaContent(strippedHeadSafe, [
    "article:published_time",
    "date",
    "pubdate",
    "publish_date",
  ]);
  const keywords = extractMetaContent(strippedHeadSafe, ["keywords"]);

  const contentRegion =
    findElementInnerHtml(strippedHeadSafe, "article") ??
    findElementInnerHtml(strippedHeadSafe, "main") ??
    findElementInnerHtml(strippedHeadSafe, "body") ??
    strippedHeadSafe;

  const region = createRegionData();
  const blockOpenRe = /<(h[1-3]|p|blockquote|pre|ul|ol|table)\b([^>]*)>/gi;
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = blockOpenRe.exec(contentRegion)) !== null) {
    if (m.index < cursor) continue;
    const tag = m[1].toLowerCase();
    const openAttrs = m[2];
    const innerStart = m.index + m[0].length;
    const { innerHtml, endIndex } = findMatchingClose(contentRegion, tag, innerStart);
    cursor = endIndex;
    blockOpenRe.lastIndex = endIndex;

    if (tag === "h1" || tag === "h2" || tag === "h3") {
      const text = cleanText(innerHtml);
      if (text) {
        region.sourceCounts.headings += 1;
        region.items.push({ kind: tag, text });
      }
    } else if (tag === "p") {
      const text = cleanText(innerHtml);
      if (text) {
        region.sourceCounts.paragraphs += 1;
        region.items.push({ kind: "paragraph", text });
      }
    } else if (tag === "blockquote") {
      const text = cleanText(innerHtml);
      if (text) {
        region.sourceCounts.blockquotes += 1;
        region.items.push({ kind: "blockquote", text });
      }
    } else if (tag === "pre") {
      const codeTagMatch = innerHtml.match(/<code\b([^>]*)>/i);
      const attrs = codeTagMatch ? parseAttributes(codeTagMatch[1]) : parseAttributes(openAttrs);
      const language = extractCodeLanguage(attrs.class);
      const code = cleanCodeText(innerHtml);
      if (code) {
        region.sourceCounts.codeBlocks += 1;
        region.items.push({ kind: "code", text: code, language });
      }
    } else if (tag === "ul" || tag === "ol") {
      const listItems = parseListItems(innerHtml);
      if (listItems.length > 0) {
        region.sourceCounts.lists += 1;
        region.items.push({ kind: "list", ordered: tag === "ol", items: listItems });
      }
    } else if (tag === "table") {
      const { headers, rows } = parseTableData(innerHtml);
      if (headers.length > 0 || rows.length > 0) {
        region.sourceCounts.tables += 1;
        region.items.push({ kind: "table", headers, rows });
      }
    }
  }

  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(contentRegion)) !== null) {
    const attrs = parseAttributes(linkMatch[1]);
    if (attrs.href) {
      region.rawLinks.push({
        href: attrs.href,
        label: cleanText(linkMatch[2]),
        rel: attrs.rel,
      });
    }
  }

  const imgMatches = contentRegion.match(/<img\b[^>]*>/gi);
  region.sourceCounts.images = imgMatches ? imgMatches.length : 0;

  const timeMatch = contentRegion.match(/<time\b[^>]*datetime\s*=\s*["']([^"']+)["'][^>]*>/i);
  region.timeDatetime = timeMatch?.[1] ?? "";

  return finalizeExtractedDoc(
    "structured-fallback",
    targetUrl,
    rawBytes,
    { rawTitle, description, author, published, keywords },
    region
  );
}

/**
 * Streaming Cloudflare Workers HTMLRewriter extractor with automatic fallback to
 * extractStructuredFromRemoteHtml when HTMLRewriter is not present (e.g., Node tests).
 */
export async function extractStructuredFromRemoteHtmlAsync(
  html: string,
  targetUrl: string
): Promise<StructuredDoc> {
  if (typeof HTMLRewriter !== "function") {
    return extractStructuredFromRemoteHtml(html, targetUrl);
  }

  const rawBytes = utf8ByteLength(html);
  const titleParts: string[] = [];
  let description = "";
  let author = "";
  let published = "";
  let keywords = "";

  const regions: Record<"article" | "main" | "body", ExtractionRegionData> = {
    article: createRegionData(),
    main: createRegionData(),
    body: createRegionData(),
  };

  let articleDepth = 0;
  let mainDepth = 0;
  let bodyDepth = 0;
  let ignoredDepth = 0;

  const activeRegionTargets = (): ExtractionRegionData[] => {
    const out: ExtractionRegionData[] = [];
    if (articleDepth > 0) out.push(regions.article);
    if (mainDepth > 0) out.push(regions.main);
    if (bodyDepth > 0) out.push(regions.body);
    return out;
  };

  type ActiveBlockState =
    | { kind: "h1" | "h2" | "h3" | "paragraph" | "blockquote"; chunks: string[]; targets: ExtractionRegionData[] }
    | { kind: "code"; language?: string; chunks: string[]; targets: ExtractionRegionData[] }
    | { kind: "list"; ordered: boolean; items: string[]; currentItem: string[] | null; itemDepth: number; targets: ExtractionRegionData[] }
    | {
        kind: "table";
        headers: string[];
        rows: string[][];
        currentRow: { cells: string[]; hasTh: boolean; hasTd: boolean } | null;
        currentCell: string[] | null;
        targets: ExtractionRegionData[];
      };

  let activeBlock: ActiveBlockState | null = null;
  let activeLink: { href: string; rel?: string; chunks: string[]; targets: ExtractionRegionData[] } | null = null;

  const rewriter = new HTMLRewriter()
    .on("script, style, noscript, svg, template, iframe", {
      element(el) {
        ignoredDepth += 1;
        el.onEndTag(() => {
          ignoredDepth = Math.max(0, ignoredDepth - 1);
        });
      },
    })
    .on("title", {
      text(chunk) {
        if (ignoredDepth === 0) titleParts.push(chunk.text);
      },
    })
    .on("meta", {
      element(el) {
        const key = (el.getAttribute("name") ?? el.getAttribute("property") ?? "").toLowerCase();
        const content = (el.getAttribute("content") ?? "").replace(/\s+/g, " ").trim();
        if (!key || !content) return;
        const decoded = decodeHtmlEntities(content);
        if (!description && (key === "description" || key === "og:description" || key === "twitter:description")) {
          description = decoded;
        } else if (!author && (key === "author" || key === "article:author")) {
          author = decoded;
        } else if (
          !published &&
          (key === "article:published_time" || key === "date" || key === "pubdate" || key === "publish_date")
        ) {
          published = decoded;
        } else if (!keywords && key === "keywords") {
          keywords = decoded;
        }
      },
    })
    .on("article", {
      element(el) {
        articleDepth += 1;
        el.onEndTag(() => {
          articleDepth = Math.max(0, articleDepth - 1);
        });
      },
    })
    .on("main", {
      element(el) {
        mainDepth += 1;
        el.onEndTag(() => {
          mainDepth = Math.max(0, mainDepth - 1);
        });
      },
    })
    .on("body", {
      element(el) {
        bodyDepth += 1;
        el.onEndTag(() => {
          bodyDepth = Math.max(0, bodyDepth - 1);
        });
      },
    })
    .on("time", {
      element(el) {
        if (ignoredDepth > 0) return;
        const dt = el.getAttribute("datetime");
        if (!dt) return;
        for (const r of activeRegionTargets()) {
          if (!r.timeDatetime) r.timeDatetime = dt;
        }
      },
    })
    .on("img", {
      element() {
        if (ignoredDepth > 0) return;
        for (const r of activeRegionTargets()) {
          r.sourceCounts.images += 1;
        }
      },
    })
    .on("a", {
      element(el) {
        if (ignoredDepth > 0) return;
        const href = el.getAttribute("href");
        if (!href) return;
        const targets = activeRegionTargets();
        if (targets.length === 0) return;
        const linkObj = {
          href: decodeHtmlEntities(href),
          rel: el.getAttribute("rel") ?? undefined,
          chunks: [] as string[],
          targets,
        };
        activeLink = linkObj;
        el.onEndTag(() => {
          const label = normalizeInlineText(decodeHtmlEntities(linkObj.chunks.join("")));
          for (const r of linkObj.targets) {
            r.rawLinks.push({ href: linkObj.href, label, rel: linkObj.rel });
          }
          if (activeLink === linkObj) activeLink = null;
        });
      },
      text(chunk) {
        if (ignoredDepth === 0 && activeLink) {
          activeLink.chunks.push(chunk.text);
        }
      },
    })
    .on("h1, h2, h3, p, blockquote", {
      element(el) {
        if (ignoredDepth > 0 || activeBlock !== null) return;
        const targets = activeRegionTargets();
        if (targets.length === 0) return;
        const tag = el.tagName.toLowerCase();
        const kind =
          tag === "h1" || tag === "h2" || tag === "h3"
            ? tag
            : tag === "blockquote"
              ? "blockquote"
              : "paragraph";
        const state: ActiveBlockState = { kind, chunks: [], targets };
        activeBlock = state;
        el.onEndTag(() => {
          const text = normalizeInlineText(decodeHtmlEntities(state.chunks.join("")));
          if (text) {
            for (const r of state.targets) {
              if (kind === "h1" || kind === "h2" || kind === "h3") {
                r.sourceCounts.headings += 1;
              } else if (kind === "blockquote") {
                r.sourceCounts.blockquotes += 1;
              } else {
                r.sourceCounts.paragraphs += 1;
              }
              r.items.push({ kind, text });
            }
          }
          if (activeBlock === state) activeBlock = null;
        });
      },
      text(chunk) {
        if (ignoredDepth > 0 || !activeBlock) return;
        if (
          activeBlock.kind === "h1" ||
          activeBlock.kind === "h2" ||
          activeBlock.kind === "h3" ||
          activeBlock.kind === "paragraph" ||
          activeBlock.kind === "blockquote"
        ) {
          activeBlock.chunks.push(chunk.text);
        }
      },
    })
    .on("br", {
      element() {
        if (ignoredDepth > 0 || !activeBlock) return;
        if (
          activeBlock.kind === "h1" ||
          activeBlock.kind === "h2" ||
          activeBlock.kind === "h3" ||
          activeBlock.kind === "paragraph" ||
          activeBlock.kind === "blockquote"
        ) {
          activeBlock.chunks.push(" ");
        } else if (activeBlock.kind === "code") {
          activeBlock.chunks.push("\n");
        } else if (activeBlock.kind === "list" && activeBlock.currentItem) {
          activeBlock.currentItem.push(" ");
        } else if (activeBlock.kind === "table" && activeBlock.currentCell) {
          activeBlock.currentCell.push(" ");
        }
      },
    })
    .on("pre", {
      element(el) {
        if (ignoredDepth > 0 || activeBlock !== null) return;
        const targets = activeRegionTargets();
        if (targets.length === 0) return;
        const state: ActiveBlockState = {
          kind: "code",
          language: extractCodeLanguage(el.getAttribute("class")),
          chunks: [],
          targets,
        };
        activeBlock = state;
        el.onEndTag(() => {
          const code = decodeHtmlEntities(state.chunks.join(""))
            .replace(/\r\n?/g, "\n")
            .replace(/^\n+|\n+$/g, "");
          if (code) {
            for (const r of state.targets) {
              r.sourceCounts.codeBlocks += 1;
              r.items.push({ kind: "code", text: code, language: state.language });
            }
          }
          if (activeBlock === state) activeBlock = null;
        });
      },
      text(chunk) {
        if (ignoredDepth === 0 && activeBlock && activeBlock.kind === "code") {
          activeBlock.chunks.push(chunk.text);
        }
      },
    })
    .on("pre code", {
      element(el) {
        if (ignoredDepth === 0 && activeBlock && activeBlock.kind === "code" && !activeBlock.language) {
          activeBlock.language = extractCodeLanguage(el.getAttribute("class"));
        }
      },
    })
    .on("ul, ol", {
      element(el) {
        if (ignoredDepth > 0 || activeBlock !== null) return;
        const targets = activeRegionTargets();
        if (targets.length === 0) return;
        const state: ActiveBlockState = {
          kind: "list",
          ordered: el.tagName.toLowerCase() === "ol",
          items: [],
          currentItem: null,
          itemDepth: 0,
          targets,
        };
        activeBlock = state;
        el.onEndTag(() => {
          if (state.items.length > 0) {
            for (const r of state.targets) {
              r.sourceCounts.lists += 1;
              r.items.push({ kind: "list", ordered: state.ordered, items: state.items });
            }
          }
          if (activeBlock === state) activeBlock = null;
        });
      },
    })
    .on("li", {
      element(el) {
        if (ignoredDepth > 0 || !activeBlock || activeBlock.kind !== "list") return;
        const listState = activeBlock;
        listState.itemDepth += 1;
        if (listState.itemDepth === 1) {
          listState.currentItem = [];
          el.onEndTag(() => {
            if (listState.currentItem) {
              const text = normalizeInlineText(decodeHtmlEntities(listState.currentItem.join("")));
              if (text) listState.items.push(text);
              listState.currentItem = null;
            }
            listState.itemDepth = Math.max(0, listState.itemDepth - 1);
          });
        } else {
          el.onEndTag(() => {
            listState.itemDepth = Math.max(0, listState.itemDepth - 1);
          });
        }
      },
      text(chunk) {
        if (ignoredDepth === 0 && activeBlock && activeBlock.kind === "list" && activeBlock.currentItem) {
          activeBlock.currentItem.push(chunk.text);
        }
      },
    })
    .on("table", {
      element(el) {
        if (ignoredDepth > 0 || activeBlock !== null) return;
        const targets = activeRegionTargets();
        if (targets.length === 0) return;
        const state: ActiveBlockState = {
          kind: "table",
          headers: [],
          rows: [],
          currentRow: null,
          currentCell: null,
          targets,
        };
        activeBlock = state;
        el.onEndTag(() => {
          if (state.headers.length > 0 || state.rows.length > 0) {
            for (const r of state.targets) {
              r.sourceCounts.tables += 1;
              r.items.push({ kind: "table", headers: state.headers, rows: state.rows });
            }
          }
          if (activeBlock === state) activeBlock = null;
        });
      },
    })
    .on("table tr", {
      element(el) {
        if (ignoredDepth > 0 || !activeBlock || activeBlock.kind !== "table") return;
        const tableState = activeBlock;
        const rowState = { cells: [] as string[], hasTh: false, hasTd: false };
        tableState.currentRow = rowState;
        el.onEndTag(() => {
          if (rowState.cells.length > 0) {
            if (tableState.headers.length === 0 && rowState.hasTh && !rowState.hasTd) {
              tableState.headers.push(...rowState.cells);
            } else {
              tableState.rows.push(rowState.cells);
            }
          }
          if (tableState.currentRow === rowState) tableState.currentRow = null;
        });
      },
    })
    .on("table th, table td", {
      element(el) {
        if (ignoredDepth > 0 || !activeBlock || activeBlock.kind !== "table") return;
        const tableState = activeBlock;
        const rowState = tableState.currentRow;
        if (!rowState) return;
        if (el.tagName.toLowerCase() === "th") rowState.hasTh = true;
        else rowState.hasTd = true;
        const cellChunks: string[] = [];
        tableState.currentCell = cellChunks;
        el.onEndTag(() => {
          rowState.cells.push(normalizeInlineText(decodeHtmlEntities(cellChunks.join(""))));
          if (tableState.currentCell === cellChunks) tableState.currentCell = null;
        });
      },
      text(chunk) {
        if (ignoredDepth === 0 && activeBlock && activeBlock.kind === "table" && activeBlock.currentCell) {
          activeBlock.currentCell.push(chunk.text);
        }
      },
    });

  const transformed = rewriter.transform(
    new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } })
  );
  await transformed.arrayBuffer();

  const chosenRegion =
    regions.article.items.length > 0
      ? regions.article
      : regions.main.items.length > 0
        ? regions.main
        : regions.body;

  if (chosenRegion.items.length === 0 && chosenRegion.rawLinks.length === 0) {
    // Fragment without <body>/<main>/<article> wrapper: fall back cleanly.
    return extractStructuredFromRemoteHtml(html, targetUrl);
  }

  const rawTitle = normalizeInlineText(decodeHtmlEntities(titleParts.join("")));
  return finalizeExtractedDoc(
    "htmlrewriter",
    targetUrl,
    rawBytes,
    { rawTitle, description, author, published, keywords },
    chosenRegion
  );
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
    return true;
  }
  if (/^fe[89ab][0-9a-f]?:/i.test(withoutZone)) {
    return true;
  }
  if (/^f[cd][0-9a-f]{0,2}:/i.test(withoutZone)) {
    return true;
  }
  if (/^ff[0-9a-f]{0,2}:/i.test(withoutZone)) {
    return true;
  }
  if (withoutZone.startsWith("100::") || withoutZone.startsWith("2001:db8:")) {
    return true;
  }
  return false;
}

/**
 * Validates that a remote fetch target is a public HTTPS URL at the URL/hostname/IP-literal level
 * (rejecting non-HTTPS schemes, embedded credentials, non-443 ports, internal hostnames, and
 * private/loopback IP literals). DNS-level private-IP egress protection is enforced by the
 * Cloudflare Workers runtime rather than JavaScript DNS resolution.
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
  promptPolicy: "not-sent" | "ignored-to-prevent-vary-collapse";
  hypotheticalVaryHeader: string;
  verdict: string;
}

/**
 * Evaluates cache-key policy contrasting bounded RFC 9110 `Vary: Accept` (4 canonical variants)
 * against unbounded free-form headers such as `Accept-Prompt`.
 * Actual HIT/MISS collapse is measured via `/api/cache-probe`.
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
      promptPolicy: "not-sent",
      hypotheticalVaryHeader: "Accept",
      verdict:
        "Coarse RFC 9110 Accept negotiation keeps shared CDN caches bounded to 4 canonical variants (html, markdown, jsonld, json).",
    };
  }

  const promptBytes = utf8ByteLength(prompt);

  return {
    coarseVaryHeader: "Accept",
    coarseVariantCount: 4,
    promptProvided: true,
    promptBytes,
    promptPolicy: "ignored-to-prevent-vary-collapse",
    hypotheticalVaryHeader: "Accept, Accept-Prompt",
    verdict: `Vary: Accept, Accept-Prompt fragments shared CDN caches into 1 unique cache entry per distinct prompt string (${promptBytes} B sent) and exposes client preference text on the first request. This origin ignores Accept-Prompt and holds Vary: Accept. Run /api/cache-probe to measure HIT/MISS collapse directly.`,
  };
}
