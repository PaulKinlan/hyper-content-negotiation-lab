import {
  BUILTIN_DOCS,
  FORMAT_CONTENT_TYPES,
  analyzeCacheKeyImpact,
  estimateTokens,
  extractStructuredFromRemoteHtmlAsync,
  getBuiltinDoc,
  measureGzipBytes,
  parseAcceptHeader,
  renderDocAsHtml,
  renderDocAsJson,
  renderDocAsJsonLd,
  renderDocAsMarkdown,
  renderRepresentation,
  renderSemanticArticleHtml,
  utf8ByteLength,
  validateRemoteHttpsUrl,
  type NegotiatedFormat,
  type RenderedRepresentation,
  type StructuredDoc,
} from "./negotiate.ts";

const MAX_REMOTE_HTML_BYTES = 512 * 1024; // 512 KiB
const REMOTE_FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECT_HOPS = 2;
const USER_AGENT = "hyper-content-negotiation-lab/0.2 (+https://hyper-content-negotiation-lab.kinlan-test.workers.dev)";

const WORKBENCH_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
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
  headers.set("Access-Control-Allow-Headers", "Accept, Accept-Prompt, Content-Type");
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

function buildAlternateLinkHeader(baseUrlWithQuery: string): string {
  const sep = baseUrlWithQuery.includes("?") ? "&" : "?";
  return [
    `<${baseUrlWithQuery}${sep}format=markdown>; rel="alternate"; type="text/markdown"`,
    `<${baseUrlWithQuery}${sep}format=jsonld>; rel="alternate"; type="application/ld+json"`,
    `<${baseUrlWithQuery}${sep}format=json>; rel="alternate"; type="application/json"`,
    `<${baseUrlWithQuery}>; rel="canonical"`,
  ].join(", ");
}

function buildContentLocation(relativeBasePath: string, format: NegotiatedFormat): string {
  const sep = relativeBasePath.includes("?") ? "&" : "?";
  return `${relativeBasePath}${sep}format=${format}`;
}

function buildNotAcceptableResponse(
  request: Request,
  canonicalUrl: string,
  requestedAccept: string,
  matchedRange: string,
  promptProvided: boolean,
  promptPolicy: string,
  promptBytes: number
): Response {
  const sep = canonicalUrl.includes("?") ? "&" : "?";
  const extraHeaders: Record<string, string> = {
    Vary: "Accept",
    Link: buildAlternateLinkHeader(canonicalUrl),
    "X-Negotiated-Format": "none",
    "X-Negotiation-Source": "accept",
    "X-Negotiation-Acceptable": "false",
    "X-Negotiation-Strict": "true",
    "X-Matched-Accept-Range": matchedRange,
    "X-Cache-Key-Strategy": "coarse-accept (4 variants)",
  };
  if (promptProvided) {
    extraHeaders["X-Accept-Prompt-Status"] = promptPolicy;
    extraHeaders["X-Accept-Prompt-Bytes"] = String(promptBytes);
  }
  return jsonResponse(
    {
      error: `No supported representation matches Accept header "${requestedAccept}".`,
      code: "NOT_ACCEPTABLE",
      requestedAccept,
      availableMediaTypes: [
        "text/html",
        "text/markdown",
        "application/ld+json",
        "application/json",
      ],
      alternates: {
        html: `${canonicalUrl}${sep}format=html`,
        markdown: `${canonicalUrl}${sep}format=markdown`,
        jsonld: `${canonicalUrl}${sep}format=jsonld`,
        json: `${canonicalUrl}${sep}format=json`,
      },
    },
    406,
    extraHeaders,
    request.method === "HEAD"
  );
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
          alternates: {
            html: `/docs/${doc.slug}?format=html`,
            markdown: `/docs/${doc.slug}?format=markdown`,
            jsonld: `/docs/${doc.slug}?format=jsonld`,
            json: `/docs/${doc.slug}?format=json`,
          },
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
  const strict = isStrictMode(url);
  const acceptHeader = request.headers.get("Accept");
  const negotiation = parseAcceptHeader(acceptHeader, url.searchParams.get("format"));
  const cacheAnalysis = analyzeCacheKeyImpact(request.headers.get("Accept-Prompt"));

  if (strict && !negotiation.acceptable) {
    return buildNotAcceptableResponse(
      request,
      canonicalUrl,
      acceptHeader ?? "",
      negotiation.matchedRange,
      cacheAnalysis.promptProvided,
      cacheAnalysis.promptPolicy,
      cacheAnalysis.promptBytes
    );
  }

  const rendered = renderRepresentation(doc, negotiation.format, canonicalUrl);
  const contentLocation = buildContentLocation(`/docs/${doc.slug}`, rendered.format);

  const headers = new Headers({
    "Content-Type": rendered.contentType,
    "Content-Location": contentLocation,
    Vary: "Accept",
    "Cache-Control": "public, max-age=60",
    "X-Negotiated-Format": rendered.format,
    "X-Negotiation-Source": negotiation.source,
    "X-Negotiation-Acceptable": String(negotiation.acceptable),
    "X-Negotiation-Strict": String(strict),
    "X-Matched-Accept-Range": negotiation.matchedRange,
    "X-Cache-Key-Strategy": "coarse-accept (4 variants)",
    "X-Content-Bytes": String(rendered.byteLength),
    "X-Est-Tokens": String(rendered.estTokens),
    Link: buildAlternateLinkHeader(canonicalUrl),
  });
  if (cacheAnalysis.promptProvided) {
    headers.set("X-Accept-Prompt-Status", cacheAnalysis.promptPolicy);
    headers.set("X-Accept-Prompt-Bytes", String(cacheAnalysis.promptBytes));
  }
  applySecurityHeaders(headers, rendered.format === "html");
  applyCorsHeaders(headers);

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(rendered.body, { status: 200, headers });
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

  const strict = isStrictMode(url);
  const acceptHeader = request.headers.get("Accept");
  const negotiation = parseAcceptHeader(acceptHeader, url.searchParams.get("format"));
  const canonicalProxyUrl = `${url.origin}/negotiate?url=${encodeURIComponent(fetchResult.finalUrl)}`;
  const cacheAnalysis = analyzeCacheKeyImpact(request.headers.get("Accept-Prompt"));

  if (strict && !negotiation.acceptable) {
    return buildNotAcceptableResponse(
      request,
      canonicalProxyUrl,
      acceptHeader ?? "",
      negotiation.matchedRange,
      cacheAnalysis.promptProvided,
      cacheAnalysis.promptPolicy,
      cacheAnalysis.promptBytes
    );
  }

  const doc = await extractStructuredFromRemoteHtmlAsync(fetchResult.html, fetchResult.finalUrl);
  const rendered = renderRepresentation(doc, negotiation.format, fetchResult.finalUrl);
  const contentLocation = buildContentLocation(
    `/negotiate?url=${encodeURIComponent(fetchResult.finalUrl)}`,
    rendered.format
  );

  const reductionPct =
    fetchResult.bytesRead > 0
      ? Math.round(((fetchResult.bytesRead - rendered.byteLength) / fetchResult.bytesRead) * 1000) / 10
      : 0;

  const headers = new Headers({
    "Content-Type": rendered.contentType,
    "Content-Location": contentLocation,
    Vary: "Accept",
    "Cache-Control": "no-store",
    "X-Negotiated-Format": rendered.format,
    "X-Negotiation-Source": negotiation.source,
    "X-Negotiation-Acceptable": String(negotiation.acceptable),
    "X-Negotiation-Strict": String(strict),
    "X-Matched-Accept-Range": negotiation.matchedRange,
    "X-Cache-Key-Strategy": "coarse-accept (4 variants)",
    "X-Source-Url": fetchResult.finalUrl,
    "X-Source-Html-Bytes": String(fetchResult.bytesRead),
    "X-Source-Truncated": String(fetchResult.truncated),
    "X-Negotiated-Bytes": String(rendered.byteLength),
    "X-Content-Bytes": String(rendered.byteLength),
    "X-Est-Tokens": String(rendered.estTokens),
    "X-Byte-Reduction-Pct": String(reductionPct),
    Link: buildAlternateLinkHeader(canonicalProxyUrl),
  });
  if (doc.extractionAudit) {
    headers.set("X-Extraction-Parser", doc.extractionAudit.parser);
    headers.set("X-Extraction-Fidelity-Pct", String(doc.extractionAudit.fidelityPct));
  }
  if (cacheAnalysis.promptProvided) {
    headers.set("X-Accept-Prompt-Status", cacheAnalysis.promptPolicy);
    headers.set("X-Accept-Prompt-Bytes", String(cacheAnalysis.promptBytes));
  }
  applySecurityHeaders(headers, rendered.format === "html");
  applyCorsHeaders(headers);

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(rendered.body, { status: 200, headers });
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

  const negotiation = parseAcceptHeader(acceptInput, null);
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
      curlExamples: {
        markdown: `curl -i -H "Accept: text/markdown" "${endpointUrl}"`,
        jsonld: `curl -i -H "Accept: application/ld+json" "${endpointUrl}"`,
        json: `curl -i -H "Accept: application/json" "${endpointUrl}"`,
        html: `curl -i -H "Accept: text/html" "${endpointUrl}"`,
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

async function serveWorkbenchHtml(request: Request, env: Env): Promise<Response> {
  const assetUrl = new URL("/index.html", request.url);
  const assetResponse = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
  const headers = new Headers(assetResponse.headers);
  headers.set("Content-Type", FORMAT_CONTENT_TYPES.html);
  headers.set("Cache-Control", "no-cache");
  headers.set(
    "Link",
    `</docs/hyper-content-negotiation>; rel="alternate"; type="text/markdown", </docs/hyper-content-negotiation?format=jsonld>; rel="alternate"; type="application/ld+json"`
  );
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
    pathname.startsWith("/lib/")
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
      } else if (url.pathname === "/docs" || url.pathname.startsWith("/docs/")) {
        response = await handleDocsRoute(request, url);
      } else if (url.pathname === "/negotiate") {
        response = await handleNegotiateRoute(request, url);
      } else if (url.pathname === "/api/compare") {
        response = await handleCompareRoute(request, url);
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
