import {
  BUILTIN_DOCS,
  FORMAT_CONTENT_TYPES,
  MEDIA_FORMATS,
  UNIVERSAL_FORMATS,
  UNIVERSAL_MEDIA_TYPES,
  analyzeCacheKeyImpact,
  applyMinimalPreference,
  estimateTokens,
  extractStructuredFromRemoteHtmlAsync,
  getBuiltinDoc,
  isMediaFormat,
  measureGzipBytes,
  parseAcceptHeader,
  parseClientPreferences,
  parseUniversalAccept,
  renderDocAsHtml,
  renderDocAsJson,
  renderDocAsJsonLd,
  renderDocAsMarkdown,
  renderRepresentation,
  renderSemanticArticleHtml,
  utf8ByteLength,
  validateRemoteHttpsUrl,
  type ClientPreferences,
  type MediaFormat,
  type NegotiatedFormat,
  type RenderedRepresentation,
  type StructuredDoc,
  type UniversalFormat,
} from "./negotiate.ts";
import { renderMediaRepresentation } from "./media.ts";

const MAX_REMOTE_HTML_BYTES = 512 * 1024; // 512 KiB
const REMOTE_FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECT_HOPS = 2;
const USER_AGENT = "hyper-content-negotiation-lab/0.2 (+https://hyper-content-negotiation-lab.kinlan-test.workers.dev)";

const WORKBENCH_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*",
].join("; ");

const DOC_HTML_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*",
].join("; ");

function applySecurityHeaders(headers: Headers, isHtmlDoc = false): void {
  headers.set("Content-Security-Policy", isHtmlDoc ? DOC_HTML_CSP : WORKBENCH_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

function applyCorsHeaders(headers: Headers): void {
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Accept, Accept-Prompt, Content-Type, Prefer, Save-Data");
  headers.set(
    "Access-Control-Expose-Headers",
    [
      "Vary",
      "Link",
      "Content-Location",
      "X-Negotiated-Format",
      "X-Negotiation-Source",
      "X-Negotiation-Acceptable",
      "X-Negotiation-Strict",
      "X-Matched-Accept-Range",
      "X-Cache-Key-Strategy",
      "X-Accept-Prompt-Status",
      "X-Accept-Prompt-Bytes",
      "X-Content-Bytes",
      "X-Est-Tokens",
      "X-Source-Url",
      "X-Source-Html-Bytes",
      "X-Source-Truncated",
      "X-Negotiated-Bytes",
      "X-Byte-Reduction-Pct",
      "X-Extraction-Parser",
      "X-Extraction-Fidelity-Pct",
      "Preference-Applied",
      "Accept-CH",
      "X-Client-Hints-Received",
      "X-Client-Hints-Applied",
      "X-Theme",
      "X-Image-Dimensions",
      "X-Audio-Duration-Sec",
      "X-Audio-Chapters",
      "X-Audio-Format",
      "X-Storyboard-Scenes",
      "X-Storyboard-Duration-Sec",
      "Content-Disposition",
      "Location",
      "Retry-After",
    ].join(", ")
  );
}

function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
  headOnly = false
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  applySecurityHeaders(headers);
  applyCorsHeaders(headers);
  return new Response(headOnly ? null : JSON.stringify(payload, null, 2) + "\n", { status, headers });
}

function isStrictMode(url: URL): boolean {
  const raw = (url.searchParams.get("strict") ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true";
}

const NEGOTIATION_VARY = "Accept, Prefer, Save-Data, Sec-CH-Prefers-Color-Scheme";
const ACCEPT_CH_VALUE = "Sec-CH-Prefers-Color-Scheme";
const CACHE_KEY_STRATEGY = "bounded: 9 Accept variants x enumerated hints (no free-form prompt)";

const FORMAT_FILE_EXTENSIONS: Record<UniversalFormat, string> = {
  html: "html",
  markdown: "md",
  jsonld: "jsonld",
  json: "json",
  png: "png",
  svg: "svg",
  wav: "wav",
  vtt: "vtt",
  storyboard: "storyboard.json",
};

const FORMAT_KINDS: Record<UniversalFormat, string> = {
  html: "document",
  markdown: "text",
  jsonld: "structured-data",
  json: "structured-data",
  png: "image",
  svg: "image",
  wav: "audio",
  vtt: "timed-text",
  storyboard: "timed-structured-data",
};

const FORMAT_DESCRIPTIONS: Record<UniversalFormat, string> = {
  html: "Styled article page for browsers.",
  markdown: "Compact Markdown with YAML frontmatter for text-oriented readers.",
  jsonld: "Schema.org Article graph for structured consumers.",
  json: "Plain JSON document model (sections, blocks, links).",
  png: "800x520 editorial poster card rendered with a 5x7 bitmap font (binary PNG).",
  svg: "Vector editorial poster card with section takeaways and reference badges.",
  wav: "16-bit mono 16 kHz PCM sonic briefing with chime cues per section heading.",
  vtt: "WebVTT caption track for the storyboard reel.",
  storyboard: "Timed multi-scene storyboard (headline, beat, narration, theme) for a lean-back reel.",
};

function withFormat(baseUrlWithQuery: string, format: UniversalFormat): string {
  const sep = baseUrlWithQuery.includes("?") ? "&" : "?";
  return `${baseUrlWithQuery}${sep}format=${format}`;
}

function buildAlternateLinkHeader(baseUrlWithQuery: string): string {
  const links = UNIVERSAL_FORMATS.filter((f) => f !== "html").map(
    (f) => `<${withFormat(baseUrlWithQuery, f)}>; rel="alternate"; type="${UNIVERSAL_MEDIA_TYPES[f]}"`
  );
  links.push(`<${baseUrlWithQuery}>; rel="canonical"`);
  return links.join(", ");
}

function buildAlternatesObject(baseUrlWithQuery: string): Record<UniversalFormat, string> {
  const out = {} as Record<UniversalFormat, string>;
  for (const f of UNIVERSAL_FORMATS) out[f] = withFormat(baseUrlWithQuery, f);
  return out;
}

function buildAsyncTranscodeUrl(origin: string, asyncTarget: string, accept = "video/mp4"): string {
  return `${origin}/api/async-transcode?target=${encodeURIComponent(asyncTarget)}&accept=${encodeURIComponent(accept)}`;
}

function buildContentLocation(relativeBasePath: string, format: UniversalFormat): string {
  return withFormat(relativeBasePath, format);
}

function buildNotAcceptableResponse(
  request: Request,
  canonicalUrl: string,
  requestedAccept: string,
  matchedRange: string,
  promptProvided: boolean,
  promptPolicy: string,
  promptBytes: number,
  asyncTranscodeUrl?: string
): Response {
  const extraHeaders: Record<string, string> = {
    Vary: "Accept",
    Link: buildAlternateLinkHeader(canonicalUrl),
    "X-Negotiated-Format": "none",
    "X-Negotiation-Source": "accept",
    "X-Negotiation-Acceptable": "false",
    "X-Negotiation-Strict": "true",
    "X-Matched-Accept-Range": matchedRange,
    "X-Cache-Key-Strategy": CACHE_KEY_STRATEGY,
  };
  if (promptProvided) {
    extraHeaders["X-Accept-Prompt-Status"] = promptPolicy;
    extraHeaders["X-Accept-Prompt-Bytes"] = String(promptBytes);
  }
  const wantsVideo = /\bvideo\//i.test(requestedAccept);
  return jsonResponse(
    {
      error: `No supported representation matches Accept header "${requestedAccept}".`,
      code: "NOT_ACCEPTABLE",
      requestedAccept,
      availableMediaTypes: UNIVERSAL_FORMATS.map((f) => UNIVERSAL_MEDIA_TYPES[f]),
      alternates: buildAlternatesObject(canonicalUrl),
      ...(asyncTranscodeUrl
        ? {
            deferred: {
              "video/mp4": asyncTranscodeUrl,
              note: wantsVideo
                ? "Video is not rendered synchronously. Request the deferred transcode job (202 Accepted) or use the storyboard/vtt/wav alternates."
                : "Deferred transcode jobs are available for video/* via 202 Accepted.",
            },
          }
        : {}),
    },
    406,
    extraHeaders,
    request.method === "HEAD"
  );
}

interface UniversalRendered {
  format: UniversalFormat;
  contentType: string;
  body: string | Uint8Array<ArrayBuffer>;
  byteLength: number;
  estTokens: number | null;
  headers: Record<string, string>;
  minimalApplied: boolean;
}

async function renderUniversal(
  doc: StructuredDoc,
  format: UniversalFormat,
  textCanonicalUrl: string,
  mediaCanonicalUrl: string,
  prefs: Pick<ClientPreferences, "minimal" | "saveData" | "colorScheme">
): Promise<UniversalRendered> {
  if (isMediaFormat(format)) {
    const media = await renderMediaRepresentation(doc, format, {
      canonicalUrl: mediaCanonicalUrl,
      colorScheme: prefs.colorScheme,
      saveData: prefs.saveData,
    });
    return { ...media, minimalApplied: false };
  }
  const minimalApplied = prefs.minimal || prefs.saveData;
  const effectiveDoc = minimalApplied ? applyMinimalPreference(doc) : doc;
  const rendered = renderRepresentation(effectiveDoc, format, textCanonicalUrl);
  return {
    format: rendered.format,
    contentType: rendered.contentType,
    body: rendered.body,
    byteLength: rendered.byteLength,
    estTokens: rendered.estTokens,
    headers: {},
    minimalApplied,
  };
}

interface RepresentationContext {
  doc: StructuredDoc;
  /** Absolute lab URL of the negotiated resource (`/docs/:slug` or `/negotiate?url=`). */
  endpointUrl: string;
  /** Relative form of endpointUrl used for Content-Location. */
  relativeBasePath: string;
  /** Canonical URL used inside text renderers (link rel=canonical, JSON-LD @id). */
  textCanonicalUrl: string;
  /** Value handed to `/api/async-transcode?target=`. */
  asyncTarget: string;
  cacheControl: string;
  extraHeaders: Record<string, string>;
  sourceHtmlBytes?: number;
}

async function buildReactiveResponse(
  request: Request,
  url: URL,
  ctx: RepresentationContext,
  prefs: ClientPreferences
): Promise<Response> {
  const representations = [];
  for (const f of UNIVERSAL_FORMATS) {
    const rendered = await renderUniversal(ctx.doc, f, ctx.textCanonicalUrl, ctx.endpointUrl, {
      minimal: false,
      saveData: false,
      colorScheme: prefs.colorScheme,
    });
    representations.push({
      format: f,
      contentType: UNIVERSAL_MEDIA_TYPES[f],
      url: withFormat(ctx.endpointUrl, f),
      bytes: rendered.byteLength,
      estTokens: rendered.estTokens,
      cacheable: true,
      cacheControl: ctx.cacheControl,
      kind: FORMAT_KINDS[f],
      description: FORMAT_DESCRIPTIONS[f],
      status: 200,
    });
  }
  representations.push({
    format: "mp4",
    contentType: "video/mp4",
    url: buildAsyncTranscodeUrl(url.origin, ctx.asyncTarget),
    bytes: null,
    estTokens: null,
    cacheable: false,
    cacheControl: "no-store",
    kind: "deferred",
    description: "Deferred transcode job: 202 Accepted with Location + Retry-After, completing to a storyboard reel manifest.",
    status: 202,
  });

  const headers: Record<string, string> = {
    ...ctx.extraHeaders,
    Vary: NEGOTIATION_VARY,
    Link: buildAlternateLinkHeader(ctx.endpointUrl),
    "Cache-Control": ctx.cacheControl,
    "Accept-CH": ACCEPT_CH_VALUE,
    "X-Negotiated-Format": "reactive",
    "X-Negotiation-Source": "mode=reactive",
  };
  return jsonResponse(
    {
      status: 300,
      code: "MULTIPLE_CHOICES",
      mechanism: "reactive negotiation (RFC 9110 Section 12.2 / 15.4.1)",
      resource: ctx.endpointUrl,
      title: ctx.doc.title,
      note: "The server lists every representation and the client picks one. This costs an extra round trip but lets the client see byte costs before downloading.",
      representations,
    },
    300,
    headers,
    request.method === "HEAD"
  );
}

async function serveNegotiatedRepresentation(
  request: Request,
  url: URL,
  ctx: RepresentationContext
): Promise<Response> {
  const prefs = parseClientPreferences(request.headers, url.searchParams);
  const modeParam = (url.searchParams.get("mode") ?? "").trim().toLowerCase();
  if (modeParam === "reactive") {
    return buildReactiveResponse(request, url, ctx, prefs);
  }

  const strict = isStrictMode(url);
  const acceptHeader = request.headers.get("Accept");
  const negotiation = parseUniversalAccept(acceptHeader, url.searchParams.get("format"));
  const cacheAnalysis = analyzeCacheKeyImpact(request.headers.get("Accept-Prompt"));

  if (strict && !negotiation.acceptable) {
    return buildNotAcceptableResponse(
      request,
      ctx.endpointUrl,
      acceptHeader ?? "",
      negotiation.matchedRange,
      cacheAnalysis.promptProvided,
      cacheAnalysis.promptPolicy,
      cacheAnalysis.promptBytes,
      buildAsyncTranscodeUrl(url.origin, ctx.asyncTarget)
    );
  }

  const rendered = await renderUniversal(ctx.doc, negotiation.format, ctx.textCanonicalUrl, ctx.endpointUrl, prefs);

  const headers = new Headers({
    "Content-Type": rendered.contentType,
    "Content-Location": buildContentLocation(ctx.relativeBasePath, rendered.format),
    Vary: NEGOTIATION_VARY,
    "Accept-CH": ACCEPT_CH_VALUE,
    "Cache-Control": ctx.cacheControl,
    "X-Negotiated-Format": rendered.format,
    "X-Negotiation-Source": negotiation.source,
    "X-Negotiation-Acceptable": String(negotiation.acceptable),
    "X-Negotiation-Strict": String(strict),
    "X-Matched-Accept-Range": negotiation.matchedRange,
    "X-Cache-Key-Strategy": CACHE_KEY_STRATEGY,
    "X-Content-Bytes": String(rendered.byteLength),
    Link: buildAlternateLinkHeader(ctx.endpointUrl),
  });
  for (const [k, v] of Object.entries(ctx.extraHeaders)) headers.set(k, v);
  for (const [k, v] of Object.entries(rendered.headers)) headers.set(k, v);
  if (rendered.estTokens !== null) headers.set("X-Est-Tokens", String(rendered.estTokens));
  if (typeof ctx.sourceHtmlBytes === "number" && ctx.sourceHtmlBytes > 0) {
    const reductionPct = Math.round(((ctx.sourceHtmlBytes - rendered.byteLength) / ctx.sourceHtmlBytes) * 1000) / 10;
    headers.set("X-Negotiated-Bytes", String(rendered.byteLength));
    headers.set("X-Byte-Reduction-Pct", String(reductionPct));
  }
  if (isMediaFormat(rendered.format)) {
    headers.set(
      "Content-Disposition",
      `inline; filename="${(ctx.doc.slug || "page").replace(/[^a-z0-9-]/gi, "-").slice(0, 60)}.${FORMAT_FILE_EXTENSIONS[rendered.format]}"`
    );
  }
  if (rendered.minimalApplied && prefs.minimal) {
    headers.set("Preference-Applied", prefs.preferenceApplied.join(", "));
  }
  if (prefs.hintsReceived.length > 0) {
    headers.set("X-Client-Hints-Received", prefs.hintsReceived.join(" | ").replace(/[^\x20-\x7e]/g, "?"));
  }
  const hintsApplied = prefs.hintsApplied.filter(
    (h) =>
      (h === "save-data" && (rendered.minimalApplied || rendered.format === "wav" || rendered.format === "storyboard" || rendered.format === "vtt")) ||
      (h.startsWith("prefers-color-scheme") && (rendered.format === "png" || rendered.format === "svg" || rendered.format === "storyboard"))
  );
  if (hintsApplied.length > 0) headers.set("X-Client-Hints-Applied", hintsApplied.join(", "));
  if (cacheAnalysis.promptProvided) {
    headers.set("X-Accept-Prompt-Status", cacheAnalysis.promptPolicy);
    headers.set("X-Accept-Prompt-Bytes", String(cacheAnalysis.promptBytes));
  }
  applySecurityHeaders(headers, rendered.format === "html" || rendered.format === "svg");
  applyCorsHeaders(headers);

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(rendered.body, { status: 200, headers });
}

interface RemoteFetchSuccess {
  ok: true;
  finalUrl: string;
  html: string;
  bytesRead: number;
  truncated: boolean;
  upstreamStatus: number;
  upstreamContentType: string;
  redirectsFollowed: number;
}

interface RemoteFetchFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
  url: string;
}

async function readStreamBounded(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<{ text: string; bytesRead: number; truncated: boolean }> {
  if (!body) {
    return { text: "", bytesRead: 0, truncated: false };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(combined),
    bytesRead: total,
    truncated,
  };
}

async function fetchRemoteHtmlSafely(rawUrl: string): Promise<RemoteFetchSuccess | RemoteFetchFailure> {
  const initialValidation = validateRemoteHttpsUrl(rawUrl);
  if (!initialValidation.ok) {
    return {
      ok: false,
      status: 400,
      code: initialValidation.code,
      error: initialValidation.error,
      url: rawUrl,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);

  let currentUrl = initialValidation.normalizedUrl;
  let redirectsFollowed = 0;

  try {
    while (true) {
      const upstream = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5,*/*;q=0.1",
        },
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get("Location");
        if (upstream.body) {
          await upstream.body.cancel();
        }
        if (!location) {
          return {
            ok: false,
            status: 502,
            code: "INVALID_REDIRECT",
            error: `Upstream returned HTTP ${upstream.status} without a Location header.`,
            url: currentUrl,
          };
        }
        if (redirectsFollowed >= MAX_REDIRECT_HOPS) {
          return {
            ok: false,
            status: 502,
            code: "TOO_MANY_REDIRECTS",
            error: `Upstream exceeded maximum of ${MAX_REDIRECT_HOPS} redirect hops.`,
            url: currentUrl,
          };
        }

        let nextResolved: string;
        try {
          nextResolved = new URL(location, currentUrl).href;
        } catch {
          return {
            ok: false,
            status: 502,
            code: "INVALID_REDIRECT",
            error: `Upstream returned malformed redirect Location "${location}".`,
            url: currentUrl,
          };
        }

        const hopValidation = validateRemoteHttpsUrl(nextResolved);
        if (!hopValidation.ok) {
          return {
            ok: false,
            status: 400,
            code: hopValidation.code,
            error: `Redirect target blocked by SSRF guard: ${hopValidation.error}`,
            url: nextResolved,
          };
        }

        currentUrl = hopValidation.normalizedUrl;
        redirectsFollowed += 1;
        continue;
      }

      if (!upstream.ok) {
        if (upstream.body) {
          await upstream.body.cancel();
        }
        return {
          ok: false,
          status: 502,
          code: "UPSTREAM_HTTP_ERROR",
          error: `Upstream origin responded with HTTP ${upstream.status} ${upstream.statusText}.`,
          url: currentUrl,
        };
      }

      const contentType = (upstream.headers.get("Content-Type") ?? "text/html").toLowerCase();
      if (
        !contentType.includes("text/html") &&
        !contentType.includes("application/xhtml+xml") &&
        !contentType.includes("text/plain")
      ) {
        if (upstream.body) {
          await upstream.body.cancel();
        }
        return {
          ok: false,
          status: 415,
          code: "UNSUPPORTED_MEDIA_TYPE",
          error: `Expected HTML/XHTML upstream response, got "${contentType}".`,
          url: currentUrl,
        };
      }

      const { text, bytesRead, truncated } = await readStreamBounded(upstream.body, MAX_REMOTE_HTML_BYTES);
      return {
        ok: true,
        finalUrl: currentUrl,
        html: text,
        bytesRead,
        truncated,
        upstreamStatus: upstream.status,
        upstreamContentType: contentType,
        redirectsFollowed,
      };
    }
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      code: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_FETCH_ERROR",
      error: isTimeout
        ? `Remote fetch timed out after ${REMOTE_FETCH_TIMEOUT_MS}ms.`
        : `Remote fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      url: currentUrl,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleDocsRoute(request: Request, url: URL): Promise<Response> {
  const pathRest = url.pathname.replace(/^\/docs\/?/, "").replace(/\/+$/, "");
  if (!pathRest) {
    return jsonResponse(
      {
        resources: BUILTIN_DOCS.map((doc) => ({
          slug: doc.slug,
          title: doc.title,
          canonicalPath: `/docs/${doc.slug}`,
          alternates: buildAlternatesObject(`/docs/${doc.slug}`),
        })),
      },
      200,
      { Vary: "Accept" },
      request.method === "HEAD"
    );
  }

  const doc = getBuiltinDoc(pathRest);
  if (!doc) {
    return jsonResponse(
      {
        error: `Unknown document slug "${pathRest}".`,
        availableSlugs: BUILTIN_DOCS.map((d) => d.slug),
      },
      404,
      { Vary: "Accept" },
      request.method === "HEAD"
    );
  }

  const canonicalUrl = `${url.origin}/docs/${doc.slug}`;
  return serveNegotiatedRepresentation(request, url, {
    doc,
    endpointUrl: canonicalUrl,
    relativeBasePath: `/docs/${doc.slug}`,
    textCanonicalUrl: canonicalUrl,
    asyncTarget: doc.slug,
    cacheControl: "public, max-age=60",
    extraHeaders: {},
  });
}

async function handleNegotiateRoute(request: Request, url: URL): Promise<Response> {
  const targetParam = url.searchParams.get("url") ?? "";
  const fetchResult = await fetchRemoteHtmlSafely(targetParam);

  if (!fetchResult.ok) {
    return jsonResponse(
      {
        error: fetchResult.error,
        code: fetchResult.code,
        url: fetchResult.url,
      },
      fetchResult.status,
      { Vary: "Accept" },
      request.method === "HEAD"
    );
  }

  const relativeBasePath = `/negotiate?url=${encodeURIComponent(fetchResult.finalUrl)}`;
  const endpointUrl = `${url.origin}${relativeBasePath}`;

  // Strict 406 can be decided before HTML extraction.
  if (isStrictMode(url) && (url.searchParams.get("mode") ?? "").toLowerCase() !== "reactive") {
    const acceptHeader = request.headers.get("Accept");
    const negotiation = parseUniversalAccept(acceptHeader, url.searchParams.get("format"));
    if (!negotiation.acceptable) {
      const cacheAnalysis = analyzeCacheKeyImpact(request.headers.get("Accept-Prompt"));
      return buildNotAcceptableResponse(
        request,
        endpointUrl,
        acceptHeader ?? "",
        negotiation.matchedRange,
        cacheAnalysis.promptProvided,
        cacheAnalysis.promptPolicy,
        cacheAnalysis.promptBytes,
        buildAsyncTranscodeUrl(url.origin, fetchResult.finalUrl)
      );
    }
  }

  const doc = await extractStructuredFromRemoteHtmlAsync(fetchResult.html, fetchResult.finalUrl);
  const extraHeaders: Record<string, string> = {
    "X-Source-Url": fetchResult.finalUrl,
    "X-Source-Html-Bytes": String(fetchResult.bytesRead),
    "X-Source-Truncated": String(fetchResult.truncated),
  };
  if (doc.extractionAudit) {
    extraHeaders["X-Extraction-Parser"] = doc.extractionAudit.parser;
    extraHeaders["X-Extraction-Fidelity-Pct"] = String(doc.extractionAudit.fidelityPct);
  }
  return serveNegotiatedRepresentation(request, url, {
    doc,
    endpointUrl,
    relativeBasePath,
    textCanonicalUrl: fetchResult.finalUrl,
    asyncTarget: fetchResult.finalUrl,
    cacheControl: "no-store",
    extraHeaders,
    sourceHtmlBytes: fetchResult.bytesRead,
  });
}

function buildComparisonHeaders(
  format: NegotiatedFormat,
  rendered: RenderedRepresentation,
  canonicalUrl: string,
  relativeEndpointPath: string,
  sourceHtmlBytes?: number
): Record<string, string> {
  const result: Record<string, string> = {
    "Content-Type": rendered.contentType,
    "Content-Location": buildContentLocation(relativeEndpointPath, format),
    Vary: "Accept",
    "X-Negotiated-Format": rendered.format,
    "X-Content-Bytes": String(rendered.byteLength),
    "X-Est-Tokens": String(rendered.estTokens),
    Link: buildAlternateLinkHeader(canonicalUrl),
  };
  if (typeof sourceHtmlBytes === "number" && sourceHtmlBytes > 0) {
    const pct = Math.round(((sourceHtmlBytes - rendered.byteLength) / sourceHtmlBytes) * 1000) / 10;
    result["X-Source-Html-Bytes"] = String(sourceHtmlBytes);
    result["X-Negotiated-Bytes"] = String(rendered.byteLength);
    result["X-Byte-Reduction-Pct"] = String(pct);
  }
  if (format === "html") {
    result["Cache-Control"] = "public, max-age=60";
  }
  return result;
}

function withFormatFreeMode(base: string, mode: string): string {
  return `${base}${base.includes("?") ? "&" : "?"}mode=${mode}`;
}

function withStrict(base: string): string {
  return `${base}${base.includes("?") ? "&" : "?"}strict=1`;
}

async function measureGzipBytesBinary(bytes: Uint8Array): Promise<number> {
  if (typeof CompressionStream !== "function") return bytes.byteLength;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("gzip"));
  return (await new Response(stream).arrayBuffer()).byteLength;
}

async function handleCompareRoute(request: Request, url: URL): Promise<Response> {
  const rawTarget = (url.searchParams.get("target") ?? "hyper-content-negotiation").trim();
  const acceptInput = url.searchParams.get("accept") ?? request.headers.get("Accept") ?? "text/markdown";
  const strict = isStrictMode(url);

  let doc: StructuredDoc;
  let mode: "builtin" | "remote" = "builtin";
  let canonicalUrl: string;
  let endpointUrl: string;
  let relativeEndpointPath: string;
  let rawSourceHtml: string | undefined;
  let rawSourceHtmlBytes: number | undefined;
  let rawSourceTokens: number | undefined;
  let rawSourceTruncated = false;

  if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
    mode = "remote";
    const remote = await fetchRemoteHtmlSafely(rawTarget);
    if (!remote.ok) {
      return jsonResponse(
        {
          error: remote.error,
          code: remote.code,
          url: remote.url,
        },
        remote.status,
        undefined,
        request.method === "HEAD"
      );
    }
    doc = await extractStructuredFromRemoteHtmlAsync(remote.html, remote.finalUrl);
    canonicalUrl = remote.finalUrl;
    relativeEndpointPath = `/negotiate?url=${encodeURIComponent(remote.finalUrl)}`;
    endpointUrl = `${url.origin}${relativeEndpointPath}`;
    rawSourceHtml = remote.html;
    rawSourceHtmlBytes = remote.bytesRead;
    rawSourceTokens = estimateTokens(remote.html);
    rawSourceTruncated = remote.truncated;
  } else {
    const slug = rawTarget.replace(/^\/?docs\//, "").replace(/^\/+|\/+$/g, "");
    const builtin = getBuiltinDoc(slug);
    if (!builtin) {
      return jsonResponse(
        {
          error: `Unknown target "${rawTarget}". Provide a built-in slug or an https:// URL.`,
          availableSlugs: BUILTIN_DOCS.map((d) => d.slug),
        },
        404,
        undefined,
        request.method === "HEAD"
      );
    }
    doc = builtin;
    relativeEndpointPath = `/docs/${doc.slug}`;
    canonicalUrl = `${url.origin}${relativeEndpointPath}`;
    endpointUrl = canonicalUrl;
  }

  const representations: Record<NegotiatedFormat, RenderedRepresentation> = {
    html: renderDocAsHtml(doc, canonicalUrl),
    markdown: renderDocAsMarkdown(doc),
    jsonld: renderDocAsJsonLd(doc, canonicalUrl),
    json: renderDocAsJson(doc),
  };

  const semanticHtml = renderSemanticArticleHtml(doc);
  const semanticHtmlBytes = utf8ByteLength(semanticHtml);
  const semanticHtmlTokens = estimateTokens(semanticHtml);

  const [gzipHtml, gzipMarkdown, gzipJsonLd, gzipJson, gzipSemantic, gzipRemoteSource] = await Promise.all([
    measureGzipBytes(representations.html.body),
    measureGzipBytes(representations.markdown.body),
    measureGzipBytes(representations.jsonld.body),
    measureGzipBytes(representations.json.body),
    measureGzipBytes(semanticHtml),
    rawSourceHtml !== undefined ? measureGzipBytes(rawSourceHtml) : Promise.resolve(undefined),
  ]);

  const gzipSizes: Record<NegotiatedFormat, number> = {
    html: gzipHtml,
    markdown: gzipMarkdown,
    jsonld: gzipJsonLd,
    json: gzipJson,
  };

  const baselineBytes = rawSourceHtmlBytes ?? representations.html.byteLength;
  const baselineTokens = rawSourceTokens ?? representations.html.estTokens;
  const baselineGzipBytes = gzipRemoteSource ?? gzipHtml;

  const formatMetrics = (["html", "markdown", "jsonld", "json"] as const).reduce(
    (acc, fmt) => {
      const rep = representations[fmt];
      const savedBytes = baselineBytes - rep.byteLength;
      const savedPct = baselineBytes > 0 ? Math.round((savedBytes / baselineBytes) * 1000) / 10 : 0;
      const gzipSavedPct =
        baselineGzipBytes > 0
          ? Math.round(((baselineGzipBytes - gzipSizes[fmt]) / baselineGzipBytes) * 1000) / 10
          : 0;
      const tokenSavedPct =
        baselineTokens > 0 ? Math.round(((baselineTokens - rep.estTokens) / baselineTokens) * 1000) / 10 : 0;
      const semanticSavedPct =
        semanticHtmlBytes > 0
          ? Math.round(((semanticHtmlBytes - rep.byteLength) / semanticHtmlBytes) * 1000) / 10
          : 0;

      acc[fmt] = {
        format: fmt,
        contentType: rep.contentType,
        byteLength: rep.byteLength,
        gzipBytes: gzipSizes[fmt],
        estTokens: rep.estTokens,
        savedBytes,
        savedPct,
        gzipSavedPct,
        tokenSavedPct,
        semanticSavedPct,
        headers: buildComparisonHeaders(fmt, rep, endpointUrl, relativeEndpointPath, rawSourceHtmlBytes),
        body: rep.body,
      };
      return acc;
    },
    {} as Record<
      NegotiatedFormat,
      {
        format: NegotiatedFormat;
        contentType: string;
        byteLength: number;
        gzipBytes: number;
        estTokens: number;
        savedBytes: number;
        savedPct: number;
        gzipSavedPct: number;
        tokenSavedPct: number;
        semanticSavedPct: number;
        headers: Record<string, string>;
        body: string;
      }
    >
  );

  const mediaFormats = {} as Record<MediaFormat, { contentType: string; byteLength: number; gzipBytes: number; estTokens: number | null }>;
  for (const mf of MEDIA_FORMATS) {
    const rendered = await renderMediaRepresentation(doc, mf, { canonicalUrl: endpointUrl });
    const gzipBytes =
      typeof rendered.body === "string" ? await measureGzipBytes(rendered.body) : await measureGzipBytesBinary(rendered.body);
    mediaFormats[mf] = {
      contentType: rendered.contentType,
      byteLength: rendered.byteLength,
      gzipBytes,
      estTokens: rendered.estTokens,
    };
  }

  const negotiation = parseAcceptHeader(acceptInput, null);
  const universalNegotiation = parseUniversalAccept(acceptInput, null);
  const cacheKeyAnalysis = analyzeCacheKeyImpact(
    url.searchParams.get("acceptPrompt") ?? request.headers.get("Accept-Prompt")
  );

  return jsonResponse(
    {
      target: mode === "remote" ? canonicalUrl : doc.slug,
      mode,
      canonicalUrl,
      endpointUrl,
      requestedAccept: acceptInput,
      strict,
      negotiation: {
        format: negotiation.format,
        contentType: negotiation.contentType,
        matchedRange: negotiation.matchedRange,
        q: negotiation.q,
        source: negotiation.source,
        acceptable: negotiation.acceptable,
        wouldReturn406: strict && !negotiation.acceptable,
        candidates: negotiation.candidates,
        universal: {
          format: universalNegotiation.format,
          contentType: universalNegotiation.contentType,
          matchedRange: universalNegotiation.matchedRange,
          acceptable: universalNegotiation.acceptable,
        },
      },
      cacheKeyAnalysis,
      extractionAudit: doc.extractionAudit ?? null,
      doc: {
        slug: doc.slug,
        title: doc.title,
        author: doc.author,
        published: doc.published,
        url: doc.url,
        summary: doc.summary,
        tags: doc.tags,
        headingCount: doc.headings.length,
        sectionCount: doc.sections.length,
        linkCount: doc.links.length,
      },
      baseline: {
        label: mode === "remote" ? "Fetched Origin HTML" : "Canonical HTML Representation",
        byteLength: baselineBytes,
        gzipBytes: baselineGzipBytes,
        estTokens: baselineTokens,
        semanticHtmlBytes,
        semanticHtmlGzipBytes: gzipSemantic,
        semanticHtmlTokens,
        truncated: rawSourceTruncated,
      },
      formats: formatMetrics,
      mediaFormats,
      curlExamples: {
        markdown: `curl -i -H "Accept: text/markdown" "${endpointUrl}"`,
        jsonld: `curl -i -H "Accept: application/ld+json" "${endpointUrl}"`,
        json: `curl -i -H "Accept: application/json" "${endpointUrl}"`,
        html: `curl -i -H "Accept: text/html" "${endpointUrl}"`,
        png: `curl -H "Accept: image/png" -o poster.png "${endpointUrl}"`,
        svg: `curl -H "Accept: image/svg+xml" -o card.svg "${endpointUrl}"`,
        wav: `curl -D - -H "Accept: audio/wav" -o briefing.wav "${endpointUrl}"`,
        vtt: `curl -i -H "Accept: text/vtt" "${endpointUrl}"`,
        storyboard: `curl -i -H "Accept: application/vnd.aifocus.storyboard+json" "${endpointUrl}"`,
        reactive: `curl -i "${withFormatFreeMode(endpointUrl, "reactive")}"`,
        prefer: `curl -i -H "Accept: text/markdown" -H "Prefer: return=minimal" -H "Save-Data: on" "${endpointUrl}"`,
        strict406: `curl -i -H "Accept: video/mp4" "${withStrict(endpointUrl)}"`,
        asyncTranscode: `curl -i "${buildAsyncTranscodeUrl(url.origin, mode === "remote" ? canonicalUrl : doc.slug)}"`,
      },
    },
    200,
    undefined,
    request.method === "HEAD"
  );
}

interface ProbeCacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

function createInMemoryCache(): ProbeCacheLike {
  const store = new Map<string, { body: ArrayBuffer; status: number; headers: [string, string][] }>();
  return {
    async match(request: Request): Promise<Response | undefined> {
      const entry = store.get(request.url);
      if (!entry) return undefined;
      return new Response(entry.body.slice(0), {
        status: entry.status,
        headers: entry.headers,
      });
    },
    async put(request: Request, response: Response): Promise<void> {
      const body = await response.clone().arrayBuffer();
      const headers: [string, string][] = [];
      response.headers.forEach((value, key) => {
        headers.push([key, value]);
      });
      store.set(request.url, { body, status: response.status, headers });
    },
  };
}

async function resolveProbeCache(origin: string, runId: string): Promise<{
  cache: ProbeCacheLike;
  backend: "caches.default" | "in-memory-fallback";
  reason: string;
}> {
  const globalCaches = (globalThis as { caches?: { default?: ProbeCacheLike } }).caches;
  const cfDefault = globalCaches?.default;

  if (cfDefault && typeof cfDefault.match === "function" && typeof cfDefault.put === "function") {
    try {
      const canaryUrl = `${origin}/__cache-probe/canary/${encodeURIComponent(runId)}`;
      const canaryReq = new Request(canaryUrl, { method: "GET" });
      await cfDefault.put(
        canaryReq,
        new Response("ok", {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=60",
          },
        })
      );
      const hit = await cfDefault.match(canaryReq);
      if (hit) {
        return {
          cache: cfDefault,
          backend: "caches.default",
          reason: "Executed directly against Cloudflare Workers caches.default edge cache.",
        };
      }
      return {
        cache: createInMemoryCache(),
        backend: "in-memory-fallback",
        reason:
          "Cloudflare caches.default does not persist entries on *.workers.dev zones without a custom domain; executed identical Cache API match/put sequence against in-memory fallback.",
      };
    } catch {
      // Fall through to in-memory fallback.
    }
  }

  return {
    cache: createInMemoryCache(),
    backend: "in-memory-fallback",
    reason: "caches.default unavailable in this runtime; executed identical Cache API match/put sequence against in-memory fallback.",
  };
}

async function shortSha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const PROBE_ACCEPT_SEQUENCE: readonly string[] = [
  "text/markdown",
  "text/markdown, text/html;q=0.8",
  "application/ld+json",
  "text/markdown",
  "text/html,application/xhtml+xml,*/*;q=0.8",
  "application/json",
  "text/markdown",
  "application/ld+json",
  "text/html",
  "text/markdown",
];

const DEFAULT_PROBE_PROMPTS: readonly string[] = [
  "Prefer metric units, dark mode, and concise bullet points.",
  "Summarize for a backend systems engineer evaluating HTTP caching.",
  "Use UK English spelling and emphasize RFC 9110 section numbers.",
  "Highlight security implications and SSRF boundary checks first.",
  "Focus on token reduction ratios and gzip transfer sizes.",
  "Keep paragraphs short for a mobile screen reader.",
  "Compare JSON-LD Schema.org fields against Markdown frontmatter.",
  "Extract only wire headers and reproducible curl commands.",
  "Use imperial units and include a brief executive overview.",
  "Optimize for a low-bandwidth terminal browser without CSS.",
];

interface CacheProbeTraceItem {
  step: number;
  accept: string;
  resolvedFormat: NegotiatedFormat;
  promptPreview?: string;
  cacheKey: string;
  status: "HIT" | "MISS";
}

interface CacheProbeModeResult {
  varyHeader: string;
  requests: number;
  hits: number;
  misses: number;
  hitRatePct: number;
  uniqueCacheKeys: number;
  trace: CacheProbeTraceItem[];
}

async function executeCacheProbeMode(
  cache: ProbeCacheLike,
  origin: string,
  runId: string,
  doc: StructuredDoc,
  canonicalUrl: string,
  mode: "coarse" | "prompt",
  prompts: readonly string[]
): Promise<CacheProbeModeResult> {
  let hits = 0;
  let misses = 0;
  const seenKeys = new Set<string>();
  const trace: CacheProbeTraceItem[] = [];

  for (let i = 0; i < PROBE_ACCEPT_SEQUENCE.length; i += 1) {
    const acceptVal = PROBE_ACCEPT_SEQUENCE[i];
    const negotiation = parseAcceptHeader(acceptVal, null);
    const fmt = negotiation.format;
    const promptVal = prompts[i];

    let cacheUrl: string;
    let displayKey: string;
    if (mode === "coarse") {
      cacheUrl = `${origin}/__cache-probe/${encodeURIComponent(runId)}/coarse/${encodeURIComponent(doc.slug)}?vary_accept=${fmt}`;
      displayKey = `/docs/${doc.slug} | Vary(Accept=${fmt})`;
    } else {
      const promptHash = await shortSha256Hex(promptVal);
      cacheUrl = `${origin}/__cache-probe/${encodeURIComponent(runId)}/prompt/${encodeURIComponent(doc.slug)}?vary_accept=${fmt}&vary_prompt=${promptHash}`;
      displayKey = `/docs/${doc.slug} | Vary(Accept=${fmt}, Accept-Prompt=#${promptHash})`;
    }

    const cacheReq = new Request(cacheUrl, { method: "GET" });
    const cached = await cache.match(cacheReq);
    if (cached) {
      hits += 1;
      seenKeys.add(displayKey);
      trace.push({
        step: i + 1,
        accept: acceptVal,
        resolvedFormat: fmt,
        ...(mode === "prompt" ? { promptPreview: promptVal.slice(0, 64) } : {}),
        cacheKey: displayKey,
        status: "HIT",
      });
      continue;
    }

    misses += 1;
    seenKeys.add(displayKey);
    const rendered = renderRepresentation(doc, fmt, canonicalUrl);
    await cache.put(
      cacheReq,
      new Response(rendered.body, {
        status: 200,
        headers: {
          "Content-Type": rendered.contentType,
          "Cache-Control": "public, max-age=60",
          Vary: mode === "coarse" ? "Accept" : "Accept, Accept-Prompt",
        },
      })
    );
    trace.push({
      step: i + 1,
      accept: acceptVal,
      resolvedFormat: fmt,
      ...(mode === "prompt" ? { promptPreview: promptVal.slice(0, 64) } : {}),
      cacheKey: displayKey,
      status: "MISS",
    });
  }

  const total = PROBE_ACCEPT_SEQUENCE.length;
  return {
    varyHeader: mode === "coarse" ? "Accept" : "Accept, Accept-Prompt",
    requests: total,
    hits,
    misses,
    hitRatePct: Math.round((hits / total) * 1000) / 10,
    uniqueCacheKeys: seenKeys.size,
    trace,
  };
}

async function handleCacheProbeRoute(request: Request, url: URL): Promise<Response> {
  const modeParam = (url.searchParams.get("mode") ?? "both").trim().toLowerCase();
  if (modeParam !== "both" && modeParam !== "coarse" && modeParam !== "prompt") {
    return jsonResponse(
      {
        error: `Invalid mode "${modeParam}". Expected "both", "coarse", or "prompt".`,
        code: "INVALID_MODE",
      },
      400,
      undefined,
      request.method === "HEAD"
    );
  }

  const slugParam = (url.searchParams.get("target") ?? "hyper-content-negotiation")
    .trim()
    .replace(/^\/?docs\//, "")
    .replace(/^\/+|\/+$/g, "");
  const doc = getBuiltinDoc(slugParam) ?? BUILTIN_DOCS[0];
  const canonicalUrl = `${url.origin}/docs/${doc.slug}`;

  const customPrompt = (url.searchParams.get("prompt") ?? request.headers.get("Accept-Prompt") ?? "").trim();
  const prompts = customPrompt
    ? [customPrompt, ...DEFAULT_PROBE_PROMPTS.slice(0, PROBE_ACCEPT_SEQUENCE.length - 1)]
    : [...DEFAULT_PROBE_PROMPTS];

  const runId = (url.searchParams.get("runId") ?? "").trim() || crypto.randomUUID();
  const resolved = await resolveProbeCache(url.origin, runId);

  const coarse =
    modeParam === "both" || modeParam === "coarse"
      ? await executeCacheProbeMode(resolved.cache, url.origin, runId, doc, canonicalUrl, "coarse", prompts)
      : undefined;

  const prompt =
    modeParam === "both" || modeParam === "prompt"
      ? await executeCacheProbeMode(resolved.cache, url.origin, runId, doc, canonicalUrl, "prompt", prompts)
      : undefined;

  const summary =
    coarse && prompt
      ? `Across ${coarse.requests} requests on /docs/${doc.slug}, coarse Vary: Accept achieved ${coarse.hits}/${coarse.requests} cache HITs (${coarse.hitRatePct}%) across ${coarse.uniqueCacheKeys} keys, whereas Vary: Accept, Accept-Prompt dropped to ${prompt.hits}/${prompt.requests} HITs (${prompt.hitRatePct}%) with ${prompt.uniqueCacheKeys} distinct cache keys.`
      : coarse
        ? `Coarse Vary: Accept achieved ${coarse.hits}/${coarse.requests} cache HITs (${coarse.hitRatePct}%) across ${coarse.uniqueCacheKeys} keys.`
        : `Vary: Accept, Accept-Prompt achieved ${prompt?.hits ?? 0}/${prompt?.requests ?? 10} cache HITs (${prompt?.hitRatePct ?? 0}%) across ${prompt?.uniqueCacheKeys ?? 10} keys.`;

  return jsonResponse(
    {
      runId,
      target: doc.slug,
      mode: modeParam,
      cacheBackend: resolved.backend,
      backendReason: resolved.reason,
      requestCount: PROBE_ACCEPT_SEQUENCE.length,
      ...(coarse ? { coarse } : {}),
      ...(prompt ? { prompt } : {}),
      summary,
    },
    200,
    undefined,
    request.method === "HEAD"
  );
}

/* ------------------------------------------------------------------------------------------
 * Deferred (asynchronous) transcode: 202 Accepted + Location + Retry-After.
 * Stateless: job state derives from the creation timestamp encoded in the job ID.
 * ---------------------------------------------------------------------------------------- */

const ASYNC_JOB_READY_MS = 3000;

interface AsyncJobPayload {
  v: 1;
  t: string; // target slug or https URL
  a: string; // requested media type
  c: number; // created at (ms since epoch)
}

function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlDecode(input: string): string | null {
  try {
    const b64 = input.replaceAll("-", "+").replaceAll("_", "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function decodeAsyncJob(jobId: string): AsyncJobPayload | null {
  if (!/^[A-Za-z0-9_-]{8,2048}$/.test(jobId)) return null;
  const raw = base64UrlDecode(jobId);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AsyncJobPayload>;
    if (parsed.v !== 1 || typeof parsed.t !== "string" || typeof parsed.a !== "string" || typeof parsed.c !== "number") {
      return null;
    }
    return { v: 1, t: parsed.t, a: parsed.a, c: parsed.c };
  } catch {
    return null;
  }
}

function resolveAsyncTarget(origin: string, rawTarget: string): { ok: true; endpoint: string; target: string } | { ok: false; error: string; code: string } {
  const target = rawTarget.trim();
  if (target.startsWith("http://") || target.startsWith("https://")) {
    const v = validateRemoteHttpsUrl(target);
    if (!v.ok) return { ok: false, error: v.error, code: v.code };
    return { ok: true, endpoint: `${origin}/negotiate?url=${encodeURIComponent(v.normalizedUrl)}`, target: v.normalizedUrl };
  }
  const slug = target.replace(/^\/?docs\//, "").replace(/^\/+|\/+$/g, "");
  const doc = getBuiltinDoc(slug);
  if (!doc) return { ok: false, error: `Unknown target "${target}". Provide a built-in slug or an https:// URL.`, code: "UNKNOWN_TARGET" };
  return { ok: true, endpoint: `${origin}/docs/${doc.slug}`, target: doc.slug };
}

async function handleAsyncTranscodeCreate(request: Request, url: URL): Promise<Response> {
  const headOnly = request.method === "HEAD";
  const accept = (url.searchParams.get("accept") ?? "video/mp4").trim().toLowerCase();
  if (!/^video\/(mp4|webm|\*)$/.test(accept)) {
    return jsonResponse(
      {
        error: `Deferred transcode supports video/mp4 or video/webm, got "${accept}". Other formats are served synchronously via Accept.`,
        code: "UNSUPPORTED_DEFERRED_TYPE",
      },
      400,
      undefined,
      headOnly
    );
  }
  const resolved = resolveAsyncTarget(url.origin, url.searchParams.get("target") ?? "hyper-content-negotiation");
  if (!resolved.ok) {
    return jsonResponse({ error: resolved.error, code: resolved.code }, 400, undefined, headOnly);
  }
  const createdAt = Date.now();
  const jobId = base64UrlEncode(JSON.stringify({ v: 1, t: resolved.target, a: accept, c: createdAt } satisfies AsyncJobPayload));
  const pollPath = `/api/async-transcode/jobs/${jobId}`;
  const retryAfterSec = Math.ceil(ASYNC_JOB_READY_MS / 1000 / 2);
  return jsonResponse(
    {
      jobId,
      status: "queued",
      progressPct: 0,
      target: resolved.target,
      accept,
      pollUrl: `${url.origin}${pollPath}`,
      createdAt: new Date(createdAt).toISOString(),
      estimatedReadyAt: new Date(createdAt + ASYNC_JOB_READY_MS).toISOString(),
      note: "Stateless simulation of a deferred transcode: job state derives from the timestamp encoded in the job ID; no queue, storage, or video encoder is involved.",
    },
    202,
    {
      Location: pollPath,
      "Content-Location": pollPath,
      "Retry-After": String(retryAfterSec),
    },
    headOnly
  );
}

async function handleAsyncTranscodePoll(request: Request, url: URL, jobId: string): Promise<Response> {
  const headOnly = request.method === "HEAD";
  const job = decodeAsyncJob(jobId);
  if (!job) {
    return jsonResponse({ error: "Unknown or malformed job ID.", code: "JOB_NOT_FOUND" }, 404, undefined, headOnly);
  }
  const resolved = resolveAsyncTarget(url.origin, job.t);
  if (!resolved.ok) {
    return jsonResponse({ error: resolved.error, code: resolved.code }, 404, undefined, headOnly);
  }
  const pollUrl = `${url.origin}/api/async-transcode/jobs/${jobId}`;
  const elapsed = Date.now() - job.c;
  if (elapsed < ASYNC_JOB_READY_MS) {
    const remaining = ASYNC_JOB_READY_MS - Math.max(0, elapsed);
    return jsonResponse(
      {
        jobId,
        status: elapsed < 500 ? "queued" : "processing",
        progressPct: Math.max(0, Math.min(99, Math.round((Math.max(0, elapsed) / ASYNC_JOB_READY_MS) * 100))),
        target: resolved.target,
        accept: job.a,
        pollUrl,
        stage: elapsed < 1200 ? "extracting document" : elapsed < 2200 ? "compiling storyboard scenes" : "rendering captions and soundtrack",
      },
      202,
      { "Retry-After": String(Math.max(1, Math.ceil(remaining / 1000))), Location: `/api/async-transcode/jobs/${jobId}` },
      headOnly
    );
  }
  const storyboardUrl = withFormat(resolved.endpoint, "storyboard");
  return jsonResponse(
    {
      jobId,
      status: "completed",
      progressPct: 100,
      target: resolved.target,
      accept: job.a,
      pollUrl,
      completedAt: new Date(job.c + ASYNC_JOB_READY_MS).toISOString(),
      result: {
        reel: storyboardUrl,
        storyboard: storyboardUrl,
        vtt: withFormat(resolved.endpoint, "vtt"),
        wav: withFormat(resolved.endpoint, "wav"),
        png: withFormat(resolved.endpoint, "png"),
        svg: withFormat(resolved.endpoint, "svg"),
        mp4: null,
        note: "The edge Worker does not encode MP4. The completed manifest points to the storyboard, WebVTT captions, and WAV soundtrack; the Universal Reader composes them on a <canvas> and can record .webm locally with MediaRecorder.",
      },
    },
    200,
    {
      Link: `<${storyboardUrl}>; rel="alternate"; type="${UNIVERSAL_MEDIA_TYPES.storyboard}", <${withFormat(resolved.endpoint, "vtt")}>; rel="alternate"; type="text/vtt"`,
      "Content-Location": `/api/async-transcode/jobs/${jobId}`,
    },
    headOnly
  );
}

async function serveWorkbenchHtml(request: Request, env: Env): Promise<Response> {
  const assetUrl = new URL("/index.html", request.url);
  const assetResponse = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
  const headers = new Headers(assetResponse.headers);
  headers.set("Content-Type", FORMAT_CONTENT_TYPES.html);
  headers.set("Cache-Control", "no-cache");
  headers.set("Accept-CH", ACCEPT_CH_VALUE);
  headers.set("Link", buildAlternateLinkHeader("/docs/hyper-content-negotiation"));
  headers.delete("X-Frame-Options");
  applySecurityHeaders(headers, false);
  return new Response(request.method === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    headers,
  });
}

async function serveReaderAppHtml(request: Request, env: Env): Promise<Response> {
  let assetResponse = await env.ASSETS.fetch(new Request(new URL("/app/index.html", request.url).toString(), { method: "GET" }));
  if (assetResponse.status >= 300 && assetResponse.status < 400) {
    assetResponse = await env.ASSETS.fetch(new Request(new URL("/app/", request.url).toString(), { method: "GET" }));
  }
  const headers = new Headers(assetResponse.headers);
  headers.set("Content-Type", FORMAT_CONTENT_TYPES.html);
  headers.set("Cache-Control", "no-cache");
  headers.set("Accept-CH", ACCEPT_CH_VALUE);
  headers.delete("Location");
  headers.delete("X-Frame-Options");
  applySecurityHeaders(headers, false);
  return new Response(request.method === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    headers,
  });
}

async function serveStaticAsset(request: Request, env: Env, pathname: string): Promise<Response> {
  const assetResponse = await env.ASSETS.fetch(request);
  const headers = new Headers(assetResponse.headers);
  if (
    pathname === "/styles.css" ||
    pathname === "/app.js" ||
    pathname.startsWith("/lib/") ||
    pathname.startsWith("/app/")
  ) {
    headers.set("Cache-Control", "no-cache");
  }
  headers.delete("X-Frame-Options");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return new Response(request.method === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const start = Date.now();

    try {
      if (request.method === "OPTIONS") {
        const headers = new Headers();
        applyCorsHeaders(headers);
        return new Response(null, { status: 204, headers });
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: `Method ${request.method} not allowed.` }, 405, { Allow: "GET, HEAD, OPTIONS" });
      }

      let response: Response;

      if (url.pathname === "/" || url.pathname === "/index.html") {
        response = await serveWorkbenchHtml(request, env);
      } else if (url.pathname === "/app" || url.pathname === "/app/" || url.pathname === "/app/index.html") {
        response = await serveReaderAppHtml(request, env);
      } else if (url.pathname === "/docs" || url.pathname.startsWith("/docs/")) {
        response = await handleDocsRoute(request, url);
      } else if (url.pathname === "/negotiate") {
        response = await handleNegotiateRoute(request, url);
      } else if (url.pathname === "/api/compare") {
        response = await handleCompareRoute(request, url);
      } else if (url.pathname === "/api/async-transcode") {
        response = await handleAsyncTranscodeCreate(request, url);
      } else if (url.pathname.startsWith("/api/async-transcode/jobs/")) {
        response = await handleAsyncTranscodePoll(request, url, url.pathname.slice("/api/async-transcode/jobs/".length));
      } else if (url.pathname === "/api/cache-probe") {
        response = await handleCacheProbeRoute(request, url);
      } else if (url.pathname === "/api/docs") {
        response = jsonResponse({ docs: BUILTIN_DOCS }, 200, undefined, request.method === "HEAD");
      } else {
        response = await serveStaticAsset(request, env, url.pathname);
      }

      console.log(
        JSON.stringify({
          message: "request handled",
          method: request.method,
          path: url.pathname,
          status: response.status,
          accept: request.headers.get("Accept") ?? "",
          durationMs: Date.now() - start,
        })
      );

      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: "unhandled worker error",
          path: url.pathname,
          error: message,
        })
      );
      return jsonResponse({ error: "Internal worker error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
